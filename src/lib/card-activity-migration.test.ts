import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Board card 1202. The behaviour was proved by running the migration on a local
// Postgres (docs/notes/2c4d2a6a.md); this pins the parts that must not drift.
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const sql = read("supabase/migrations/00239_card_last_activity.sql");

describe("migration 00239: a card's last sign of life", () => {
  it("records comments on the card, comments on its steps, and saved write-ups", () => {
    expect(sql).toContain("after insert on public.board_task_comments");
    expect(sql).toContain("after insert on public.workflow_step_comments");
    expect(sql).toContain("after update of output on public.task_workflow_steps");
  });

  it("lets only the server record a busy session, and only on that person's boards", () => {
    expect(sql).toContain("revoke all on function public.touch_cards_for_busy_session(text) from public, anon, authenticated");
    expect(sql).toContain("public.is_idea_team_member(t.idea_id, v_me.user_id)");
  });

  it("does not move updated_at for a sign of life alone", () => {
    expect(sql).toContain("to_jsonb(new) - 'last_activity_at' = to_jsonb(old) - 'last_activity_at'");
  });
});

it("the dashboard loads the last sign of life and hands it to the agent list", () => {
  const page = read("src/app/(main)/dashboard/page.tsx");
  expect(page).toMatch(/task:board_tasks![^(]+\([^)]*\blast_activity_at\b/);
  expect(page).toContain("lastActivityAt: row.task.last_activity_at");
});
