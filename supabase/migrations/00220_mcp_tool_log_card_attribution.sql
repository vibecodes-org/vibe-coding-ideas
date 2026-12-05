-- Card attribution for MCP tool calls (card 25fcad40, stage 1).
--
-- mcp_tool_log.session_id turned out to identify one connected MCP app on one
-- machine (stable for days or weeks), not one conversation, so "has this
-- session looked at the board recently" mixes many helpers together. This
-- records which CARD each call is about and screens per card instead.
--
-- Additive only. Apply to production BEFORE the code that writes the new
-- columns ships (otherwise every log insert would fail). No foreign keys: a
-- wrong id from an agent must never lose the log row, and cards get deleted.

alter table public.mcp_tool_log
  add column task_id uuid null,
  add column task_number integer null,
  add column step_id uuid null;

comment on column public.mcp_tool_log.session_id is
  'One connected MCP app (OAuth client) on one machine, stable for days or weeks; NOT one conversation. Many conversations and helpers share it. Use task_id for per-card analysis.';
comment on column public.mcp_tool_log.task_id is
  'The card this call is about. Sent by the caller as a uuid, or resolved by trigger from task_number (with idea_id) or step_id. No foreign key: may point at a deleted card or a wrong id.';
comment on column public.mcp_tool_log.task_number is
  'Per-board card number the caller used (e.g. "#42"), as sent. Resolved into task_id by trigger.';
comment on column public.mcp_tool_log.step_id is
  'Workflow step the call named, if any. Resolved into task_id by trigger.';

-- Fill task_id / idea_id from what the caller sent. Never blocks an insert.
create or replace function public.mcp_tool_log_resolve_card()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    if new.task_id is null and new.task_number is not null and new.idea_id is not null then
      select t.id into new.task_id
        from public.board_tasks t
       where t.idea_id = new.idea_id and t.task_number = new.task_number;
    end if;
    if new.task_id is null and new.step_id is not null then
      select s.task_id into new.task_id
        from public.task_workflow_steps s
       where s.id = new.step_id;
    end if;
    if new.idea_id is null and new.task_id is not null then
      select t.idea_id into new.idea_id
        from public.board_tasks t
       where t.id = new.task_id;
    end if;
  exception when others then
    null; -- a lookup problem must never lose the log row
  end;
  return new;
end;
$$;

drop trigger if exists mcp_tool_log_resolve_card on public.mcp_tool_log;
create trigger mcp_tool_log_resolve_card
  before insert on public.mcp_tool_log
  for each row execute function public.mcp_tool_log_resolve_card();

create index if not exists idx_mcp_tool_log_session_task_created
  on public.mcp_tool_log (session_id, task_id, created_at)
  where task_id is not null;

create index if not exists idx_mcp_tool_log_session_board_reads
  on public.mcp_tool_log (session_id, idea_id, created_at)
  where tool_name = 'get_board';

-- Card changes with no recent look at that card (or its board) from the same
-- connection. Built from mcp_tool_log only (no join to board_tasks) so the
-- reader's board permissions cannot hide rows.
create or replace view public.mcp_card_read_staleness
with (security_invoker = true) as
select
  a.id,
  a.created_at,
  a.session_id,
  a.tool_name,
  a.task_id,
  a.idea_id,
  a.step_id,
  a.is_error,
  l.last_look_at,
  a.created_at - l.last_look_at as look_gap,
  (l.last_look_at is null or a.created_at - l.last_look_at > interval '10 minutes') as no_recent_look
from public.mcp_tool_log a
left join lateral (
  select max(r.created_at) as last_look_at
    from public.mcp_tool_log r
   where r.session_id = a.session_id
     and r.created_at < a.created_at
     and r.created_at >= a.created_at - interval '24 hours'
     and (
       (r.tool_name in ('get_task', 'claim_next_step') and r.task_id = a.task_id)
       or (r.tool_name = 'get_board' and r.idea_id = a.idea_id)
     )
) l on true
where a.tool_name in (
    'move_task', 'update_task', 'delete_task',
    'approve_step', 'skip_step', 'update_step',
    'reset_workflow', 'remove_workflow',
    'apply_workflow_template', 'manage_labels'
  )
  and a.task_id is not null
  and a.session_id is not null;

comment on view public.mcp_card_read_staleness is
  'Server-derived screen for card changes made without a fresh look at that card or its board from the same connection. Screens for human attention; not an enforcement gate. The 10-minute limit is provisional (stage 2 of card 25fcad40 tunes it). Excludes token-guarded step tools.';
