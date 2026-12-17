-- Team chat, stage 2 (card #1158): replies, and passing a chat message on to one of the
-- owner's own AI sessions ("hand-over").
--
-- Additive only: the live site keeps working before and after this runs.
-- Routing happens in server code (board send, Telegram inbound), never in a trigger here,
-- so a post by an AI session or a row put straight into the table can never reach a session.

-- ---------------------------------------------------------------- replies
ALTER TABLE public.team_chat_messages ADD COLUMN reply_to_message_id uuid;
ALTER TABLE public.team_chat_messages
  ADD CONSTRAINT team_chat_messages_id_idea_key UNIQUE (id, idea_id);
-- Same project only (a reply can't point at another project's message). When the original is
-- removed for good only the pointer is cleared, never the project column.
ALTER TABLE public.team_chat_messages
  ADD CONSTRAINT team_chat_messages_reply_fk
  FOREIGN KEY (reply_to_message_id, idea_id)
  REFERENCES public.team_chat_messages (id, idea_id)
  ON DELETE SET NULL (reply_to_message_id);
CREATE INDEX team_chat_messages_reply_to_idx
  ON public.team_chat_messages (reply_to_message_id) WHERE reply_to_message_id IS NOT NULL;

-- ---------------------------------------------------------------- what a session says about itself
-- Owners can update their own session rows, so these are hints for the list, never proof:
-- every claim is re-checked on the server.
ALTER TABLE public.terminal_sessions
  -- The last time the Mac app checked in for this session, whatever state it reported.
  ADD COLUMN chat_ready_at timestamptz,
  ADD COLUMN chat_app_version text,
  ADD COLUMN chat_machine text,
  ADD COLUMN chat_conversation_id text,
  -- ready = safe to type right now; busy = open and able to take a message, but not safe at this
  -- moment (working, half-typed words, a question on screen); not_ready = cannot take messages
  -- at all (its hooks did not start). The list of sessions counts ready and busy; only a claim
  -- needs ready.
  ADD COLUMN chat_state text CHECK (chat_state IN ('ready', 'busy', 'not_ready'));

-- ---------------------------------------------------------------- hand-overs
CREATE TABLE public.team_chat_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES public.team_chat_messages(id) ON DELETE CASCADE,
  idea_id uuid NOT NULL REFERENCES public.ideas(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  tool text NOT NULL CHECK (tool IN ('claude', 'codex', 'antigravity')),
  -- Null only while the owner is still choosing which session.
  target_sid text,
  state text NOT NULL DEFAULT 'waiting'
    CHECK (state IN ('choosing', 'waiting', 'handing', 'passed', 'unsure', 'cancelled', 'expired', 'refused')),
  reason text,
  claim_id uuid,
  claimed_at timestamptz,
  passed_at timestamptz,
  -- Set when the owner types into the session after it was handed this message (see approve_step guard).
  owner_spoke_at timestamptz,
  target_label text,
  tg_chat_id text,
  tg_question_message_id text,
  tg_status_message_id text,
  -- The waiting reason the Telegram line last showed, so it is edited only when the reason changes.
  tg_shown_reason text,
  -- A plain Telegram message (no tool named) from a person alone on a project. "tool" then holds a
  -- placeholder until the owner picks a session (the choose function below sets the real tool).
  any_tool boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  CONSTRAINT team_chat_handovers_message_tool_key UNIQUE (message_id, tool),
  CONSTRAINT team_chat_handovers_target_chosen CHECK (state = 'choosing' OR target_sid IS NOT NULL OR state IN ('cancelled', 'expired', 'refused'))
);
CREATE INDEX team_chat_handovers_waiting_idx
  ON public.team_chat_handovers (target_sid) WHERE state = 'waiting';
CREATE INDEX team_chat_handovers_owner_idx ON public.team_chat_handovers (owner_id, created_at DESC);

ALTER TABLE public.team_chat_handovers ENABLE ROW LEVEL SECURITY;
-- The owner may read their own rows (live status line). Nobody can write from a browser.
REVOKE ALL ON public.team_chat_handovers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.team_chat_handovers TO authenticated;
CREATE POLICY "Owners can read their own hand-overs"
  ON public.team_chat_handovers FOR SELECT TO authenticated
  USING (owner_id = auth.uid());
ALTER PUBLICATION supabase_realtime ADD TABLE public.team_chat_handovers;

-- Deleting a message cancels what is still waiting on it.
CREATE OR REPLACE FUNCTION public.cancel_handovers_on_chat_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    UPDATE team_chat_handovers
       SET state = 'cancelled', reason = 'deleted'
     WHERE message_id = NEW.id AND state IN ('choosing', 'waiting');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER team_chat_cancel_handovers_on_delete
  AFTER UPDATE OF deleted_at ON public.team_chat_messages
  FOR EACH ROW EXECUTE FUNCTION public.cancel_handovers_on_chat_delete();

-- ---------------------------------------------------------------- claim
-- The Mac app asks for the oldest waiting message for one session, at the moment it is safe to
-- type. Everything is checked again here, and exactly one caller can win a row.
CREATE OR REPLACE FUNCTION public.claim_team_chat_handover(p_sid text)
RETURNS TABLE (
  handover_id uuid,
  claim_id uuid,
  tool text,
  body text,
  author_name text,
  posted_via text,
  sent_at timestamptz,
  project_title text,
  reply_body text,
  reply_was_mine boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sess terminal_sessions%ROWTYPE;
  v_h team_chat_handovers%ROWTYPE;
  v_claim uuid := gen_random_uuid();
  v_matches int;
BEGIN
  SELECT * INTO v_sess FROM terminal_sessions s WHERE s.sid = p_sid;
  IF NOT FOUND OR v_sess.status <> 'active' OR v_sess.expires_at <= now() THEN
    RETURN;
  END IF;

  SELECT h.* INTO v_h
    FROM team_chat_handovers h
    JOIN team_chat_messages m ON m.id = h.message_id
   WHERE h.state = 'waiting'
     AND h.owner_id = v_sess.user_id
     AND h.tool = v_sess.agent
     AND h.idea_id = v_sess.idea_id
     AND h.expires_at > now()
     AND m.created_at > now() - interval '24 hours'
     AND m.deleted_at IS NULL
     AND m.author_id = h.owner_id
     AND (
       h.target_sid = p_sid
       OR (
         -- A resumed session has a new id. It counts as the same one only with the same owner,
         -- tool and conversation, the original has ended, and exactly one active session matches.
         v_sess.chat_conversation_id IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM terminal_sessions o
            WHERE o.sid = h.target_sid AND o.status = 'ended'
              AND o.user_id = v_sess.user_id AND o.agent = v_sess.agent
              AND o.chat_conversation_id = v_sess.chat_conversation_id
         )
         AND (
           SELECT count(*) FROM terminal_sessions a
            WHERE a.user_id = v_sess.user_id AND a.agent = v_sess.agent
              AND a.status = 'active' AND a.expires_at > now()
              AND a.chat_conversation_id = v_sess.chat_conversation_id
         ) = 1
       )
     )
     AND (
       EXISTS (SELECT 1 FROM ideas i WHERE i.id = h.idea_id AND i.author_id = h.owner_id)
       OR EXISTS (SELECT 1 FROM collaborators c WHERE c.idea_id = h.idea_id AND c.user_id = h.owner_id)
     )
   ORDER BY h.created_at
   LIMIT 1
   FOR UPDATE OF h SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE team_chat_handovers
     SET state = 'handing', claim_id = v_claim, claimed_at = now(), target_sid = p_sid
   WHERE id = v_h.id;

  RETURN QUERY
  SELECT v_h.id, v_claim, v_h.tool, m.body, u.full_name, m.posted_via, m.created_at, i.title,
         rm.body,
         EXISTS (SELECT 1 FROM team_chat_message_sessions ms WHERE ms.message_id = rm.id AND ms.sid = p_sid)
    FROM team_chat_messages m
    JOIN users u ON u.id = m.author_id
    JOIN ideas i ON i.id = m.idea_id
    LEFT JOIN team_chat_messages rm ON rm.id = m.reply_to_message_id AND rm.idea_id = m.idea_id AND rm.deleted_at IS NULL
   WHERE m.id = v_h.message_id;
END;
$$;

-- The Mac app reports what it did with a claim.
--   passed: the text went in and was confirmed. unsure: typed, but not confirmed (never resent).
--   not_typed: nothing was typed, so it goes back to waiting.
--   refused: it can never be typed, so it ends as "not passed on" with the reason.
CREATE OR REPLACE FUNCTION public.finish_team_chat_handover(p_id uuid, p_claim_id uuid, p_result text, p_reason text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_h team_chat_handovers%ROWTYPE;
BEGIN
  IF p_result NOT IN ('passed', 'unsure', 'not_typed', 'refused') THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_h FROM team_chat_handovers WHERE id = p_id AND claim_id = p_claim_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_h.state = 'handing' THEN
    IF p_result = 'passed' THEN
      UPDATE team_chat_handovers SET state = 'passed', passed_at = now(), reason = NULL WHERE id = p_id;
      RETURN 'passed';
    ELSIF p_result = 'unsure' THEN
      UPDATE team_chat_handovers SET state = 'unsure', reason = left(p_reason, 80) WHERE id = p_id;
      RETURN 'unsure';
    ELSIF p_result = 'refused' THEN
      -- The text can never be typed (too long for the session), so it ends here with a reason.
      UPDATE team_chat_handovers SET state = 'refused', reason = left(p_reason, 160) WHERE id = p_id;
      RETURN 'refused';
    ELSE
      UPDATE team_chat_handovers SET state = 'waiting', claim_id = NULL, claimed_at = NULL, reason = left(p_reason, 80) WHERE id = p_id;
      RETURN 'waiting';
    END IF;
  ELSIF v_h.state = 'unsure' AND p_result = 'passed' THEN
    -- A late proof turns "unsure" into "passed".
    UPDATE team_chat_handovers SET state = 'passed', passed_at = now(), reason = NULL WHERE id = p_id;
    RETURN 'passed';
  END IF;
  RETURN v_h.state;
END;
$$;

-- The owner picked one session (Telegram). Only from "choosing", once, and only their own
-- session of that tool on that project that has checked in. A session that has closed since the
-- question was asked is still accepted: the message waits ("closed") for it to be resumed, so
-- pressing the button never loses the message.
CREATE OR REPLACE FUNCTION public.choose_team_chat_handover(p_id uuid, p_owner uuid, p_sid text, p_label text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_h team_chat_handovers%ROWTYPE;
BEGIN
  SELECT * INTO v_h FROM team_chat_handovers
   WHERE id = p_id AND owner_id = p_owner AND state = 'choosing' AND expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM terminal_sessions s
     WHERE s.sid = p_sid AND s.user_id = p_owner
       AND s.agent IN ('claude', 'codex', 'antigravity')
       AND (v_h.any_tool OR s.agent = v_h.tool) AND s.idea_id = v_h.idea_id
       AND s.chat_ready_at IS NOT NULL AND s.chat_app_version IS NOT NULL
  ) THEN
    RETURN false;
  END IF;
  UPDATE team_chat_handovers
     SET state = 'waiting', target_sid = p_sid, target_label = left(p_label, 80),
         reason = (SELECT CASE WHEN s.status <> 'active' OR s.expires_at <= now() THEN 'closed' END
                     FROM terminal_sessions s WHERE s.sid = p_sid AND s.user_id = p_owner),
         tool = (SELECT s.agent FROM terminal_sessions s WHERE s.sid = p_sid AND s.user_id = p_owner),
         any_tool = false
   WHERE id = p_id;
  RETURN true;
END;
$$;

-- Once a minute: a claim nobody reported within 60 seconds is "unsure" (never resent),
-- anything past its time is "expired", and a deleted message cancels.
CREATE OR REPLACE FUNCTION public.sweep_team_chat_handovers()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE team_chat_handovers SET state = 'unsure', reason = 'no_report'
   WHERE state = 'handing' AND claimed_at < now() - interval '60 seconds';
  UPDATE team_chat_handovers h SET state = 'cancelled', reason = 'deleted'
    FROM team_chat_messages m
   WHERE h.message_id = m.id AND h.state IN ('choosing', 'waiting') AND m.deleted_at IS NOT NULL;
  UPDATE team_chat_handovers SET state = 'expired', reason = 'timed_out'
   WHERE state IN ('choosing', 'waiting') AND expires_at <= now();
  -- Why a waiting one is waiting, for the status line: its session closed, or its Mac went quiet.
  UPDATE team_chat_handovers h
     SET reason = x.why
    FROM (
      SELECT h2.id,
             CASE
               WHEN s.sid IS NULL OR s.status <> 'active' OR s.expires_at <= now() THEN 'closed'
               WHEN s.chat_ready_at IS NULL OR s.chat_ready_at < now() - interval '12 minutes' THEN 'offline'
             END AS why
        FROM team_chat_handovers h2
        LEFT JOIN terminal_sessions s ON s.sid = h2.target_sid
       WHERE h2.state = 'waiting'
    ) x
   WHERE h.id = x.id
     AND ((x.why IS NOT NULL AND h.reason IS DISTINCT FROM x.why)
          OR (x.why IS NULL AND h.reason IN ('closed', 'offline')));
END;
$$;

SELECT cron.schedule(
  'sweep-team-chat-handovers',
  '* * * * *',
  $$SELECT public.sweep_team_chat_handovers()$$
);

-- ---------------------------------------------------------------- function rights
-- Nobody but the server (service role) and the database itself can call these.
REVOKE ALL ON FUNCTION public.cancel_handovers_on_chat_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_team_chat_handover(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_team_chat_handover(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.choose_team_chat_handover(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sweep_team_chat_handovers() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_team_chat_handover(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_team_chat_handover(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.choose_team_chat_handover(uuid, uuid, text, text) TO service_role;
