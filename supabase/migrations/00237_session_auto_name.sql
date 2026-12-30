-- Terminal sessions that name themselves (card #1194).
--
-- Additive only: one nullable column and one check. The live site keeps working before and
-- after this runs. It must be applied BEFORE the website that reads it goes live.
--
-- auto_name: the short name a session gives its own tab once it knows what the work is
-- ("List sharing"). Kept apart from display_name, the name a person types, so a typed name
-- always wins and clearing it brings the automatic one back. Written only by the server, for
-- the session whose token asked. The table's existing owner-only row rules cover it.

alter table public.terminal_sessions
  add column auto_name text null
  constraint terminal_sessions_auto_name_length check (char_length(auto_name) <= 80);

comment on column public.terminal_sessions.auto_name is
  'The name the session gave itself. Shown only when display_name is empty. A label, nothing else.';
