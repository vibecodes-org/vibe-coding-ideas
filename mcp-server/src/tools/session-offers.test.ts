import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpContext } from "../context";
import { offerNextCard, raiseBarAfterWebsiteFinish, recordCardSession } from "./session-offers";
import { workflowFinishedReply } from "./next-card";
import { buildSessionEnvValue } from "../../../terminal/shared/peer-message.mjs";

const ME = "00000000-0000-4000-a000-000000000001";
const TASK = "00000000-0000-4000-a000-0000000000a1";
const OTHER_TASK = "00000000-0000-4000-a000-0000000000a2";
const KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256)).toString("base64");

type Row = Record<string, unknown>;
let sessions: Row[] = [];
let tasks: Row[] = [];
let runs: Row[] = [];
let offers: Row[] = [];
let upsertCalls: Row[] = [];
let updateFilters: Array<[string, unknown]> = [];
let updateValues: Row | null = null;
let nextTaskRows: Row[] = [];
let failUpsert = false;
let cards: Row[] = [];
let cardUpserts: Row[] = [];
let failCardUpsert = false;

function ctx(): McpContext {
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    let op: "select" | "update" = "select";
    const c: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "range", "neq", "or", "in", "not", "gt"]) c[m] = vi.fn(() => c);
    c.update = vi.fn((v: Row) => ((op = "update"), (updateValues = v), c));
    c.eq = vi.fn((k: string, v: unknown) => (filters.push([k, v]), c));
    c.upsert = vi.fn(async (row: Row) => {
      if (table === "terminal_session_cards") {
        if (failCardUpsert) return { error: { message: "boom" } };
        cardUpserts.push(row);
        cards = [...cards.filter((r) => r.task_id !== row.task_id), row];
        return { error: null };
      }
      if (failUpsert) return { error: { message: "boom" } };
      upsertCalls.push(row);
      offers = [row];
      return { error: null };
    });
    const rows = () => {
      if (table === "terminal_sessions") return sessions.filter((r) => filters.every(([k, v]) => r[k] === v));
      if (table === "board_tasks") {
        // pickNextCard asks for a column; the tool asks for one id.
        if (filters.some(([k]) => k === "column_id")) return nextTaskRows.filter((r) => r.column_id === filters.find(([k]) => k === "column_id")![1]);
        return tasks.filter((r) => filters.every(([k, v]) => r[k] === v));
      }
      if (table === "workflow_runs") return runs.filter((r) => filters.every(([k, v]) => r[k] === v));
      if (table === "board_columns") return [{ id: "c-todo", title: "To Do" }];
      if (table === "terminal_session_cards") return cards.filter((r) => filters.every(([k, v]) => r[k] === v));
      if (table === "terminal_session_offers") return offers.filter((r) => filters.every(([k, v]) => r[k] === v));
      return [];
    };
    c.maybeSingle = vi.fn(async () => ({ data: rows()[0] ?? null, error: null }));
    c.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
      if (op === "update") updateFilters = filters;
      return Promise.resolve({ data: op === "update" ? null : rows(), error: null }).then(res, rej);
    };
    return c;
  };
  return { supabase: { from } as unknown as McpContext["supabase"], userId: ME };
}

const mine = () => buildSessionEnvValue(Buffer.from(KEY, "base64"), "sid-1");

beforeEach(() => {
  process.env.TERMINAL_SESSION_SECRET = "test-secret";
  upsertCalls = [];
  failUpsert = false;
  cards = [];
  cardUpserts = [];
  failCardUpsert = false;
  updateFilters = [];
  updateValues = null;
  offers = [];
  sessions = [
    {
      sid: "sid-1", user_id: ME, status: "active", idea_id: "idea-1", agent: "codex", display_name: "S",
      machine_label: "Mac", task_id: null, task_title: null, e2ee_session_key: KEY,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    },
  ];
  tasks = [
    { id: TASK, title: "Finished card", idea_id: "idea-1" },
    { id: OTHER_TASK, title: "Elsewhere", idea_id: "idea-2" },
  ];
  runs = [{ id: "r1", task_id: TASK, status: "completed" }];
  nextTaskRows = [
    { id: "n1", title: "The next one", column_id: "c-todo", position: 1, archived: false, workflow_step_in_progress: 0, workflow_step_awaiting_approval: 0 },
  ];
});

describe("offerNextCard", () => {
  it("refuses with no session value and stores nothing", async () => {
    const r = await offerNextCard(ctx(), { finished_task_id: TASK });
    expect(r.shown).toBe(false);
    expect(r.message).toContain("printenv VIBECODES_SESSION");
    expect(upsertCalls).toHaveLength(0);
  });

  it("refuses a wrong session value", async () => {
    const r = await offerNextCard(ctx(), { finished_task_id: TASK, from_session: "sid-1.wrongproof" });
    expect(r.shown).toBe(false);
    expect(upsertCalls).toHaveLength(0);
  });

  it("refuses a card whose newest run is not finished", async () => {
    for (const status of ["running", "pending", "paused", "failed"]) {
      runs = [{ id: "r1", task_id: TASK, status }];
      const r = await offerNextCard(ctx(), { finished_task_id: TASK, from_session: mine() });
      expect(r.shown).toBe(false);
      expect(r.message).toContain("whole workflow has finished");
    }
    expect(upsertCalls).toHaveLength(0);
  });

  it("refuses a card with no workflow", async () => {
    runs = [];
    const r = await offerNextCard(ctx(), { finished_task_id: TASK, from_session: mine() });
    expect(r.shown).toBe(false);
    expect(upsertCalls).toHaveLength(0);
  });

  it("refuses a card from another board", async () => {
    const r = await offerNextCard(ctx(), { finished_task_id: OTHER_TASK, from_session: mine() });
    expect(r.shown).toBe(false);
    expect(r.message).toContain("isn't on this session's board");
    expect(upsertCalls).toHaveLength(0);
  });

  it("stores the offer with the server-chosen next card and the session's own agent", async () => {
    const r = await offerNextCard(ctx(), { finished_task_id: TASK, still_working_on: 2, from_session: mine() });
    expect(r.shown).toBe(true);
    expect(r.next_card).toEqual({ id: "n1", task_number: null, title: "The next one" });
    expect(upsertCalls[0]).toMatchObject({
      sid: "sid-1", user_id: ME, idea_id: "idea-1", finished_task_id: TASK, finished_task_title: "Finished card",
      next_task_id: "n1", next_task_title: "The next one", agent: "codex", still_working_on: 2, status: "offered",
    });
  });

  it("never takes the next card from the caller", async () => {
    const params = { finished_task_id: TASK, next_task_id: OTHER_TASK, from_session: mine() } as unknown as Parameters<typeof offerNextCard>[1];
    await offerNextCard(ctx(), params);
    expect(upsertCalls[0].next_task_id).toBe("n1");
  });

  it("stores a 'nothing next' offer when no card is waiting", async () => {
    nextTaskRows = [];
    const r = await offerNextCard(ctx(), { finished_task_id: TASK, from_session: mine() });
    expect(r.shown).toBe(true);
    expect(r.next_card).toBeNull();
    expect(upsertCalls[0]).toMatchObject({ next_task_id: null, next_task_title: null });
    // Card 84ded0b5: no Start button exists, so the agent must not mention it.
    expect(r.message).toContain("Close this session");
    expect(r.message).toContain("don't mention");
    expect(r.message).not.toContain("wait for the user's click");
  });

  it("with a next card, tells the agent to wait for the click on 'Start in a new tab'", async () => {
    const r = await offerNextCard(ctx(), { finished_task_id: TASK, from_session: mine() });
    expect(r.message).toContain("wait for the user's click on \"Start in a new tab\"");
  });

  it("a second offer replaces the first (upsert on the session id)", async () => {
    await offerNextCard(ctx(), { finished_task_id: TASK, from_session: mine() });
    await offerNextCard(ctx(), { finished_task_id: TASK, from_session: mine() });
    expect(upsertCalls).toHaveLength(2);
    expect(offers).toHaveLength(1);
  });

  it("withdraw marks only this session's own offer dismissed (never deletes: delete events can't reach a filtered live feed), and is safe to repeat", async () => {
    const a = await offerNextCard(ctx(), { withdraw: true, from_session: mine() });
    const b = await offerNextCard(ctx(), { withdraw: true, from_session: mine() });
    expect(a.withdrawn).toBe(true);
    expect(b.withdrawn).toBe(true);
    expect(updateValues).toMatchObject({ status: "dismissed" });
    expect(updateFilters).toEqual([["sid", "sid-1"], ["user_id", ME]]);
  });

  it("asks for finished_task_id when not withdrawing", async () => {
    const r = await offerNextCard(ctx(), { from_session: mine() });
    expect(r.shown).toBe(false);
    expect(upsertCalls).toHaveLength(0);
  });
});

// Card e6a612b8: the board raises the bar itself when a call from an in-app
// session finishes a card's whole workflow. The session never has to call
// offer_next_card.
describe("workflowFinishedReply raises the bar for the calling session", () => {
  it("stores the offer when the finishing call carries the session's proof, without the session calling anything else", async () => {
    const r = await workflowFinishedReply(ctx(), TASK, mine());
    expect(upsertCalls).toHaveLength(1);
    expect(upsertCalls[0]).toMatchObject({
      sid: "sid-1", user_id: ME, idea_id: "idea-1", finished_task_id: TASK,
      next_task_id: "n1", agent: "codex", still_working_on: 0, status: "offered",
    });
    expect(r.next_card_offer).toEqual({ shown: true });
    expect(r.instruction).toContain("already shown");
    expect(r.instruction).toContain('Click "Start in a new tab" below');
    expect(r.instruction).not.toContain("first call offer_next_card");
  });

  it("with no next card, does not tell the agent to mention a 'Start in a new tab' button (card 84ded0b5)", async () => {
    nextTaskRows = [];
    const r = await workflowFinishedReply(ctx(), TASK, mine());
    expect(upsertCalls[0]).toMatchObject({ next_task_id: null });
    expect(r.next_card_offer).toEqual({ shown: true });
    expect(r.instruction).not.toContain("Start in a new tab");
    expect(r.instruction).toContain("Close this session");
  });

  it("works out still_working_on on the server: only other cards this tab ran with a step in progress now; not awaiting approval, not column-only, not another tab's card", async () => {
    tasks.push(
      { id: "b1", title: "Busy here", idea_id: "idea-1", archived: false, workflow_step_in_progress: 1, workflow_step_awaiting_approval: 0 },
      { id: "b2", title: "Waiting on approval", idea_id: "idea-1", archived: false, workflow_step_in_progress: 0, workflow_step_awaiting_approval: 1 },
      { id: "b3", title: "Another tab's card", idea_id: "idea-1", archived: false, workflow_step_in_progress: 1, workflow_step_awaiting_approval: 0 },
      { id: "b4", title: "Idle", idea_id: "idea-1", archived: false, workflow_step_in_progress: 0, workflow_step_awaiting_approval: 0 },
      { id: "b5", title: "In the In Progress column only", idea_id: "idea-1", column_id: "c-progress", archived: false, workflow_step_in_progress: 0, workflow_step_awaiting_approval: 0 },
      { id: "b6", title: "Also busy here", idea_id: "idea-1", archived: false, workflow_step_in_progress: 1, workflow_step_awaiting_approval: 1 },
    );
    // Cards this tab ran (card 5f769707); b3 belongs to another tab, b4 is idle, b5 only sits in a column.
    const mineCard = (task_id: string) => ({ task_id, user_id: ME, sid: "sid-1", idea_id: "idea-1" });
    cards = [mineCard("b1"), mineCard("b2"), mineCard("b4"), mineCard("b5"), mineCard("b6"), { ...mineCard("b3"), sid: "sid-2" }];
    await workflowFinishedReply(ctx(), TASK, mine());
    // b1 and b6 only: b2 is waiting for approval, b3 belongs to another tab,
    // b4 is idle and b5 merely sits in the In Progress column.
    expect(upsertCalls[0].still_working_on).toBe(2);
  });

  it("with no session proof (not the browser terminal, or Codex that didn't pass it): wording only, nothing stored, no request to call a tool", async () => {
    const r = await workflowFinishedReply(ctx(), TASK);
    expect(upsertCalls).toHaveLength(0);
    expect(r.next_card_offer).toEqual({ shown: false });
    expect(r.instruction).toContain('Next up on the board: "The next one"');
    expect(r.instruction).not.toContain("offer_next_card with finished_task_id");
    expect(r.instruction).not.toContain("Start in a new tab");
  });

  it("a wrong proof or a session on another board stores nothing and falls back to the wording", async () => {
    const bad = await workflowFinishedReply(ctx(), TASK, "sid-1.wrongproof");
    sessions[0].idea_id = "idea-2";
    const elsewhere = await workflowFinishedReply(ctx(), TASK, mine());
    expect(upsertCalls).toHaveLength(0);
    expect(bad.next_card_offer).toEqual({ shown: false });
    expect(elsewhere.next_card_offer).toEqual({ shown: false });
  });

  it("a failed save never fails the finish: it logs and falls back to the wording", async () => {
    failUpsert = true;
    const r = await workflowFinishedReply(ctx(), TASK, mine());
    expect(r.workflow_finished).toBe(true);
    expect(r.next_card_offer).toEqual({ shown: false });
    expect(r.instruction).toContain('Next up on the board: "The next one"');
    expect(r.instruction).not.toContain("Start in a new tab");
  });

  it("doesn't bring back a bar the user already dismissed for this card (claim_next_step re-reporting the finish)", async () => {
    offers = [{ sid: "sid-1", user_id: ME, finished_task_id: TASK, status: "dismissed" }];
    const r = await workflowFinishedReply(ctx(), TASK, mine());
    expect(upsertCalls).toHaveLength(0);
    expect(r.next_card_offer).toEqual({ shown: false });
  });
});

// Card 5f769707: remember the tab that ran each card, and use it when the card
// finishes from somewhere that can't name the tab.
describe("recordCardSession", () => {
  it("records the card for the proven tab, and a later claim from another tab replaces it", async () => {
    await recordCardSession(ctx(), { id: TASK, idea_id: "idea-1" }, mine());
    expect(cardUpserts[0]).toMatchObject({ task_id: TASK, user_id: ME, sid: "sid-1", idea_id: "idea-1" });
    sessions.push({ ...sessions[0], sid: "sid-2" });
    await recordCardSession(ctx(), { id: TASK, idea_id: "idea-1" }, buildSessionEnvValue(Buffer.from(KEY, "base64"), "sid-2"));
    expect(cards).toHaveLength(1);
    expect(cards[0].sid).toBe("sid-2");
  });

  it("records nothing with no proof, a bad proof, or a tab on another board", async () => {
    await recordCardSession(ctx(), { id: TASK, idea_id: "idea-1" }, undefined);
    await recordCardSession(ctx(), { id: TASK, idea_id: "idea-1" }, "sid-1.wrongproof");
    await recordCardSession(ctx(), { id: TASK, idea_id: "idea-2" }, mine());
    expect(cardUpserts).toHaveLength(0);
  });

  it("never throws when saving fails", async () => {
    failCardUpsert = true;
    await expect(recordCardSession(ctx(), { id: TASK, idea_id: "idea-1" }, mine())).resolves.toBeUndefined();
  });
});

describe("the finish can't name the tab: the bar goes to the tab that ran the card", () => {
  const remember = () => {
    cards = [{ task_id: TASK, user_id: ME, sid: "sid-1", idea_id: "idea-1" }];
  };

  it("with no proof on the finishing call, raises the bar in the remembered tab and says so", async () => {
    remember();
    const r = await workflowFinishedReply(ctx(), TASK);
    expect(upsertCalls).toHaveLength(1);
    expect(upsertCalls[0]).toMatchObject({ sid: "sid-1", user_id: ME, finished_task_id: TASK, next_task_id: "n1", status: "offered" });
    expect(r.next_card_offer).toEqual({ shown: false, shown_in_card_tab: true });
    expect(r.instruction).toContain('shown the "Card finished" bar in the terminal tab that ran this card');
  });

  it("with no next card the reply still never mentions 'Start in a new tab'", async () => {
    remember();
    nextTaskRows = [];
    const r = await workflowFinishedReply(ctx(), TASK);
    expect(upsertCalls[0]).toMatchObject({ next_task_id: null });
    expect(r.instruction).not.toContain("Start in a new tab");
  });

  it("a wrong proof also falls back to the remembered tab", async () => {
    remember();
    await workflowFinishedReply(ctx(), TASK, "sid-1.wrongproof");
    expect(upsertCalls).toHaveLength(1);
  });

  it("a proven tab that dismissed its bar never pushes one into another tab", async () => {
    sessions.push({ ...sessions[0], sid: "sid-2" });
    cards = [{ task_id: TASK, user_id: ME, sid: "sid-2", idea_id: "idea-1" }];
    offers = [{ sid: "sid-1", user_id: ME, finished_task_id: TASK, status: "dismissed" }];
    const r = await workflowFinishedReply(ctx(), TASK, mine());
    expect(upsertCalls).toHaveLength(0);
    expect(r.next_card_offer).toEqual({ shown: false });
  });

  it.each([
    ["no remembered tab", () => { cards = []; }],
    ["the tab has ended", () => { remember(); sessions[0].status = "ended"; }],
    ["the tab has expired", () => { remember(); sessions[0].expires_at = new Date(Date.now() - 1000).toISOString(); }],
    ["the tab is on a different board", () => { remember(); sessions[0].idea_id = "idea-2"; }],
    ["the remembered row is on a different board", () => { cards = [{ task_id: TASK, user_id: ME, sid: "sid-1", idea_id: "idea-2" }]; }],
    ["the remembered row belongs to someone else", () => { cards = [{ task_id: TASK, user_id: "someone-else", sid: "sid-1", idea_id: "idea-1" }]; }],
    ["the tab belongs to someone else", () => { remember(); sessions[0].user_id = "someone-else"; }],
  ])("raises nothing when %s", async (_name, setup) => {
    setup();
    const r = await workflowFinishedReply(ctx(), TASK);
    expect(upsertCalls).toHaveLength(0);
    expect(r.next_card_offer).toEqual({ shown: false });
  });

  it("leaves a tab that already has an offer for this card alone (dismissed stays dismissed)", async () => {
    remember();
    offers = [{ sid: "sid-1", user_id: ME, finished_task_id: TASK, status: "dismissed" }];
    const r = await workflowFinishedReply(ctx(), TASK);
    expect(upsertCalls).toHaveLength(0);
    expect(r.next_card_offer).toEqual({ shown: false });
  });

  it("a failed save never fails the finish", async () => {
    remember();
    failUpsert = true;
    const r = await workflowFinishedReply(ctx(), TASK);
    expect(r.workflow_finished).toBe(true);
    expect(r.next_card_offer).toEqual({ shown: false });
  });

  it("caps the still-working count at 20", async () => {
    remember();
    for (let i = 0; i < 25; i++) {
      tasks.push({ id: `m${i}`, title: "x", idea_id: "idea-1", archived: false, workflow_step_in_progress: 1 });
      cards.push({ task_id: `m${i}`, user_id: ME, sid: "sid-1", idea_id: "idea-1" });
    }
    await workflowFinishedReply(ctx(), TASK);
    expect(upsertCalls[0].still_working_on).toBe(20);
  });
});

describe("raiseBarAfterWebsiteFinish", () => {
  it("raises the bar in the person's remembered tab", async () => {
    cards = [{ task_id: TASK, user_id: ME, sid: "sid-1", idea_id: "idea-1" }];
    await raiseBarAfterWebsiteFinish(ctx().supabase, ME, TASK);
    expect(upsertCalls[0]).toMatchObject({ sid: "sid-1", finished_task_id: TASK, next_task_id: "n1" });
  });

  it("never throws, even when the card can't be read or the save fails", async () => {
    cards = [{ task_id: TASK, user_id: ME, sid: "sid-1", idea_id: "idea-1" }];
    failUpsert = true;
    await expect(raiseBarAfterWebsiteFinish(ctx().supabase, ME, TASK)).resolves.toBeUndefined();
    await expect(raiseBarAfterWebsiteFinish(ctx().supabase, ME, "missing-card")).resolves.toBeUndefined();
    expect(upsertCalls).toHaveLength(0);
  });
});
