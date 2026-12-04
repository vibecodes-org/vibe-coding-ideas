-- Card 8f197bc6 (#712): pin search_path on every function in the public schema
-- that still used the caller's search_path. Supabase's linter flags these
-- (function_search_path_mutable): an unpinned function resolves bare table names
-- through whatever path the caller has, so the same call can read a different
-- table, or fail, depending on who calls it. Template: 00138.
--
-- Bodies checked on production, 4 Dec 2026: every table they use is in public;
-- the other schemas they touch (auth.uid(), vault.decrypted_secrets,
-- net.http_post) are already written with the schema name, and the built-ins
-- they call live in pg_catalog, which is always searched. So `public` is enough.
--
-- Note: CREATE OR REPLACE FUNCTION drops this setting unless the new definition
-- repeats SET search_path. src/lib/function-search-path-guard.test.ts checks that.

-- SECURITY DEFINER (run with the owner's rights): 20
ALTER FUNCTION public.get_public_stats() SET search_path = public;
ALTER FUNCTION public.handle_new_user() SET search_path = public;
ALTER FUNCTION public.handle_user_updated() SET search_path = public;
ALTER FUNCTION public.is_idea_team_member(uuid, uuid) SET search_path = public;
ALTER FUNCTION public.notify_on_collaborator() SET search_path = public;
ALTER FUNCTION public.notify_on_comment() SET search_path = public;
ALTER FUNCTION public.notify_on_discussion_reply() SET search_path = public;
ALTER FUNCTION public.notify_on_new_discussion() SET search_path = public;
ALTER FUNCTION public.notify_on_vote() SET search_path = public;
ALTER FUNCTION public.send_notification_email() SET search_path = public;
ALTER FUNCTION public.update_attachment_count() SET search_path = public;
ALTER FUNCTION public.update_comment_count() SET search_path = public;
ALTER FUNCTION public.update_discussion_attachment_count() SET search_path = public;
ALTER FUNCTION public.update_discussion_reply_count() SET search_path = public;
ALTER FUNCTION public.update_discussion_upvotes() SET search_path = public;
ALTER FUNCTION public.update_idea_attachment_count() SET search_path = public;
ALTER FUNCTION public.update_idea_collaborator_count() SET search_path = public;
ALTER FUNCTION public.update_idea_comment_count() SET search_path = public;
ALTER FUNCTION public.update_idea_discussion_count() SET search_path = public;
ALTER FUNCTION public.update_idea_upvotes() SET search_path = public;

-- SECURITY INVOKER (run with the caller's rights): 9
ALTER FUNCTION public.initialize_board_columns(uuid, jsonb) SET search_path = public;
ALTER FUNCTION public.is_idea_public(uuid) SET search_path = public;
ALTER FUNCTION public.set_default_notification_preferences() SET search_path = public;
ALTER FUNCTION public.update_bot_profiles_updated_at() SET search_path = public;
ALTER FUNCTION public.update_featured_teams_updated_at() SET search_path = public;
ALTER FUNCTION public.update_step_comment_updated_at() SET search_path = public;
ALTER FUNCTION public.update_updated_at() SET search_path = public;
ALTER FUNCTION public.update_workflow_step_updated_at() SET search_path = public;
ALTER FUNCTION public.update_workflow_template_updated_at() SET search_path = public;
