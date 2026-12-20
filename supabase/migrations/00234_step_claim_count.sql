-- Card 1160: a workflow step that loops between build and review (or is
-- re-claimed again and again inside one open step) had no limit. Each claim of
-- a step now adds one to claim_count; claim_next_step stops the step once it
-- reaches the limit (MAX_STEP_CLAIMS in mcp-server/src/tools/workflows.ts).
-- Only a person's Retry / full reset on the card sets it back to 0.
--
-- Tables and columns used: task_workflow_steps (new claim_count only).
-- REAL-SCHEMA CHECK STILL OWED before applying (information_schema read-only).
ALTER TABLE public.task_workflow_steps
  ADD COLUMN IF NOT EXISTS claim_count integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.task_workflow_steps.claim_count IS
  'Times this step has been claimed (every claim and re-claim). Stopped at the limit; a person''s Retry resets it.';
