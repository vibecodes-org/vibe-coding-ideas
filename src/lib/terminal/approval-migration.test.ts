import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Card 688: the table's access rules, pinned in the migration text (the real
// database run is done by hand at the production approval gate).
const sql = readFileSync(
  join(process.cwd(), "supabase/migrations/00221_terminal_session_approvals.sql"),
  "utf8",
);

describe("migration 00221 access rules", () => {
  it("keys rows on step AND person, so nobody can take another person's row", () => {
    expect(sql).toMatch(/primary key \(step_id, user_id\)/);
    expect(sql).not.toMatch(/step_id uuid primary key/);
  });

  it("only lets a person insert a row for themselves and for a step they can see, on that board and card", () => {
    const insert = sql.slice(sql.indexOf("for insert"), sql.indexOf("create policy \"Users can update"));
    expect(insert).toContain("auth.uid()) = user_id");
    expect(insert).toContain("from public.task_workflow_steps s");
    expect(insert).toContain("s.id = terminal_session_approvals.step_id");
    expect(insert).toContain("s.idea_id = terminal_session_approvals.idea_id");
    expect(insert).toContain("s.task_id = terminal_session_approvals.task_id");
  });

  it("an update must still point at a step the person can see, on that step's board and card", () => {
    const update = sql.slice(sql.indexOf("for update"), sql.indexOf("alter table public.terminal_session_approvals replica"));
    expect(update).toContain("using ((select auth.uid()) = user_id)");
    const check = update.slice(update.indexOf("with check"));
    expect(check).toContain("auth.uid()) = user_id");
    expect(check).toContain("s.id = terminal_session_approvals.step_id");
    expect(check).toContain("s.idea_id = terminal_session_approvals.idea_id");
    expect(check).toContain("s.task_id = terminal_session_approvals.task_id");
  });

  it("reads stay owner-only and nobody can delete (no delete policy)", () => {
    const select = sql.slice(sql.indexOf("for select"), sql.indexOf("create policy \"Users can insert"));
    expect(select).toContain("(select auth.uid()) = user_id");
    expect(sql).not.toMatch(/for delete/);
    expect(sql).not.toMatch(/for all/);
  });
});

// Card 1145: the auto_continue fact, pinned in the migration text. The real
// database run (including auth.uid() inside the trigger) is still owed at the
// production approval gate.
const carry = readFileSync(
  join(process.cwd(), "supabase/migrations/00225_terminal_approval_auto_continue.sql"),
  "utf8",
);

describe("migration 00225 auto_continue", () => {
  it("adds the column, off by default", () => {
    expect(carry).toMatch(/add column auto_continue boolean not null default false/);
  });

  it("keeps the function security definer with an empty search_path", () => {
    expect(carry).toMatch(/security definer/);
    expect(carry).toMatch(/set search_path = ''/);
  });

  it("is true only for the row owner answering themselves", () => {
    expect(carry).toContain("(select auth.uid()) = t.user_id");
  });

  it("is never null: nobody signed in (service role, SQL fixes) gives false, not a failed update", () => {
    expect(carry).toMatch(/auto_continue = coalesce\(/);
    expect(carry).toMatch(/\),\s*false\s*\),\s*updated_at/);
  });

  // Superseded by migration 00233 (card 1164): the "other steps remain" rule below no longer applies.
  it("[superseded by 00233] is true for a send-back, and for an approval only while other steps remain", () => {
    expect(carry).toContain("new.status = 'failed'");
    expect(carry).toContain("new.status = 'completed'");
    expect(carry).toContain("o.run_id = new.run_id");
    expect(carry).toContain("o.id <> new.id");
    expect(carry).toContain("not in ('completed', 'skipped')");
  });

  it("still only touches waiting rows", () => {
    expect(carry).toContain("t.status = 'waiting'");
  });
});

// Card 1164: approving the LAST step carries the session on too.
const last = readFileSync(
  join(process.cwd(), "supabase/migrations/00233_terminal_approval_auto_continue_last_step.sql"),
  "utf8",
);
// Strip comment lines so the "gone" checks read only the SQL.
const lastSql = last.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("migration 00233 last-step auto_continue", () => {
  it("keeps the function security definer with an empty search_path", () => {
    expect(lastSql).toMatch(/security definer/);
    expect(lastSql).toMatch(/set search_path = ''/);
  });

  it("is still true only for the row owner answering themselves", () => {
    expect(lastSql).toContain("(select auth.uid()) = t.user_id");
  });

  it("is never null", () => {
    expect(lastSql).toMatch(/auto_continue = coalesce\(/);
    expect(lastSql).toMatch(/\),\s*false\s*\),\s*updated_at/);
  });

  it("is true for an approval or a send-back, with no 'other steps remain' clause", () => {
    expect(lastSql).toContain("new.status in ('completed', 'failed')");
    expect(lastSql).not.toMatch(/exists/i);
    expect(lastSql).not.toContain("o.run_id = new.run_id");
  });

  it("still only touches waiting rows", () => {
    expect(lastSql).toContain("t.status = 'waiting'");
  });
});
