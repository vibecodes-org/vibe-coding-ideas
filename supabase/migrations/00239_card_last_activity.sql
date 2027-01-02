-- When a card last showed a sign of life (board card 1202).
--
-- WHY: a card was called "stale" two hours after its step STARTED, however busy it
-- was. Long steps run for a day with a helper working the whole time. The board now
-- says "stale" only after two hours with no sign of life, so it needs to know when
-- the last one was.
--
-- board_tasks.last_activity_at is that time, and nothing else: it never says which
-- terminal session it came from (session ids stay in the owner-only tables).
-- It moves forward when:
--   1. someone comments on the card or on one of its steps,
--   2. a write-up is saved on one of its steps,
--   3. the terminal session working on the card checks in as busy (the website calls
--      touch_cards_for_busy_session). An open tab sitting idle checks in as ready,
--      which never counts.
--
-- Additive: one nullable column, so the live site keeps working before and after.
-- It must be applied BEFORE the website that reads it goes live.

alter table public.board_tasks add column last_activity_at timestamptz null;

comment on column public.board_tasks.last_activity_at is
  'Last sign of life on this card: a comment, a saved step write-up, or a busy check-in from the terminal session working on it. Written by the database only. Compare with the start time; the later one counts.';

-- A busy check-in alone is not an edit. Without this, a card would jump to the top of
-- "recently updated" lists every few minutes. Any other change, and an update that
-- changes nothing, still moves updated_at exactly as before.
drop trigger set_board_tasks_updated_at on public.board_tasks;
create trigger set_board_tasks_updated_at
  before update on public.board_tasks
  for each row
  when (not (
    new.last_activity_at is distinct from old.last_activity_at
    and to_jsonb(new) - 'last_activity_at' = to_jsonb(old) - 'last_activity_at'
  ))
  execute function public.update_updated_at();

-- 1 and 2: comments and write-ups.
create function public.record_card_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task_id uuid;
begin
  if tg_table_name = 'workflow_step_comments' then
    select s.task_id into v_task_id from public.task_workflow_steps s where s.id = new.step_id;
  else
    v_task_id := new.task_id;
  end if;

  update public.board_tasks t
  set last_activity_at = now()
  where t.id = v_task_id
    and (t.last_activity_at is null or t.last_activity_at < now());
  return null;
end;
$$;

revoke all on function public.record_card_activity() from public, anon, authenticated;

create trigger card_activity_on_task_comment
  after insert on public.board_task_comments
  for each row execute function public.record_card_activity();

-- "zz_" because Postgres runs triggers in name order, and this one must come after
-- step_comment_count_trigger. That one locks the step and then the card, the same order as
-- every step update. Locking the card first would deadlock with a step update made at the
-- same moment, and Postgres would throw one of the two away (a lost comment or write-up).
create trigger zz_card_activity_on_step_comment
  after insert on public.workflow_step_comments
  for each row execute function public.record_card_activity();

create trigger card_activity_on_step_output
  after update of output on public.task_workflow_steps
  for each row
  when (new.output is not null and new.output is distinct from old.output)
  execute function public.record_card_activity();

-- 3: a busy check-in. Finds the cards the session is working on:
--   * cards it claimed a step on (terminal_session_cards);
--   * if it has claimed none yet, cards claimed by an earlier session of the same
--     conversation, because resuming a chat makes a new session. Once the resumed chat claims
--     a card itself, the ones it left behind stop counting, so they can go stale;
--   * otherwise the card it was opened from, when no session is recorded for that card.
-- Only cards with work in progress, on a board that person belongs to. At most one write
-- per card every 10 minutes, because each write makes open boards reload.
create function public.touch_cards_for_busy_session(p_sid text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me public.terminal_sessions%rowtype;
  v_touched integer;
begin
  select * into v_me
  from public.terminal_sessions s
  where s.sid = p_sid and s.status = 'active';
  if not found then
    return 0;
  end if;

  update public.board_tasks t
  set last_activity_at = now()
  where t.id in (
      select c.task_id
      from public.terminal_session_cards c
      where c.user_id = v_me.user_id
        and (
          c.sid = v_me.sid
          or (
            not exists (
              select 1
              from public.terminal_session_cards own
              where own.user_id = v_me.user_id and own.sid = v_me.sid
            )
            and c.sid in (
              select p.sid
              from public.terminal_sessions p
              where p.user_id = v_me.user_id
                and p.idea_id = v_me.idea_id
                and p.agent = v_me.agent
                and btrim(v_me.chat_conversation_id) <> ''
                and p.chat_conversation_id = v_me.chat_conversation_id
            )
          )
        )
      union
      select v_me.task_id
      where v_me.task_id is not null
        and not exists (
          select 1
          from public.terminal_session_cards c
          where c.task_id = v_me.task_id and c.user_id = v_me.user_id
        )
    )
    and not t.archived
    and (
      t.workflow_step_in_progress > 0
      or (t.workflow_step_total = 0 and t.working_started_at is not null)
    )
    and (t.last_activity_at is null or t.last_activity_at < now() - interval '10 minutes')
    and public.is_idea_team_member(t.idea_id, v_me.user_id);

  get diagnostics v_touched = row_count;
  return v_touched;
end;
$$;

-- Only the server calls this, after checking the session's own token.
revoke all on function public.touch_cards_for_busy_session(text) from public, anon, authenticated;
grant execute on function public.touch_cards_for_busy_session(text) to service_role;

-- Cards being worked on right now: start from what is already recorded, so none of them
-- is called stale (or kept alive) wrongly until its next comment or check-in.
update public.board_tasks t
set last_activity_at = a.at
from (
  select b.id,
    greatest(
      (select max(c.created_at) from public.board_task_comments c where c.task_id = b.id),
      (select max(sc.created_at)
         from public.workflow_step_comments sc
         join public.task_workflow_steps s on s.id = sc.step_id
        where s.task_id = b.id),
      (select max(s.updated_at)
         from public.task_workflow_steps s
        where s.task_id = b.id and s.status = 'in_progress' and s.output is not null)
    ) as at
  from public.board_tasks b
  where not b.archived
    and (b.workflow_step_in_progress > 0 or b.working_started_at is not null)
) a
where t.id = a.id and a.at is not null;
