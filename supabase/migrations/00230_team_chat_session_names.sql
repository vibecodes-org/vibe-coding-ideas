-- Team chat, stage 1b (card #1158): names for AI session posts, own sessions reach
-- the owner's phone, and the Telegram project switches.
--
-- Apply this BEFORE the site that uses it is deployed: the new site writes
-- `session_tool` and `chat_app_connect_codes.idea_id`, which the old database lacks.

-- ---------------------------------------------------------------- names
-- Only the tool name goes on the message: live updates publish this table, so no
-- session id may ever be stored here.
ALTER TABLE public.team_chat_messages
  ADD COLUMN session_tool text
  CHECK (session_tool IN ('claude', 'codex', 'antigravity'));

-- Same as 00228, plus: a signed-in user can never set session_tool. Only the
-- server (which has checked the session's proof) writes it.
DROP POLICY IF EXISTS "Team members can post team chat" ON public.team_chat_messages;
CREATE POLICY "Team members can post team chat"
  ON public.team_chat_messages FOR INSERT TO authenticated
  WITH CHECK (
    is_idea_team_member(idea_id, auth.uid())
    AND posted_via IN ('board', 'ai_session', 'agent')
    AND deleted_at IS NULL
    AND session_tool IS NULL
    AND (
      auth.uid() = author_id
      OR is_bot_owner(author_id, auth.uid())
      OR is_idea_agent(author_id, idea_id)
    )
  );

-- Which session wrote a message. Server only (never published, no policies).
CREATE TABLE public.team_chat_message_sessions (
  message_id uuid PRIMARY KEY REFERENCES public.team_chat_messages(id) ON DELETE CASCADE,
  sid text NOT NULL,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX team_chat_message_sessions_user_sid_idx
  ON public.team_chat_message_sessions (user_id, sid);
ALTER TABLE public.team_chat_message_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.team_chat_message_sessions FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- switches: records
-- "Has connected before". Survives disconnecting; goes with the account.
CREATE TABLE public.chat_app_setups (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('telegram', 'whatsapp')),
  first_connected_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, app)
);
ALTER TABLE public.chat_app_setups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_app_setups FROM PUBLIC, anon, authenticated;

-- People already connected count as "not first": their switches stay as they are.
INSERT INTO public.chat_app_setups (user_id, app, first_connected_at)
SELECT l.user_id, l.app, l.connected_at FROM public.chat_app_links l
ON CONFLICT DO NOTHING;

-- The board the person started connecting from.
ALTER TABLE public.chat_app_connect_codes
  ADD COLUMN idea_id uuid REFERENCES public.ideas(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------- queue: own sessions
-- Same as 00229 except the recipient test: a session's own post also goes to its owner.
CREATE OR REPLACE FUNCTION public.enqueue_team_chat_app_posts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_added int := 0;
BEGIN
  BEGIN
    IF NEW.deleted_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
    INSERT INTO chat_app_deliveries (app, user_id, idea_id, message_id, kind, due_at)
    SELECT l.app, l.user_id, NEW.idea_id, NEW.id, 'post',
           CASE WHEN r.last_seen_at IS NOT NULL AND r.last_seen_at > now() - interval '2 minutes'
                THEN now() + interval '15 seconds' ELSE now() END
      FROM chat_app_links l
      JOIN users u ON u.id = l.user_id AND u.is_bot = false
      LEFT JOIN team_chat_reads r ON r.idea_id = NEW.idea_id AND r.user_id = l.user_id
     WHERE l.blocked_at IS NULL
       AND (l.user_id <> NEW.author_id OR NEW.posted_via = 'ai_session')
       AND (
         EXISTS (SELECT 1 FROM ideas i WHERE i.id = NEW.idea_id AND i.author_id = l.user_id)
         OR EXISTS (SELECT 1 FROM collaborators c WHERE c.idea_id = NEW.idea_id AND c.user_id = l.user_id)
       )
       AND NOT EXISTS (
         SELECT 1 FROM chat_app_mutes m
          WHERE m.user_id = l.user_id AND m.app = l.app AND m.idea_id = NEW.idea_id
       )
    ON CONFLICT (message_id, user_id, app, kind) DO NOTHING;
    GET DIAGNOSTICS v_added = ROW_COUNT;
    IF v_added > 0 THEN
      PERFORM ping_chat_app_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'enqueue_team_chat_app_posts failed: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------- connect code
-- As 00229, plus: on the first connection set the project switches in the same
-- transaction as the link, so no message can slip out in between. No catch-all:
-- a failure here undoes the connection too, and the code stays usable.
CREATE OR REPLACE FUNCTION public.consume_chat_app_code(
  p_app text,
  p_code_hash text,
  p_external_id text,
  p_username text,
  p_display_name text
)
RETURNS TABLE (outcome text, owner_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code chat_app_connect_codes%ROWTYPE;
  v_mine chat_app_links%ROWTYPE;
  v_taken uuid;
  v_has_mine boolean;
  v_first boolean := false;
  v_board uuid;
  v_rows int := 0;
BEGIN
  SELECT * INTO v_code FROM chat_app_connect_codes c
   WHERE c.app = p_app AND c.code_hash = p_code_hash
   FOR UPDATE;
  IF NOT FOUND OR v_code.expires_at <= now() THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT * INTO v_mine FROM chat_app_links l WHERE l.user_id = v_code.user_id AND l.app = p_app;
  v_has_mine := FOUND;

  IF v_code.used_at IS NOT NULL THEN
    -- Pressing the same link twice from the same account is harmless.
    IF v_code.result = 'connected' AND v_has_mine AND v_mine.external_id = p_external_id THEN
      RETURN QUERY SELECT 'connected'::text, v_code.user_id;
    ELSE
      RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
    END IF;
    RETURN;
  END IF;

  SELECT l.user_id INTO v_taken FROM chat_app_links l
   WHERE l.app = p_app AND l.external_id = p_external_id AND l.user_id <> v_code.user_id;
  IF v_taken IS NOT NULL THEN
    UPDATE chat_app_connect_codes c SET used_at = now(), result = 'already_linked'
     WHERE c.user_id = v_code.user_id AND c.app = p_app;
    RETURN QUERY SELECT 'already_linked'::text, v_code.user_id;
    RETURN;
  END IF;

  IF v_has_mine AND v_mine.external_id <> p_external_id THEN
    UPDATE chat_app_connect_codes c SET used_at = now(), result = 'other_connected'
     WHERE c.user_id = v_code.user_id AND c.app = p_app;
    RETURN QUERY SELECT 'other_connected'::text, v_code.user_id;
    RETURN;
  END IF;

  INSERT INTO chat_app_links (user_id, app, external_id, username, display_name)
  VALUES (v_code.user_id, p_app, p_external_id, p_username, p_display_name)
  ON CONFLICT ON CONSTRAINT chat_app_links_pkey DO UPDATE
    SET username = EXCLUDED.username, display_name = EXCLUDED.display_name, blocked_at = NULL;

  IF NOT v_has_mine THEN
    INSERT INTO chat_app_setups (user_id, app) VALUES (v_code.user_id, p_app)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_first := v_rows = 1;

    -- The board counts only while the person is still on that project's team.
    SELECT i.id INTO v_board FROM ideas i
     WHERE i.id = v_code.idea_id
       AND (i.author_id = v_code.user_id
            OR EXISTS (SELECT 1 FROM collaborators c WHERE c.idea_id = i.id AND c.user_id = v_code.user_id));

    IF v_first THEN
      INSERT INTO chat_app_mutes (user_id, app, idea_id)
      SELECT v_code.user_id, p_app, p.id FROM (
        SELECT i.id FROM ideas i WHERE i.author_id = v_code.user_id
        UNION
        SELECT c.idea_id FROM collaborators c WHERE c.user_id = v_code.user_id
      ) p
      WHERE p.id IS DISTINCT FROM v_board
      ON CONFLICT DO NOTHING;
    END IF;

    IF v_board IS NOT NULL THEN
      DELETE FROM chat_app_mutes m
       WHERE m.user_id = v_code.user_id AND m.app = p_app AND m.idea_id = v_board;
    END IF;
  END IF;

  UPDATE chat_app_connect_codes c SET used_at = now(), result = 'connected'
   WHERE c.user_id = v_code.user_id AND c.app = p_app;
  RETURN QUERY SELECT 'connected'::text, v_code.user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_chat_app_code(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_chat_app_code(text, text, text, text, text) TO service_role;

-- ---------------------------------------------------------------- new projects start off
-- Rows are added to ideas and collaborators from several places, so a trigger covers
-- them all. A fault here must never stop a project being created or joined.
CREATE OR REPLACE FUNCTION public.chat_app_mute_new_project_idea()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    INSERT INTO chat_app_mutes (user_id, app, idea_id)
    SELECT s.user_id, s.app, NEW.id FROM chat_app_setups s WHERE s.user_id = NEW.author_id
    ON CONFLICT DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'chat_app_mute_new_project_idea failed: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.chat_app_mute_new_project_collab()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    INSERT INTO chat_app_mutes (user_id, app, idea_id)
    SELECT s.user_id, s.app, NEW.idea_id FROM chat_app_setups s WHERE s.user_id = NEW.user_id
    ON CONFLICT DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'chat_app_mute_new_project_collab failed: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ideas_chat_app_mute_new_project
  AFTER INSERT ON public.ideas
  FOR EACH ROW EXECUTE FUNCTION public.chat_app_mute_new_project_idea();
CREATE TRIGGER collaborators_chat_app_mute_new_project
  AFTER INSERT ON public.collaborators
  FOR EACH ROW EXECUTE FUNCTION public.chat_app_mute_new_project_collab();

REVOKE ALL ON FUNCTION public.chat_app_mute_new_project_idea() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.chat_app_mute_new_project_collab() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_team_chat_app_posts() FROM PUBLIC, anon, authenticated;
