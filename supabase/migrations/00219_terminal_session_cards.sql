-- Which in-app terminal tab last ran a step on each card (card 5f769707).
-- When a card's whole workflow finishes from somewhere that can't name the tab
-- (the owner approving the last step on the website, or a board-tool call from
-- outside the app), the board looks the tab up here and shows the "Card
-- finished" bar in it.
--
-- One row per card per person: a later claim or completion from another tab
-- replaces the first. Written only by a board-tool call that carries a verified
-- session proof (claim_next_step, complete_step).
--
-- Kept apart from task_workflow_steps on purpose: every board member can read
-- steps, and step rows go whole to the browser, so a session id stored there
-- would leak. This table is owner-only and is NOT in the realtime publication.
-- Also gives the exact "still working on N other cards" count on the bar.

create table public.terminal_session_cards (
  task_id uuid not null references public.board_tasks(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  sid text not null,
  idea_id uuid not null references public.ideas(id) on delete cascade,
  updated_at timestamptz not null default now(),
  primary key (task_id, user_id)
);

create index terminal_session_cards_user_sid_idx
  on public.terminal_session_cards (user_id, sid);

alter table public.terminal_session_cards enable row level security;

create policy "Users can read own terminal session cards"
  on public.terminal_session_cards for select
  using ((select auth.uid()) = user_id);

create policy "Users can insert own terminal session cards"
  on public.terminal_session_cards for insert
  with check ((select auth.uid()) = user_id);

create policy "Users can update own terminal session cards"
  on public.terminal_session_cards for update
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete own terminal session cards"
  on public.terminal_session_cards for delete
  using ((select auth.uid()) = user_id);
