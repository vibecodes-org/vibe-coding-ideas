-- Outside chat apps for team chat (card #1144, stage 1: Telegram).
--
-- Tables are named for "chat app", not Telegram, so a later app can reuse them.
-- Everything here is SERVER ONLY: row rules on, no policies, and all rights
-- revoked from the public roles. The revoke matters: this database grants new
-- public tables and functions to signed-in users by default, and row rules with
-- no policy are only a second lock. Nothing about a link goes in `users` (readable
-- by everyone) or `platform_settings` (readable by every signed-in user). No phone
-- number is stored anywhere. These tables are NOT in the realtime publication.

-- ---------------------------------------------------------------- tables
CREATE TABLE public.chat_app_links (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('telegram', 'whatsapp')),
  external_id text NOT NULL,
  username text,
  display_name text,
  connected_at timestamptz NOT NULL DEFAULT now(),
  blocked_at timestamptz,
  next_send_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, app),
  UNIQUE (app, external_id)
);

CREATE TABLE public.chat_app_connect_codes (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('telegram', 'whatsapp')),
  code_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  result text CHECK (result IN ('connected', 'already_linked', 'other_connected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, app)
);

CREATE TABLE public.chat_app_mutes (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  app text NOT NULL CHECK (app IN ('telegram', 'whatsapp')),
  idea_id uuid NOT NULL REFERENCES public.ideas(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, app, idea_id)
);

-- One waiting or finished send. No message text is stored here: the text is read
-- from team_chat_messages at send time.
CREATE TABLE public.chat_app_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app text NOT NULL CHECK (app IN ('telegram', 'whatsapp')),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  idea_id uuid NOT NULL REFERENCES public.ideas(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.team_chat_messages(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('post', 'remove')),
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'sending', 'sent', 'skipped', 'failed', 'unknown')),
  due_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  attempts int NOT NULL DEFAULT 0,
  external_chat_id text,
  external_message_id text,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (message_id, user_id, app, kind)
);

CREATE INDEX chat_app_deliveries_due_idx
  ON public.chat_app_deliveries (app, due_at) WHERE state IN ('pending', 'sending');
CREATE INDEX chat_app_deliveries_user_idx
  ON public.chat_app_deliveries (user_id, app, created_at);
CREATE INDEX chat_app_deliveries_reply_idx
  ON public.chat_app_deliveries (app, external_chat_id, external_message_id)
  WHERE external_message_id IS NOT NULL;

-- One row per incoming update, so a repeated call from the app does nothing twice,
-- and a "which project?" question can wait for its answer.
CREATE TABLE public.chat_app_inbound (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app text NOT NULL CHECK (app IN ('telegram', 'whatsapp')),
  update_id bigint NOT NULL,
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  chat_message_id uuid NOT NULL DEFAULT gen_random_uuid(),
  body text,
  idea_id uuid REFERENCES public.ideas(id) ON DELETE SET NULL,
  prompt_message_id text,
  state text NOT NULL DEFAULT 'received'
    CHECK (state IN ('received', 'awaiting_project', 'posted', 'refused', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  UNIQUE (app, update_id)
);

CREATE INDEX chat_app_inbound_user_idx ON public.chat_app_inbound (user_id, app, created_at);

-- One row per app: which bot is registered. Never the key itself.
CREATE TABLE public.chat_app_state (
  app text PRIMARY KEY CHECK (app IN ('telegram', 'whatsapp')),
  bot_username text,
  key_fingerprint text,
  webhook_set_at timestamptz,
  paused_until timestamptz
);

-- ---------------------------------------------------------------- locks
ALTER TABLE public.chat_app_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_app_connect_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_app_mutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_app_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_app_inbound ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_app_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.chat_app_links FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.chat_app_connect_codes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.chat_app_mutes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.chat_app_deliveries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.chat_app_inbound FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.chat_app_state FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- ping
-- Same pattern as the notification email trigger (00167): reads the existing
-- webhook secret from Vault, does nothing when it is blank (local development).
CREATE OR REPLACE FUNCTION public.ping_chat_app_delivery()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  webhook_secret text;
BEGIN
  SELECT decrypted_secret INTO webhook_secret
    FROM vault.decrypted_secrets
   WHERE name = 'notification_webhook_secret'
   LIMIT 1;
  IF webhook_secret IS NULL OR webhook_secret = '' THEN
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := 'https://vibecodes.co.uk/api/chat-apps/deliver',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || webhook_secret
    ),
    body := '{}'::jsonb
  );
END;
$$;

-- ---------------------------------------------------------------- new message -> waiting sends
-- Recipients: people (not agents) on the team, owner or collaborator, who are not the
-- author, with an unblocked link and no mute for this project. A person who was on the
-- board within the last 2 minutes gets it 15 seconds later, and it is skipped if they
-- read it meanwhile. Everything is inside an exception block: a fault here must never
-- stop the chat message from saving.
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
       AND l.user_id <> NEW.author_id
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

CREATE TRIGGER team_chat_messages_enqueue_chat_app_posts
  AFTER INSERT ON public.team_chat_messages
  FOR EACH ROW EXECUTE FUNCTION public.enqueue_team_chat_app_posts();

-- ---------------------------------------------------------------- delete -> removals
-- Cancels sends still waiting, and adds a removal for copies already sent, being sent,
-- or of unknown result. Mutes and team membership do not stop a removal.
CREATE OR REPLACE FUNCTION public.enqueue_team_chat_app_removals()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_added int := 0;
BEGIN
  BEGIN
    UPDATE chat_app_deliveries
       SET state = 'skipped', reason = 'message deleted'
     WHERE message_id = NEW.id AND kind = 'post' AND state = 'pending';
    INSERT INTO chat_app_deliveries (app, user_id, idea_id, message_id, kind, due_at)
    SELECT d.app, d.user_id, d.idea_id, d.message_id, 'remove', now()
      FROM chat_app_deliveries d
     WHERE d.message_id = NEW.id AND d.kind = 'post'
       AND d.state IN ('sent', 'sending', 'unknown')
    ON CONFLICT (message_id, user_id, app, kind) DO NOTHING;
    GET DIAGNOSTICS v_added = ROW_COUNT;
    IF v_added > 0 THEN
      PERFORM ping_chat_app_delivery();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'enqueue_team_chat_app_removals failed: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;

CREATE TRIGGER team_chat_messages_enqueue_chat_app_removals
  AFTER UPDATE OF deleted_at ON public.team_chat_messages
  FOR EACH ROW
  WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION public.enqueue_team_chat_app_removals();

-- ---------------------------------------------------------------- claiming
-- Picks, per person, their oldest unfinished send if it is due. Locks the link row
-- (SKIP LOCKED), so two workers never take the same person, marks the send as being
-- sent with a 2 minute lease, and holds the person's next send back by 1.1 seconds.
-- That gives order, about one a second per person, and no double sends.
CREATE OR REPLACE FUNCTION public.claim_chat_app_deliveries(p_limit int, p_app text DEFAULT 'telegram')
RETURNS SETOF public.chat_app_deliveries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link record;
  v_row chat_app_deliveries%ROWTYPE;
  v_taken int := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM chat_app_state s WHERE s.app = p_app AND s.paused_until > now()) THEN
    RETURN;
  END IF;
  FOR v_link IN
    SELECT l.user_id, l.app
      FROM chat_app_links l
     WHERE l.app = p_app AND l.blocked_at IS NULL AND l.next_send_at <= now()
       AND NOT EXISTS (
         SELECT 1 FROM chat_app_deliveries d
          WHERE d.user_id = l.user_id AND d.app = l.app
            AND d.state = 'sending' AND d.lease_until > now()
       )
       AND EXISTS (
         SELECT 1 FROM chat_app_deliveries d
          WHERE d.user_id = l.user_id AND d.app = l.app
            AND d.state = 'pending' AND d.due_at <= now()
       )
     ORDER BY l.next_send_at
       FOR UPDATE OF l SKIP LOCKED
  LOOP
    EXIT WHEN v_taken >= GREATEST(COALESCE(p_limit, 1), 1);
    SELECT * INTO v_row
      FROM chat_app_deliveries d
     WHERE d.user_id = v_link.user_id AND d.app = v_link.app AND d.state = 'pending'
     ORDER BY d.created_at, d.id
     LIMIT 1;
    CONTINUE WHEN NOT FOUND OR v_row.due_at > now();
    UPDATE chat_app_deliveries
       SET state = 'sending', lease_until = now() + interval '2 minutes', attempts = attempts + 1
     WHERE id = v_row.id
     RETURNING * INTO v_row;
    UPDATE chat_app_links
       SET next_send_at = now() + interval '1.1 seconds'
     WHERE user_id = v_link.user_id AND app = v_link.app;
    v_taken := v_taken + 1;
    RETURN NEXT v_row;
  END LOOP;
  RETURN;
END;
$$;

-- ---------------------------------------------------------------- connect code
-- One transaction: check the code (hash, expiry, unused), then link or record why not.
-- The code row is locked, so two simultaneous uses connect one account.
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
  UPDATE chat_app_connect_codes c SET used_at = now(), result = 'connected'
   WHERE c.user_id = v_code.user_id AND c.app = p_app;
  RETURN QUERY SELECT 'connected'::text, v_code.user_id;
END;
$$;

-- ---------------------------------------------------------------- sweep
-- Every minute: a send whose lease ran out is "unknown" (never resent), a send waiting
-- over 6 hours is failed, old records are deleted, unchosen incoming text is cleared.
-- Pings the deliver address only if something is due.
CREATE OR REPLACE FUNCTION public.sweep_chat_app_deliveries()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE chat_app_deliveries
     SET state = 'unknown', reason = 'lease expired'
   WHERE state = 'sending' AND lease_until < now();
  UPDATE chat_app_deliveries
     SET state = 'failed', reason = 'waited over 6 hours'
   WHERE state = 'pending' AND created_at < now() - interval '6 hours';
  DELETE FROM chat_app_deliveries WHERE created_at < now() - interval '90 days';
  DELETE FROM chat_app_inbound WHERE created_at < now() - interval '90 days';
  DELETE FROM chat_app_connect_codes WHERE expires_at < now() - interval '1 day';
  UPDATE chat_app_inbound
     SET body = NULL, state = 'cancelled'
   WHERE state = 'awaiting_project' AND expires_at < now();
  UPDATE chat_app_inbound
     SET body = NULL
   WHERE body IS NOT NULL AND state IN ('posted', 'refused', 'cancelled');
  IF EXISTS (SELECT 1 FROM chat_app_deliveries WHERE state = 'pending' AND due_at <= now()) THEN
    PERFORM ping_chat_app_delivery();
  END IF;
END;
$$;

SELECT cron.schedule(
  'sweep-chat-app-deliveries',
  '* * * * *',
  $$SELECT public.sweep_chat_app_deliveries()$$
);

-- ---------------------------------------------------------------- function rights
-- Nobody but the server (service role) and the database itself can call these.
REVOKE ALL ON FUNCTION public.ping_chat_app_delivery() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_team_chat_app_posts() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enqueue_team_chat_app_removals() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_chat_app_deliveries(int, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_chat_app_code(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sweep_chat_app_deliveries() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_chat_app_deliveries(int, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_chat_app_code(text, text, text, text, text) TO service_role;
