-- Google Antigravity as a third in-app coding agent (card 9aabd771, stage 1).
-- Forward-only. NOT applied to production by this change: it needs Nick's
-- approval and must run BEFORE the app is merged, or picking Antigravity
-- would be refused by the old two-value checks.
--
-- Three closed-set checks each gain 'antigravity'. Constraint names and
-- table/column names were read from the live database (pg_constraint) on
-- 4 Dec 2026:
--   users.terminal_agent                      users_terminal_agent_check
--   terminal_sessions.agent                   terminal_sessions_agent_check
--   workflow_step_unmeasured.kind             workflow_step_unmeasured_kind_check
-- Existing rows all hold values that stay legal, so the new checks cannot
-- reject any current row. The real-schema run of this file is still owed.

ALTER TABLE public.users
  DROP CONSTRAINT users_terminal_agent_check,
  ADD CONSTRAINT users_terminal_agent_check
    CHECK (terminal_agent IN ('claude', 'codex', 'antigravity'));

ALTER TABLE public.terminal_sessions
  DROP CONSTRAINT terminal_sessions_agent_check,
  ADD CONSTRAINT terminal_sessions_agent_check
    CHECK (agent IN ('claude', 'codex', 'antigravity'));

ALTER TABLE public.workflow_step_unmeasured
  DROP CONSTRAINT workflow_step_unmeasured_kind_check,
  ADD CONSTRAINT workflow_step_unmeasured_kind_check
    CHECK (kind IN ('unavailable', 'no_transcript', 'unreadable', 'codex', 'antigravity'));
