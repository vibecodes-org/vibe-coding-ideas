import { describe, it, expect, vi } from "vitest";
import { renderView, stateFromToolResult, FOOTER_TEXT, type ViewState } from "./render";
import type { BoardView } from "../../tools/board-view";

type OkView = Extract<BoardView, { status: "ok" }>;

function okView(over: Partial<OkView["columns"][number]> = {}, title = "My board"): OkView {
  return {
    status: "ok",
    board: { idea_id: "i1", title, url: "https://vibecodes.co.uk/ideas/i1/board" },
    columns: [
      {
        title: "In Progress",
        is_done_column: false,
        total: 19,
        more: 14,
        cards: [
          {
            number: 873,
            title: "Show a board",
            labels: [{ name: "UX", color: "pink" }],
            more_labels: 2,
            workflow: { state: "approval", label: "Plan needs approval", done: 0, total: 4 },
          },
          {
            number: 865,
            title: "Done card",
            labels: [],
            more_labels: 0,
            workflow: { state: "complete", label: "Complete", done: 4, total: 4 },
          },
        ],
        ...over,
      },
      { title: "Done", is_done_column: true, total: 0, more: 0, cards: [] },
    ],
  };
}

function draw(state: ViewState, onOpenBoard = vi.fn()) {
  const root = document.createElement("div");
  document.body.appendChild(root);
  renderView(root, state, { onOpenBoard, formatTime: () => "21:43" });
  return { root, onOpenBoard };
}

describe("renderView", () => {
  it("draws columns, counts, cards, labels, workflow pills and the more-line", () => {
    const { root } = draw({ kind: "board", view: okView(), generatedAt: "2026-12-04T21:43:00Z" });
    expect(root.querySelector(".vc-board")?.textContent).toBe("My board");
    expect(root.querySelector(".vc-asof")?.textContent).toBe("as of 21:43");
    const cols = root.querySelectorAll(".vc-col");
    expect(cols).toHaveLength(2);
    expect(cols[0].querySelector(".vc-count")?.textContent).toBe("19");
    expect(cols[0].querySelector(".vc-num")?.textContent).toBe("#873");
    expect(cols[0].querySelector(".vc-label")?.className).toContain("l-pink");
    expect(cols[0].textContent).toContain("+2");
    expect(cols[0].querySelector(".wf-approval")?.textContent).toBe("Plan needs approval");
    expect(cols[0].querySelector(".wf-complete")?.textContent).toBe("✓ 4/4");
    expect(cols[0].querySelector(".vc-more")?.textContent).toBe("+ 14 more");
    expect(cols[1].querySelector(".vc-done-tick")).not.toBeNull();
    expect(cols[1].querySelector(".vc-empty")?.textContent).toBe("No cards");
    expect(root.querySelector(".vc-foot")?.textContent).toBe(FOOTER_TEXT);
  });

  it("has no edit controls: the only button opens the board", () => {
    const { root, onOpenBoard } = draw({ kind: "board", view: okView(), generatedAt: null });
    expect(root.querySelectorAll("input, textarea, select, [contenteditable], a[href]")).toHaveLength(0);
    const buttons = root.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    buttons[0].click();
    expect(onOpenBoard).toHaveBeenCalledWith("https://vibecodes.co.uk/ideas/i1/board");
  });

  it("shows user text as plain text, never as HTML", () => {
    const evil = "<img src=x onerror=alert(1)>";
    const view = okView({}, evil);
    view.columns[0].title = evil;
    view.columns[0].cards[0].title = evil;
    view.columns[0].cards[0].labels = [{ name: evil, color: "red" }];
    const { root } = draw({ kind: "board", view, generatedAt: null });
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".vc-title")?.textContent).toBe(evil);
    expect(root.querySelector(".vc-board")?.textContent).toBe(evil);
    expect(root.querySelector(".vc-label")?.textContent).toBe(evil);
  });

  it("falls back to grey for an unknown label colour and idle for an unknown state", () => {
    const view = okView();
    view.columns[0].cards[0].labels = [{ name: "x", color: "chartreuse\" onclick=\"x" }];
    view.columns[0].cards[0].workflow = { state: "weird" as never, label: "?", done: 1, total: 2 };
    const { root } = draw({ kind: "board", view, generatedAt: null });
    expect(root.querySelector(".vc-label")?.className).toBe("vc-label l-zinc");
    expect(root.querySelector(".vc-wf")?.className).toBe("vc-wf wf-idle");
  });

  it("shows the loading, error and refusal states differently", () => {
    const loading = draw({ kind: "loading" }).root;
    expect(loading.textContent).toContain("Loading board");
    const error = draw({ kind: "error", message: "boom" }).root;
    expect(error.querySelector("[role=alert]")?.textContent).toContain("boom");
    const refusal = draw({ kind: "message", title: "That board isn't one of yours.", body: "Only yours." }).root;
    expect(refusal.querySelector("strong")?.textContent).toBe("That board isn't one of yours.");
    expect(refusal.querySelector("[role=alert]")).toBeNull();
    expect(refusal.querySelector(".vc-cols")).toBeNull();
  });

  it("re-rendering replaces the previous content", () => {
    const root = document.createElement("div");
    renderView(root, { kind: "loading" }, { onOpenBoard: vi.fn() });
    renderView(root, { kind: "board", view: okView(), generatedAt: null }, { onOpenBoard: vi.fn() });
    expect(root.textContent).not.toContain("Loading board");
    expect(root.querySelectorAll(".vc-head")).toHaveLength(1);
  });
});

describe("stateFromToolResult", () => {
  const ok = { generated_at: "2026-12-04T21:43:00Z", ...okView() };

  it("reads structuredContent first", () => {
    const s = stateFromToolResult({ structuredContent: ok, content: [{ type: "text", text: "summary" }] });
    expect(s.kind).toBe("board");
    if (s.kind === "board") expect(s.generatedAt).toBe("2026-12-04T21:43:00Z");
  });

  it("falls back to the JSON text block, skipping the plain summary block", () => {
    const s = stateFromToolResult({
      content: [
        { type: "text", text: 'Board "My board":' },
        { type: "text", text: JSON.stringify(ok) },
      ],
    });
    expect(s.kind).toBe("board");
  });

  it("turns a refusal into a message, and a tool error into an error", () => {
    expect(stateFromToolResult({ structuredContent: { status: "not_yours", message: "m" } }).kind).toBe("message");
    expect(stateFromToolResult({ structuredContent: { status: "no_boards", message: "m" } }).kind).toBe("message");
    const err = stateFromToolResult({ isError: true, content: [{ type: "text", text: "Error: nope" }] });
    expect(err).toEqual({ kind: "error", message: "Error: nope" });
  });

  it("shows an error, not a blank, for data it cannot read", () => {
    expect(stateFromToolResult({ content: [{ type: "text", text: "just words" }] }).kind).toBe("error");
    expect(stateFromToolResult({}).kind).toBe("error");
  });
});
