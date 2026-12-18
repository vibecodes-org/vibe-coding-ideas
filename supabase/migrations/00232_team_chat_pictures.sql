-- Pictures in team chat (card #1162, stage 1).
--
-- Pictures live in a jsonb column on the message (not a separate table): the outside-app
-- copy is queued by an AFTER INSERT trigger that fires straight away, so the pictures must be
-- in the same insert, and live updates carry the whole row.

-- ---------------------------------------------------------------- message column
ALTER TABLE public.team_chat_messages
  ADD COLUMN pictures jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.team_chat_messages
  ADD CONSTRAINT team_chat_pictures_shape CHECK (
    jsonb_typeof(pictures) = 'array' AND jsonb_array_length(pictures) <= 10
  );

-- A message may be pictures only.
ALTER TABLE public.team_chat_messages DROP CONSTRAINT team_chat_body_length;
ALTER TABLE public.team_chat_messages
  ADD CONSTRAINT team_chat_body_length CHECK (
    deleted_at IS NOT NULL
    OR (
      char_length(body) <= 4000
      AND (char_length(body) >= 1 OR jsonb_array_length(pictures) >= 1)
    )
  );

-- Each picture must sit in the message's own project and author folder, be one of the four
-- allowed kinds and be at most 50 MB. A CHECK cannot loop over an array, so this is a trigger.
-- It stops a message pointing at another project's picture (the outside-app sender reads files
-- with full rights).
CREATE OR REPLACE FUNCTION public.check_team_chat_pictures()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  p jsonb;
BEGIN
  IF jsonb_typeof(NEW.pictures) <> 'array' OR jsonb_array_length(NEW.pictures) = 0 THEN
    RETURN NEW;
  END IF;
  FOR p IN SELECT * FROM jsonb_array_elements(NEW.pictures) LOOP
    IF jsonb_typeof(p) <> 'object'
       OR jsonb_typeof(p->'path') IS DISTINCT FROM 'string'
       OR left(p->>'path', 74) <> NEW.idea_id::text || '/' || NEW.author_id::text || '/' THEN
      RAISE EXCEPTION 'A picture is not in this project''s folder';
    END IF;
    IF (p->>'mime') IS NULL OR (p->>'mime') NOT IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp') THEN
      RAISE EXCEPTION 'Only PNG, JPEG, GIF and WebP pictures can be sent';
    END IF;
    IF jsonb_typeof(p->'size') IS DISTINCT FROM 'number' OR (p->>'size')::numeric > 52428800 THEN
      RAISE EXCEPTION 'Pictures can be up to 50 MB';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE TRIGGER team_chat_messages_check_pictures
  BEFORE INSERT ON public.team_chat_messages
  FOR EACH ROW EXECUTE FUNCTION public.check_team_chat_pictures();

-- ---------------------------------------------------------------- outside-app copies
-- A picture message can be several Telegram messages (an album, or text plus pictures).
-- The old single column stays (first id) so older rows and reply matching keep working.
ALTER TABLE public.chat_app_deliveries ADD COLUMN external_message_ids text[];

-- A picture waiting for a "which project?" answer, and the album it belongs to.
-- One row per album is its leader (the first update to arrive); the unique index makes sure two
-- updates arriving at the same moment cannot both become the leader. The others add their picture
-- to the leader in one database step (append_inbound_album_picture).
ALTER TABLE public.chat_app_inbound
  ADD COLUMN pictures jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN media_group_id text,
  ADD COLUMN album_leader boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX chat_app_inbound_album_leader_idx
  ON public.chat_app_inbound (user_id, media_group_id) WHERE album_leader;
CREATE INDEX chat_app_inbound_group_idx
  ON public.chat_app_inbound (user_id, media_group_id) WHERE media_group_id IS NOT NULL;

-- Adds one picture to an album's leader while the leader is still collecting (received or waiting
-- for a project). Returns 'appended' (also when it was already there), 'full' (10 already) or
-- 'closed' (the leader has been posted, refused or cancelled, so the caller posts it itself).
CREATE OR REPLACE FUNCTION public.append_inbound_album_picture(p_leader uuid, p_ref jsonb, p_max integer)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_state text;
  v_count integer;
BEGIN
  UPDATE chat_app_inbound
     SET pictures = pictures || jsonb_build_array(p_ref)
   WHERE id = p_leader
     AND state IN ('received', 'awaiting_project')
     AND jsonb_array_length(pictures) < p_max
     AND NOT pictures @> jsonb_build_array(jsonb_build_object('file_id', p_ref->>'file_id'));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count > 0 THEN
    RETURN 'appended';
  END IF;
  SELECT state INTO v_state FROM chat_app_inbound WHERE id = p_leader;
  IF v_state IN ('received', 'awaiting_project') THEN
    IF EXISTS (SELECT 1 FROM chat_app_inbound
                WHERE id = p_leader AND pictures @> jsonb_build_array(jsonb_build_object('file_id', p_ref->>'file_id'))) THEN
      RETURN 'appended';
    END IF;
    RETURN 'full';
  END IF;
  RETURN 'closed';
END;
$$;
REVOKE ALL ON FUNCTION public.append_inbound_album_picture(uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_inbound_album_picture(uuid, jsonb, integer) TO service_role;

-- ---------------------------------------------------------------- bucket
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'team-chat-pictures', 'team-chat-pictures', false, 52428800,
  ARRAY['image/png', 'image/jpeg', 'image/gif', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

-- Folder one is the project id. A folder that is not a project id gives null, which is no team.
CREATE OR REPLACE FUNCTION public.team_chat_picture_idea(p_name text)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN (storage.foldername(p_name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN (storage.foldername(p_name))[1]::uuid
  END;
$$;

CREATE POLICY "Team members can read team chat pictures"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'team-chat-pictures'
    AND public.is_idea_team_member(public.team_chat_picture_idea(name), auth.uid())
  );

CREATE POLICY "Team members can add their own team chat pictures"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'team-chat-pictures'
    AND (storage.foldername(name))[2] = auth.uid()::text
    AND public.is_idea_team_member(public.team_chat_picture_idea(name), auth.uid())
  );

CREATE POLICY "Team members can remove their own team chat pictures"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'team-chat-pictures'
    AND (storage.foldername(name))[2] = auth.uid()::text
    AND public.is_idea_team_member(public.team_chat_picture_idea(name), auth.uid())
  );

-- A message with pictures may have its words cleared when edited (a message with none still needs 1 to 4000 characters).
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
  IF p_body IS NULL
     OR char_length(btrim(p_body)) > 4000
     OR (char_length(btrim(p_body)) < 1 AND jsonb_array_length(v_msg.pictures) < 1) THEN
    RAISE EXCEPTION 'Message must be 1 to 4000 characters';
  END IF;
  UPDATE team_chat_messages
     SET body = btrim(p_body), edited_at = now()
   WHERE id = p_id;
END;
$$;
