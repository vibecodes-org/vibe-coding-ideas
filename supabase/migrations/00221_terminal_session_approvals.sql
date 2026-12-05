-- "Waiting for your approval" bar under a terminal tab (card 688).
-- When a session's step reaches a human approval gate, the board tool writes
-- one row here for that step and tab; the terminal panel (listening live)
-- shows a bar. A trigger keeps the row in step with the step itself, so an
-- approval or rejection made on the website changes the bar too.
--
-- status: 'waiting' (step awaits approval), 'approved' / 'sent_back' (answered
--         on the website while the bar was waiting), 'done' (answered in the
--         terminal, or the user acted on the bar), 'dismissed' (hidden by the
--         user), 'gone' (the step left the gate some other way).
-- Rows are never deleted by the app (delete events can't pass a filtered live
-- feed). Owner-only RLS, as terminal_session_offers.

create table public.terminal_session_approvals (
  step_id uuid not null references public.task_workflow_steps(id) on delete cascade,
  sid text not null,
  user_id uuid not null references public.users(id) on delete cascade,
  idea_id uuid not null references public.ideas(id) on delete cascade,
  task_id uuid not null references public.board_tasks(id) on delete cascade,
  task_number integer,
  card_title text not null,
  step_title text not null,
  status text not null default 'waiting'
    check (status in ('waiting', 'approved', 'sent_back', 'done', 'dismissed', 'gone')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One row per step AND person, so nobody can take another person's row for a step.
  primary key (step_id, user_id)
);

create index terminal_session_approvals_user_updated_idx
  on public.terminal_session_approvals (user_id, updated_at desc);

alter table public.terminal_session_approvals enable row level security;

create policy "Users can read own terminal session approvals"
  on public.terminal_session_approvals for select
  using ((select auth.uid()) = user_id);

create policy "Users can insert own terminal session approvals"
  on public.terminal_session_approvals for insert
  with check (
    (select auth.uid()) = user_id
    -- Only for a step this person can see (the step table's own read rules
    -- apply inside this check), and the board and card must match that step.
    and exists (
      select 1 from public.task_workflow_steps s
       where s.id = terminal_session_approvals.step_id
         and s.idea_id = terminal_session_approvals.idea_id
         and s.task_id = terminal_session_approvals.task_id
    )
  );

create policy "Users can update own terminal session approvals"
  on public.terminal_session_approvals for update
  using ((select auth.uid()) = user_id)
  -- Same rule as insert: a changed row must still point at a step this person
  -- can see, on that step's own board and card. (The board tool's upsert
  -- rewrites the card and step fields, so a column-level grant would break it;
  -- this check closes the same hole.) There is no delete policy: deletes are refused.
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.task_workflow_steps s
       where s.id = terminal_session_approvals.step_id
         and s.idea_id = terminal_session_approvals.idea_id
         and s.task_id = terminal_session_approvals.task_id
    )
  );

alter table public.terminal_session_approvals replica identity full;

alter publication supabase_realtime add table public.terminal_session_approvals;

-- Keep a waiting bar in step with its step. Security definer: a collaborator's
-- approval has to update the owner's row. Touches only the matching step's row,
-- and only while it is still 'waiting'.
create or replace function public.sync_terminal_session_approval()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.terminal_session_approvals
     set status = case new.status
                    when 'completed' then 'approved'
                    when 'failed' then 'sent_back'
                    else 'gone'
                  end,
         updated_at = now()
   where step_id = new.id
     and status = 'waiting';
  return new;
end;
$$;

create trigger terminal_session_approval_sync_trigger
  after update of status on public.task_workflow_steps
  for each row
  when (old.status = 'awaiting_approval' and new.status is distinct from 'awaiting_approval')
  execute function public.sync_terminal_session_approval();
