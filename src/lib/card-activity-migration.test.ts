import { readdirSync, readFileSync } from "node:fs";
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

  // Postgres runs triggers in name order. The count trigger locks the step, then the card, like
  // every step update. Anything that locks the card first can deadlock with a step update, and
  // Postgres then throws one of the two writes away (58 of 60 pairs in the code review).
  it("runs the step comment count before every other after-insert trigger on step comments", () => {
    const names = readdirSync(join(process.cwd(), "supabase/migrations"))
      .filter((file) => file.endsWith(".sql"))
      .flatMap((file) => [
        ...read(`supabase/migrations/${file}`).matchAll(
          /^\s*create\s+(?:or\s+replace\s+)?trigger\s+(\w+)\s+after\s+insert\b[^;]*?\bon\s+(?:public\.)?workflow_step_comments\b/gim
        ),
      ])
      .map((match) => match[1]);
    expect(names).toContain("zz_card_activity_on_step_comment");
    expect([...names].sort()[0]).toBe("step_comment_count_trigger");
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
  expect(read("src/app/(main)/dashboard/page.tsx")).toContain("fetchAgentSteps(supabase, botUserIds)");
  const steps = read("src/lib/agent-steps.ts");
  expect(steps).toMatch(/task:board_tasks![^(]+\([^)]*\blast_activity_at\b/);
  expect(steps).toContain("lastActivityAt: row.task.last_activity_at");
});
