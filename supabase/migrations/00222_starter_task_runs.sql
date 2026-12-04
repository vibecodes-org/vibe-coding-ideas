-- Card 34c59f67: write a new project's starter tasks in the background.
--
-- One row per project records the run (generating / done / failed) so the board
-- can show a strip that survives a reload. Only the server writes it (through the
-- two functions below, which only the service role may call), so nobody can give
-- themselves extra free runs by editing their own data. user_id is UNIQUE: one
-- free starter run per person.

CREATE TABLE public.starter_task_runs (
  idea_id     uuid PRIMARY KEY REFERENCES public.ideas(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  status      text NOT NULL CHECK (status IN ('generating', 'done', 'failed')),
  attempts    smallint NOT NULL DEFAULT 1,
  task_count  integer,
  -- Short, user-safe reason code: 'timeout' | 'daily_limit' | 'no_tasks' | 'error'
  error       text,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.starter_task_runs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Team members can read starter task runs" ON public.starter_task_runs
  FOR SELECT TO authenticated
  USING (public.is_idea_team_member(idea_id, (SELECT auth.uid())));

-- No INSERT/UPDATE/DELETE policies, and the grants are removed as well.
REVOKE INSERT, UPDATE, DELETE ON public.starter_task_runs FROM anon, authenticated;

ALTER PUBLICATION supabase_realtime ADD TABLE public.starter_task_runs;

-- ── Claim a run ──────────────────────────────────────────────────────────────
-- Decides every start in one transaction (first run, retry, lost run, try limit,
-- double click). A "generating" run older than 5 minutes counts as lost.
-- reason: 'claimed' | 'running' | 'done' | 'no_tries_left' | 'not_owner'
--         | 'not_eligible' | 'already_used'
CREATE FUNCTION public.claim_starter_task_run(
  p_idea_id uuid,
  p_user_id uuid,
  p_max_attempts int DEFAULT 3
)
RETURNS TABLE (claimed boolean, status text, attempts smallint, reason text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  r public.starter_task_runs%ROWTYPE;
  v_lost boolean;
  v_count integer;
BEGIN
  SELECT * INTO r FROM public.starter_task_runs t WHERE t.idea_id = p_idea_id FOR UPDATE;

  IF NOT FOUND THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.ideas i WHERE i.id = p_idea_id AND i.author_id = p_user_id
    ) THEN
      RETURN QUERY SELECT false, NULL::text, 0::smallint, 'not_owner'::text;
      RETURN;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = p_user_id AND u.onboarding_completed_at IS NULL
    ) THEN
      RETURN QUERY SELECT false, NULL::text, 0::smallint, 'not_eligible'::text;
      RETURN;
    END IF;

    BEGIN
      INSERT INTO public.starter_task_runs (idea_id, user_id, status, attempts)
      VALUES (p_idea_id, p_user_id, 'generating', 1);
    EXCEPTION WHEN unique_violation THEN
      -- Either a double click raced us for the same project, or this person
      -- already used their one free run on another project.
      IF EXISTS (SELECT 1 FROM public.starter_task_runs t WHERE t.idea_id = p_idea_id) THEN
        RETURN QUERY SELECT false, 'generating'::text, 1::smallint, 'running'::text;
      ELSE
        RETURN QUERY SELECT false, NULL::text, 0::smallint, 'already_used'::text;
      END IF;
      RETURN;
    END;

    RETURN QUERY SELECT true, 'generating'::text, 1::smallint, 'claimed'::text;
    RETURN;
  END IF;

  IF r.status = 'done' THEN
    RETURN QUERY SELECT false, r.status, r.attempts, 'done'::text;
    RETURN;
  END IF;

  v_lost := r.status = 'generating';

  IF v_lost AND r.started_at > now() - interval '5 minutes' THEN
    RETURN QUERY SELECT false, r.status, r.attempts, 'running'::text;
    RETURN;
  END IF;

  -- 'failed', or 'generating' and lost.
  IF r.user_id <> p_user_id THEN
    RETURN QUERY SELECT false, r.status, r.attempts, 'not_owner'::text;
    RETURN;
  END IF;

  IF r.attempts >= p_max_attempts THEN
    IF v_lost THEN
      UPDATE public.starter_task_runs t
      SET status = 'failed', error = 'timeout', finished_at = now(), updated_at = now()
      WHERE t.idea_id = p_idea_id;
      RETURN QUERY SELECT false, 'failed'::text, r.attempts, 'no_tries_left'::text;
    ELSE
      RETURN QUERY SELECT false, r.status, r.attempts, 'no_tries_left'::text;
    END IF;
    RETURN;
  END IF;

  -- Duplicate guard: a run lost after its tasks were inserted must not write them again.
  IF v_lost THEN
    SELECT count(*) INTO v_count
    FROM public.board_tasks bt
    WHERE bt.idea_id = p_idea_id AND bt.created_at >= r.started_at;
    IF v_count > 0 THEN
      UPDATE public.starter_task_runs t
      SET status = 'done', task_count = v_count, error = NULL,
          finished_at = now(), updated_at = now()
      WHERE t.idea_id = p_idea_id;
      RETURN QUERY SELECT false, 'done'::text, r.attempts, 'done'::text;
      RETURN;
    END IF;
  END IF;

  UPDATE public.starter_task_runs t
  SET status = 'generating', attempts = t.attempts + 1, started_at = now(),
      error = NULL, finished_at = NULL, updated_at = now()
  WHERE t.idea_id = p_idea_id;

  RETURN QUERY SELECT true, 'generating'::text, (r.attempts + 1)::smallint, 'claimed'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_starter_task_run(uuid, uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_starter_task_run(uuid, uuid, int) TO service_role;

-- ── Finish a run ─────────────────────────────────────────────────────────────
-- Only updates the attempt that is still running, so an old, slow run can never
-- overwrite a newer one.
CREATE FUNCTION public.finish_starter_task_run(
  p_idea_id uuid,
  p_attempt smallint,
  p_status text,
  p_task_count int,
  p_error text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_status NOT IN ('done', 'failed') THEN
    RAISE EXCEPTION 'Invalid starter run status: %', p_status;
  END IF;

  UPDATE public.starter_task_runs t
  SET status = p_status,
      task_count = p_task_count,
      error = p_error,
      finished_at = now(),
      updated_at = now()
  WHERE t.idea_id = p_idea_id
    AND t.attempts = p_attempt
    AND t.status = 'generating';
END;
$$;

REVOKE ALL ON FUNCTION public.finish_starter_task_run(uuid, smallint, text, int, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_starter_task_run(uuid, smallint, text, int, text) TO service_role;
