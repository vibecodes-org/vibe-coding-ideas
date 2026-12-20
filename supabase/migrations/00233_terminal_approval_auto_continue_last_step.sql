-- Approving a run's LAST step carries the waiting session on too (card 1164).
-- Migration 00225 set auto_continue only when another step in the run was still
-- unfinished. For workflows whose last step is "approve so I can release", the
-- session is waiting on exactly that approval, so it was never told. Now the
-- owner's own approval of a waiting step always sets auto_continue; the other
-- conditions are unchanged (owner only, approved on the website, a signed-in user).
--
-- The function below is the live one (read with pg_get_functiondef on 20 Dec 2026)
-- with the "still has other steps" condition removed. Tables and columns used
-- (terminal_session_approvals: step_id, status, user_id, auto_continue, updated_at)
-- were checked against the live information_schema. Forward-only; not yet applied.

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
           and new.status in ('completed', 'failed'),
           false
         ),
         updated_at = now()
   where t.step_id = new.id
     and t.status = 'waiting';
  return new;
end;
$$;
