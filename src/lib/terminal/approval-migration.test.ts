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

  it("reads and updates stay owner-only", () => {
    expect(sql.match(/\(select auth\.uid\(\)\) = user_id/g)!.length).toBeGreaterThanOrEqual(4);
  });
});
