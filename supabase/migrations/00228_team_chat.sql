-- Team chat (card #1144, part 1): one chat per project, readable only by the
-- project team (owner, collaborators, project agents) - public projects too.

CREATE TABLE public.team_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idea_id uuid NOT NULL REFERENCES public.ideas(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  body text NOT NULL,
  posted_via text NOT NULL DEFAULT 'board'
    CHECK (posted_via IN ('board', 'ai_session', 'agent', 'telegram', 'whatsapp')),
  mentions uuid[] NOT NULL DEFAULT '{}',
  edited_at timestamptz,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (to_tsvector('english', body)) STORED,
  CONSTRAINT team_chat_body_length CHECK (
    deleted_at IS NOT NULL OR char_length(body) BETWEEN 1 AND 4000
  )
);

CREATE INDEX team_chat_messages_idea_created_idx
  ON public.team_chat_messages (idea_id, created_at DESC);
CREATE INDEX team_chat_messages_search_idx
  ON public.team_chat_messages USING gin (search);

CREATE TABLE public.team_chat_reads (
  idea_id uuid NOT NULL REFERENCES public.ideas(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (idea_id, user_id)
);

ALTER TABLE public.notifications
  ADD COLUMN team_chat_message_id uuid
  REFERENCES public.team_chat_messages(id) ON DELETE CASCADE;

CREATE INDEX notifications_team_chat_message_idx
  ON public.notifications (team_chat_message_id)
  WHERE team_chat_message_id IS NOT NULL;

-- ---------------------------------------------------------------- RLS
ALTER TABLE public.team_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_chat_reads ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Team members can read team chat"
  ON public.team_chat_messages FOR SELECT TO authenticated
  USING (is_idea_team_member(idea_id, auth.uid()));

-- Same shape as the card-comments insert rule (00156). No UPDATE/DELETE policy:
-- edits and deletes go through the two functions below.
CREATE POLICY "Team members can post team chat"
  ON public.team_chat_messages FOR INSERT TO authenticated
  WITH CHECK (
    is_idea_team_member(idea_id, auth.uid())
    AND posted_via IN ('board', 'ai_session', 'agent')
    AND deleted_at IS NULL
    AND (
      auth.uid() = author_id
      OR is_bot_owner(author_id, auth.uid())
      OR is_idea_agent(author_id, idea_id)
    )
  );

CREATE POLICY "Team members can read chat presence"
  ON public.team_chat_reads FOR SELECT TO authenticated
  USING (is_idea_team_member(idea_id, auth.uid()));

CREATE POLICY "Users can add their own chat read row"
  ON public.team_chat_reads FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND is_idea_team_member(idea_id, auth.uid()));

CREATE POLICY "Users can update their own chat read row"
  ON public.team_chat_reads FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid() AND is_idea_team_member(idea_id, auth.uid()));

-- ---------------------------------------------------------------- edit / delete
CREATE OR REPLACE FUNCTION public.edit_team_chat_message(p_id uuid, p_body text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_msg team_chat_messages%ROWTYPE;
BEGIN
  SELECT * INTO v_msg FROM team_chat_messages WHERE id = p_id;
  IF NOT FOUND OR v_msg.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Message not found';
  END IF;
  IF NOT is_idea_team_member(v_msg.idea_id, auth.uid())
     OR NOT (v_msg.author_id = auth.uid() OR is_bot_owner(v_msg.author_id, auth.uid())) THEN
    RAISE EXCEPTION 'You can only edit your own messages';
  END IF;
  IF p_body IS NULL OR char_length(btrim(p_body)) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'Message must be 1 to 4000 characters';
  END IF;
  UPDATE team_chat_messages
     SET body = btrim(p_body), edited_at = now()
   WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_team_chat_message(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_msg team_chat_messages%ROWTYPE;
  v_owner uuid;
BEGIN
  SELECT * INTO v_msg FROM team_chat_messages WHERE id = p_id;
  IF NOT FOUND OR v_msg.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Message not found';
  END IF;
  SELECT author_id INTO v_owner FROM ideas WHERE id = v_msg.idea_id;
  IF NOT is_idea_team_member(v_msg.idea_id, auth.uid())
     OR NOT (
       v_msg.author_id = auth.uid()
       OR is_bot_owner(v_msg.author_id, auth.uid())
       OR v_owner = auth.uid()
     ) THEN
    RAISE EXCEPTION 'You cannot delete this message';
  END IF;
  -- Soft delete: the row stays (live listeners and later outside-app copies
  -- need to hear about it) but the text is gone for good.
  UPDATE team_chat_messages
     SET body = '', mentions = '{}', deleted_at = now(), deleted_by = auth.uid()
   WHERE id = p_id;
END;
$$;

REVOKE ALL ON FUNCTION public.edit_team_chat_message(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_team_chat_message(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_team_chat_message(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_team_chat_message(uuid) TO authenticated;

-- ---------------------------------------------------------------- search
-- Runs with the caller's rights, so the read policy above applies.
CREATE OR REPLACE FUNCTION public.search_team_chat(
  p_idea_id uuid,
  p_query text,
  p_before timestamptz DEFAULT NULL,
  p_limit int DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  idea_id uuid,
  author_id uuid,
  body text,
  snippet text,
  posted_via text,
  created_at timestamptz,
  edited_at timestamptz
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT m.id, m.idea_id, m.author_id, m.body,
         ts_headline('english', m.body, websearch_to_tsquery('english', p_query),
                     'StartSel=<<,StopSel=>>,MaxFragments=1,MaxWords=30,MinWords=8') AS snippet,
         m.posted_via, m.created_at, m.edited_at
    FROM team_chat_messages m
   WHERE m.idea_id = p_idea_id
     AND m.deleted_at IS NULL
     AND (p_before IS NULL OR m.created_at < p_before)
     AND (
       m.search @@ websearch_to_tsquery('english', p_query)
       OR (
         char_length(p_query) >= 3
         AND m.body ILIKE '%' ||
             replace(replace(replace(p_query, '\', '\\'), '%', '\%'), '_', '\_') || '%'
       )
     )
   ORDER BY m.created_at DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
$$;

-- The messages around one message (5 before, itself, 5 after), oldest first.
CREATE OR REPLACE FUNCTION public.team_chat_context(p_idea_id uuid, p_message_id uuid)
RETURNS SETOF public.team_chat_messages
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH target AS (
    SELECT created_at FROM team_chat_messages
     WHERE id = p_message_id AND idea_id = p_idea_id
  )
  SELECT * FROM (
    (SELECT m.* FROM team_chat_messages m, target t
      WHERE m.idea_id = p_idea_id AND m.created_at <= t.created_at
      ORDER BY m.created_at DESC LIMIT 6)
    UNION ALL
    (SELECT m.* FROM team_chat_messages m, target t
      WHERE m.idea_id = p_idea_id AND m.created_at > t.created_at
      ORDER BY m.created_at ASC LIMIT 5)
  ) ctx
  ORDER BY created_at ASC;
$$;

REVOKE ALL ON FUNCTION public.search_team_chat(uuid, text, timestamptz, int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.team_chat_context(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_team_chat(uuid, text, timestamptz, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.team_chat_context(uuid, uuid) TO authenticated;

-- ---------------------------------------------------------------- live updates
ALTER PUBLICATION supabase_realtime ADD TABLE public.team_chat_messages;
