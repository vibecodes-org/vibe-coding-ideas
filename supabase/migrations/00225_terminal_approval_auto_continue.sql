-- Approving a step carries the waiting session on by itself (card 1145).
-- The bar under a terminal tab already follows the step (migration 00221). This
-- adds one fact to the bar's row: auto_continue, true only when the OWNER of the
-- row answered the step themselves on the website and there is still something
-- for the session to carry on with:
--   - they sent the step back (the session should read their note and redo it), or
--   - they approved it and the run still has other steps not finished or skipped.
-- It stays false for an approval made by someone else on the board, by the board
-- tool (no signed-in user inside the trigger), and for the last step of a run
-- (the "next card" bar takes over there). The page only carries a session on by
-- itself when this is true (it is never null: with nobody signed in the
-- comparison is null, and coalesce turns that into false); otherwise it shows today's Carry on bar.
--
-- The function below is the live one (read with pg_get_functiondef) plus the
-- auto_continue column; nothing else about it changes.

alter table public.terminal_session_approvals
  add column auto_continue boolean not null default false;

create or replace function public.sync_terminal_session_approval()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.terminal_session_approvals as t
     set status = case new.status
                    when 'completed' then 'approved'
                    when 'failed' then 'sent_back'
                    else 'gone'
                  end,
         auto_continue = coalesce(
           (select auth.uid()) = t.user_id
           and (
             new.status = 'failed'
             or (
               new.status = 'completed'
               and exists (
                 select 1 from public.task_workflow_steps o
                  where o.run_id = new.run_id
                    and o.id <> new.id
                    and o.status not in ('completed', 'skipped')
               )
             )
           ),
           false
         ),
         updated_at = now()
   where t.step_id = new.id
     and t.status = 'waiting';
  return new;
end;
$$;
