-- Card 34c59f67: behaviour test for claim_starter_task_run / finish_starter_task_run.
-- Run on a SCRATCH Postgres (never production). It creates minimal stand-ins for the
-- tables the migration touches, applies supabase/migrations/00222_starter_task_runs.sql,
-- then checks each case and raises an exception on the first wrong answer.
--
--   initdb -D /tmp/scratch-pg && pg_ctl -D /tmp/scratch-pg -o "-p 55432" start
--   createdb -p 55432 scratch
--   psql -p 55432 scratch -v ON_ERROR_STOP=1 -f docs/notes/34c59f67-claim-function-test.sql
--
-- (The migration file is \i-included below; run psql from the repo root.)

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE ROLE supabase_admin NOLOGIN;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE PUBLICATION supabase_realtime;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE TABLE public.users (id uuid PRIMARY KEY, onboarding_completed_at timestamptz);
CREATE TABLE public.ideas (id uuid PRIMARY KEY, author_id uuid NOT NULL);
CREATE TABLE public.board_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idea_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION public.is_idea_team_member(p_idea uuid, p_user uuid) RETURNS boolean
  LANGUAGE sql AS $$ SELECT EXISTS (SELECT 1 FROM public.ideas WHERE id = p_idea AND author_id = p_user) $$;

\i supabase/migrations/00222_starter_task_runs.sql

-- Fixtures: u1 owns idea A and B, u2 owns idea C, u3 is a stranger. u1 and u2 are mid-onboarding.
INSERT INTO public.users VALUES
  ('00000000-0000-0000-0000-000000000001', NULL),
  ('00000000-0000-0000-0000-000000000002', NULL),
  ('00000000-0000-0000-0000-000000000003', NULL);
INSERT INTO public.ideas VALUES
  ('a0000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000001'),
  ('b0000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-000000000001'),
  ('c0000000-0000-0000-0000-00000000000c', '00000000-0000-0000-0000-000000000002');

CREATE FUNCTION pg_temp.expect(label text, got text, want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAIL %: got %, wanted %', label, got, want; END IF;
  RAISE NOTICE 'ok   %', label;
END $$;

CREATE FUNCTION pg_temp.claim(i uuid, u uuid) RETURNS text LANGUAGE sql AS $$
  SELECT reason || ':' || claimed || ':' || attempts FROM public.claim_starter_task_run(i, u)
$$;

DO $$
DECLARE
  u1 uuid := '00000000-0000-0000-0000-000000000001';
  u2 uuid := '00000000-0000-0000-0000-000000000002';
  u3 uuid := '00000000-0000-0000-0000-000000000003';
  a  uuid := 'a0000000-0000-0000-0000-00000000000a';
  b  uuid := 'b0000000-0000-0000-0000-00000000000b';
  c  uuid := 'c0000000-0000-0000-0000-00000000000c';
BEGIN
  PERFORM pg_temp.expect('stranger cannot claim', pg_temp.claim(a, u3), 'not_owner:false:0');
  PERFORM pg_temp.expect('first claim', pg_temp.claim(a, u1), 'claimed:true:1');
  PERFORM pg_temp.expect('double click while running', pg_temp.claim(a, u1), 'running:false:1');
  PERFORM pg_temp.expect('second project, same person, refused', pg_temp.claim(b, u1), 'already_used:false:0');

  PERFORM public.finish_starter_task_run(a, 1::smallint, 'failed', NULL, 'timeout');
  PERFORM pg_temp.expect('other team member cannot retry', pg_temp.claim(a, u2), 'not_owner:false:1');
  PERFORM pg_temp.expect('retry 2 after failure', pg_temp.claim(a, u1), 'claimed:true:2');

  -- A stale attempt cannot overwrite the newer one.
  PERFORM public.finish_starter_task_run(a, 1::smallint, 'done', 5, NULL);
  PERFORM pg_temp.expect('stale finish ignored', (SELECT status FROM public.starter_task_runs WHERE idea_id = a), 'generating');

  PERFORM public.finish_starter_task_run(a, 2::smallint, 'failed', NULL, 'error');
  PERFORM pg_temp.expect('retry 3', pg_temp.claim(a, u1), 'claimed:true:3');
  PERFORM public.finish_starter_task_run(a, 3::smallint, 'failed', NULL, 'error');
  PERFORM pg_temp.expect('no tries left', pg_temp.claim(a, u1), 'no_tries_left:false:3');

  -- Lost run, no tasks written: re-claimed.
  PERFORM pg_temp.expect('first claim for u2', pg_temp.claim(c, u2), 'claimed:true:1');
  UPDATE public.starter_task_runs SET started_at = now() - interval '6 minutes' WHERE idea_id = c;
  PERFORM pg_temp.expect('lost run without tasks is re-claimed', pg_temp.claim(c, u2), 'claimed:true:2');

  -- Lost run WITH tasks since it started: marked done, not rewritten.
  UPDATE public.starter_task_runs SET started_at = now() - interval '6 minutes' WHERE idea_id = c;
  INSERT INTO public.board_tasks (idea_id, created_at) VALUES (c, now() - interval '5 minutes'), (c, now() - interval '5 minutes');
  PERFORM pg_temp.expect('lost run with tasks becomes done', pg_temp.claim(c, u2), 'done:false:2');
  PERFORM pg_temp.expect('done count recorded', (SELECT task_count::text FROM public.starter_task_runs WHERE idea_id = c), '2');
  PERFORM pg_temp.expect('done cannot be claimed again', pg_temp.claim(c, u2), 'done:false:2');
END $$;

-- Already-onboarded people cannot start a run.
INSERT INTO public.users VALUES ('00000000-0000-0000-0000-000000000004', now());
INSERT INTO public.ideas VALUES ('d0000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-000000000004');
SELECT pg_temp.expect('already onboarded is not eligible',
  pg_temp.claim('d0000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-000000000004'), 'not_eligible:false:0');

-- Permissions: a normal signed-in user cannot write the table or call the functions.
SET ROLE authenticated;
DO $$
BEGIN
  BEGIN
    INSERT INTO public.starter_task_runs (idea_id, user_id, status) VALUES (gen_random_uuid(), gen_random_uuid(), 'done');
    RAISE EXCEPTION 'FAIL: authenticated could insert';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok   authenticated cannot insert'; END;
  BEGIN
    PERFORM public.claim_starter_task_run(gen_random_uuid(), gen_random_uuid());
    RAISE EXCEPTION 'FAIL: authenticated could call claim';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok   authenticated cannot call claim'; END;
  BEGIN
    PERFORM public.finish_starter_task_run(gen_random_uuid(), 1::smallint, 'done', 1, NULL);
    RAISE EXCEPTION 'FAIL: authenticated could call finish';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok   authenticated cannot call finish'; END;
END $$;
RESET ROLE;
