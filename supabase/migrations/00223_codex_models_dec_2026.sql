-- Card #1146: move Codex to the new models before GPT-5.6 Terra and Sol retire
-- (23 Dec 2026). Efforts and the Claude half of the row are untouched.
BEGIN;

UPDATE public.platform_settings
SET value = jsonb_set(jsonb_set(jsonb_set(jsonb_set(value,
      '{defaults,frontier,codex,model}', '"gpt-6.2-astra"'),
      '{defaults,standard,codex,model}', '"gpt-6.1-terra"'),
      '{defaults,cheap,codex,model}',    '"gpt-6-luna"'),
      '{fallback,codex}', '{"gpt-6.2-astra":"gpt-6.2-sol","gpt-6.2-sol":"gpt-6.2-astra","gpt-6.1-terra":"gpt-6.2-sol","gpt-6-luna":"gpt-6.2-sol"}'::jsonb),
    updated_at = now()
WHERE key = 'model_tier_defaults'
  AND value #> '{defaults,frontier,codex}' IS NOT NULL
  AND value #> '{defaults,standard,codex}' IS NOT NULL
  AND value #> '{defaults,cheap,codex}' IS NOT NULL;

UPDATE public.platform_settings
SET value = jsonb_set(value, '{model}', '"gpt-6.1-terra"'), updated_at = now()
WHERE key = 'terminal_codex_model_default';

UPDATE public.users
SET terminal_codex_model = CASE terminal_codex_model
      WHEN 'gpt-5.6-terra' THEN 'gpt-6.1-terra'
      WHEN 'gpt-5.6-sol'   THEN 'gpt-6.2-sol' END
WHERE terminal_codex_model IN ('gpt-5.6-terra', 'gpt-5.6-sol');

COMMIT;
