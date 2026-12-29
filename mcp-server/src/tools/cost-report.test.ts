import { describe, it, expect } from "vitest";
import type { McpContext } from "../context";
import { compactResult, fitReport, getCostReport, getCostReportSchema, MAX_REPORT_CHARS } from "./cost-report";
import { buildWeeklyReport } from "../../../src/lib/step-cost/weekly";

const ME = "00000000-0000-4000-a000-00000000000a";
const END = "2026-10-31T06:00:00.000Z";
const WHEN = "2026-10-28T10:00:00.000Z";

type Row = Record<string, unknown>;

/** A supabase stand-in: each table returns its rows, pages honour range(), and every eq() is recorded. */
function fakeDb(tables: Record<string, Row[]>) {
  const eqs: { table: string; col: string; val: unknown }[] = [];
  const from = (table: string) => {
    let start = 0;
    let end = Infinity;
    const mine: { col: string; val: unknown }[] = [];
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "not", "or", "gte", "gt", "order", "in"]) chain[m] = () => chain;
    chain.eq = (col: string, val: unknown) => {
      eqs.push({ table, col, val });
      mine.push({ col, val });
      return chain;
    };
    chain.range = (a: number, b: number) => {
      start = a;
      end = b;
      return chain;
    };
    chain.then = (resolve: (v: unknown) => unknown) => {
      let rows = tables[table] ?? [];
      // Honour eq filters on the columns the rows carry, as the real database would.
      for (const e of mine) rows = rows.filter((r) => !(e.col in r) || r[e.col] === e.val);
      return Promise.resolve({ data: rows.slice(start, end + 1), error: null }).then(resolve);
    };
    return chain;
  };
  return { db: { from } as unknown as McpContext["supabase"], eqs };
}

const world = (): Record<string, Row[]> => ({
  ideas: [
    { id: "mine", author_id: ME, title: "My Board" },
    { id: "shared", author_id: "someone", title: "Shared Board" },
    { id: "other", author_id: "someone", title: "Not Mine" },
  ],
  collaborators: [{ idea_id: "shared", user_id: ME }],
  idea_project_paths: [
    { idea_id: "mine", owner_user_id: ME, absolute_path: "/Users/x/proj/.claude/worktrees/abc", updated_at: "2026-10-01" },
    { idea_id: "mine", owner_user_id: "someone", absolute_path: "/not/mine", updated_at: "2026-10-02" },
  ],
  workflow_templates: [
    { id: "t-mine", idea_id: "mine", name: "Bug Fix", updated_at: "1" },
    { id: "t-other", idea_id: "other", name: "Bug Fix", updated_at: "1" },
  ],
  task_workflow_steps: [
    { id: "s1", idea_id: "mine", run_id: "r1", title: "Fix", status: "completed", started_at: WHEN, completed_at: WHEN, human_check_required: false, model_tier: "standard", effort_override: null, description: "SECRET PROMPT" },
    { id: "s2", idea_id: "other", run_id: "r2", title: "Fix", status: "completed", started_at: WHEN, completed_at: WHEN, human_check_required: false, model_tier: "standard", effort_override: null, description: "x" },
  ],
  workflow_runs: [
    { id: "r1", template_id: "t-mine" },
    { id: "r2", template_id: "t-other" },
  ],
  workflow_step_comments: [{ step_id: "s1", idea_id: "mine", type: "changes_requested" }],
  workflow_step_usage: [
    { step_id: "s1", run_id: "r1", idea_id: "mine", model: "claude-opus-5-5", input_tokens: 0, output_tokens: 0, cache_read_tokens: 5_000_000, cache_write_5m_tokens: 0, cache_write_1h_tokens: 0, created_at: "2026-09-01T00:00:00Z" },
    { step_id: "s2", run_id: "r2", idea_id: "other", model: "claude-opus-5-5", input_tokens: 0, output_tokens: 0, cache_read_tokens: 50_000_000, cache_write_5m_tokens: 0, cache_write_1h_tokens: 0 },
  ],
});

describe("getCostReport", () => {
  it("covers only boards the caller authored or collaborates on, with no admin check", async () => {
    const { db, eqs } = fakeDb(world());
    const out = await getCostReport({ supabase: db, userId: "bot", ownerUserId: ME }, getCostReportSchema.parse({ week_ends_at: END, weeks: 2 }));
    expect(out.boards.map((b) => b.idea_id)).toEqual(["mine"]);
    expect(out.vibecodes_total_usd).toEqual([0, 1]);
    // Every board read is scoped by idea_id, and never for the board the caller isn't on.
    const scoped = eqs.filter((e) => e.col === "idea_id").map((e) => e.val);
    expect(scoped.length).toBeGreaterThan(0);
    expect(new Set(scoped)).toEqual(new Set(["mine", "shared"]));
  });

  it("gives the caller's own recorded folder with a worktree stripped, sent-back runs, and no card text", async () => {
    const { db } = fakeDb(world());
    const out = await getCostReport({ supabase: db, userId: ME }, getCostReportSchema.parse({ week_ends_at: END }));
    expect(out.boards[0].project_path).toBe("/Users/x/proj");
    expect(out.runs_this_week).toEqual([{ run_id: "r1", workflow: "Bug Fix", usd: 1, sent_back: true }]);
    expect(out.weeks).toHaveLength(8);
    expect(JSON.stringify(out)).not.toContain("SECRET PROMPT");
  });

  it("counts cost and send-backs recorded before the oldest window against a step that ran inside it", async () => {
    const { db } = fakeDb(world());
    const out = await getCostReport({ supabase: db, userId: ME }, getCostReportSchema.parse({ week_ends_at: END, weeks: 1 }));
    // The cost row is dated September, outside the one-week window, yet the step ran inside it.
    expect(out.vibecodes_total_usd).toEqual([1]);
    expect(out.cost_missing).toEqual([0]);
  });

  it("names a session by what the person typed, else the name it gave itself (e90cd22f)", async () => {
    const w = world();
    const conv = (id: string) => ({ conversation_id: id, user_id: ME, idea_id: "mine", first_call_at: WHEN, last_call_at: WHEN, step_ids: [] });
    w.session_main_usage = [conv("aaaaaaaa-1"), conv("bbbbbbbb-2"), conv("cccccccc-3")];
    w.session_main_usage_hours = w.session_main_usage.map((c) => ({
      conversation_id: c.conversation_id, user_id: ME, idea_id: "mine", hour: WHEN, model: "claude-opus-5-5",
      input_tokens: 0, output_tokens: 0, cache_read_tokens: 5_000_000, cache_write_5m_tokens: 0, cache_write_1h_tokens: 0,
    }));
    w.terminal_sessions = [
      { idea_id: "mine", claude_session_id: "aaaaaaaa-1", display_name: "Holiday menu", auto_name: "List sharing" },
      { idea_id: "mine", claude_session_id: "bbbbbbbb-2", display_name: null, auto_name: "List sharing" },
      { idea_id: "mine", claude_session_id: "cccccccc-3", display_name: " ", auto_name: null },
    ];
    const { db } = fakeDb(w);
    const out = await getCostReport({ supabase: db, userId: ME }, getCostReportSchema.parse({ week_ends_at: END, weeks: 1 }));
    expect(out.sessions_this_week.map((s) => s.name).sort()).toEqual(["Holiday menu", "List sharing", null].sort());
    expect(out.sessions_this_week).toHaveLength(3);
  });

  it("shows cost as missing, not $0, when no cost rows can be read", async () => {
    const w = world();
    w.workflow_step_usage = [];
    const { db } = fakeDb(w);
    const out = await getCostReport({ supabase: db, userId: ME }, getCostReportSchema.parse({ week_ends_at: END, weeks: 2 }));
    expect(out.cost_missing).toEqual([0, 1]);
    expect(out.steps[0].median_usd).toEqual([null, null]);
  });

  it("counts a caught step waiting to re-run, but not a reset step that only has cost", async () => {
    const BOT = "00000000-0000-4000-a000-0000000000b0";
    const w = world();
    const waiting = { status: "pending", started_at: null, completed_at: null, human_check_required: false, model_tier: "standard", effort_override: null, description: "x", idea_id: "mine", run_id: "r1" };
    w.task_workflow_steps.push(
      { ...waiting, id: "caught", title: "Review" },
      { ...waiting, id: "back", title: "Build" },
      { ...waiting, id: "reset", title: "Plan" }
    );
    w.workflow_step_comments = [
      { step_id: "caught", idea_id: "mine", type: "failure", author_id: BOT, created_at: WHEN },
      { step_id: "back", idea_id: "mine", type: "changes_requested", author_id: BOT, created_at: WHEN },
    ];
    w.bot_profiles = [{ id: BOT }];
    const use = (step_id: string, cache: number) => ({ step_id, run_id: "r1", idea_id: "mine", model: "claude-opus-5-5", input_tokens: 0, output_tokens: 0, cache_read_tokens: cache, cache_write_5m_tokens: 0, cache_write_1h_tokens: 0, created_at: WHEN });
    w.workflow_step_usage.push(use("caught", 10_000_000), use("reset", 50_000_000));
    const { db } = fakeDb(w);
    const out = await getCostReport({ supabase: db, userId: ME }, getCostReportSchema.parse({ week_ends_at: END, weeks: 1 }));
    // s1 $1 + the caught step $2; the reset step's $10 is left out.
    expect(out.vibecodes_total_usd).toEqual([3]);
  });

  it("rejects weeks outside 1-26", () => {
    expect(() => getCostReportSchema.parse({ weeks: 27 })).toThrow();
    expect(() => getCostReportSchema.parse({ weeks: 0 })).toThrow();
    expect(getCostReportSchema.parse({}).weeks).toBe(8);
  });
});

describe("fitReport", () => {
  function big(weeks: number, n: number) {
    const end = new Date(END);
    const series = (v: number) => Array.from({ length: weeks }, (_, i) => v + i);
    const base = buildWeeklyReport({ steps: [], runs: [], templates: [], comments: [], botIds: new Set(), usage: [], ideas: [], paths: [], weekEndsAt: end, weeks });
    return {
      ...base,
      boards: Array.from({ length: n }, (_, i) => ({ idea_id: `00000000-0000-4000-a000-${String(i).padStart(12, "0")}`, title: `Board number ${i}`, project_path: `/Users/someone/projects/board-${i}`, usd: series(123.45), main_window_usd: series(10.5), runs: series(3) })),
      workflows: Array.from({ length: n }, (_, i) => ({ name: `Workflow ${i}`, runs: series(3), usd: series(99.12), median_usd: series(12.34), sent_back: series(1), cost_missing: series(0) })),
      steps: Array.from({ length: n * 3 }, (_, i) => ({ workflow: `Workflow ${i}`, step: `Step ${i}`, version: "a1b2c3", runs: series(3), median_usd: series(2.5), usd: series(7.77), cost_missing: series(0) })),
      sessions_this_week: Array.from({ length: n }, (_, i) => ({ conversation: `abcdef${String(i).padStart(2, "0")}`, board: `Board number ${i}`, name: `Session ${i}`, first_call_at: "2026-10-30T01:00:00Z", last_call_at: "2026-10-31T01:00:00Z", main_window_usd: 20.5, steps_usd: 30.25, steps: 4 })),
      runs_this_week: Array.from({ length: n }, (_, i) => ({ run_id: `00000000-0000-4000-b000-${String(i).padStart(12, "0")}`, workflow: `Workflow ${i}`, usd: 12.5, sent_back: i % 2 === 0 })),
    };
  }

  it("keeps a large report under 12,000 characters of compact JSON, and says what was cut", () => {
    const out = fitReport(big(26, 60), "2026-10-31T06:00:00.000Z");
    const text = compactResult(out).content[0].text;
    expect(text.length).toBeLessThanOrEqual(MAX_REPORT_CHARS);
    expect(out.truncated?.steps?.total).toBe(180);
    expect(out.truncated?.steps?.shown).toBeLessThan(180);
    // The biggest spenders stay: lists arrive sorted and are only cut from the tail.
    expect(out.steps[0].step).toBe("Step 0");
  });

  it("fits 26 weeks as compact JSON with no pretty-print spacing", () => {
    const out = fitReport(big(26, 30), "2026-10-31T06:00:00.000Z");
    const text = compactResult(out).content[0].text;
    expect(text.length).toBeLessThanOrEqual(MAX_REPORT_CHARS);
    expect(text).not.toContain("\n");
    expect(out.steps.length).toBeGreaterThan(0);
  });

  it("trims the sessions list first, to at most 10, and stays under 12,000 characters with 10 sessions and 15 boards", () => {
    const out = fitReport(big(8, 15), "2026-10-31T06:00:00.000Z");
    expect(compactResult(out).content[0].text.length).toBeLessThanOrEqual(MAX_REPORT_CHARS);
    expect(out.sessions_this_week.length).toBeLessThanOrEqual(10);
    const full = fitReport(big(8, 3), "2026-10-31T06:00:00.000Z");
    expect(full.sessions_this_week).toHaveLength(3);
    const huge = fitReport(big(26, 60), "2026-10-31T06:00:00.000Z");
    expect(huge.sessions_this_week.length).toBeLessThanOrEqual(10);
    expect(huge.steps.length).toBeGreaterThan(0);
  });

  it("leaves a small report whole, with no truncated field", () => {
    const out = fitReport(big(8, 2), "2026-10-31T06:00:00.000Z");
    expect(out.truncated).toBeUndefined();
    expect(out.boards).toHaveLength(2);
  });
});
