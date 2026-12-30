-- Per-user Antigravity starting model and effort for in-app terminal sessions
-- (card 1187). Sessions start with `agy --model <model> --effort <effort>`.
--
-- Resolution order at launch: these columns -> the site default an admin sets
-- (platform_settings key terminal_antigravity_model_default) -> the Standard
-- level's Antigravity model and effort.
--
-- Both NULL                    -> use the site default, else the Standard level's.
-- model = '__machine_default__' -> send nothing, whatever the site default is.
-- model + effort               -> start on that pair, on fresh Antigravity
--                                 launches (a resumed conversation keeps its
--                                 own). Never Claude or Codex.
-- model, effort NULL           -> a model that sets its own effort.
--
-- No CHECK constraint, matching users.terminal_codex_model: validation lives in
-- the app and the bridge, so a new model never needs a migration.
--
-- public.users uses column-level SELECT grants (00165). Without the GRANT
-- below, every authenticated read naming these columns fails, which would drop
-- the whole terminal-settings read in the session mint route.
ALTER TABLE public.users
  ADD COLUMN terminal_antigravity_model text,
  ADD COLUMN terminal_antigravity_effort text;

COMMENT ON COLUMN public.users.terminal_antigravity_model IS
  'Per-user Antigravity starting model for in-app terminal sessions. NULL = use the site default (platform_settings.terminal_antigravity_model_default), else the Standard level''s Antigravity model; ''__machine_default__'' = always send nothing. Never Claude or Codex.';

COMMENT ON COLUMN public.users.terminal_antigravity_effort IS
  'Reasoning effort that goes with terminal_antigravity_model (low|medium|high|xhigh). NULL when the model sets its own effort or no model is saved.';

GRANT SELECT (terminal_antigravity_model, terminal_antigravity_effort) ON public.users TO authenticated;
