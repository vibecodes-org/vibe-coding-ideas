import type { BoardView, BoardViewCard, BoardViewColumn } from "../../tools/board-view";

/**
 * Draws the read-only board view. Plain DOM, no framework, and every piece of
 * user text (board name, column names, card titles, label names) is set with
 * `textContent`, never as HTML, so nothing a card contains can run as code.
 */

/** Same ten colours as the website's label picker. Anything else falls back to grey. */
const LABEL_COLORS = new Set([
  "red",
  "orange",
  "amber",
  "lime",
  "emerald",
  "cyan",
  "blue",
  "violet",
  "pink",
  "zinc",
]);

const WORKFLOW_STATES = new Set(["approval", "active", "stale", "failed", "complete", "idle"]);

export const FOOTER_TEXT =
  "Read-only view. Ask Claude to show it again for the latest, or open VibeCodes to make changes.";

export type ViewState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "message"; title: string; body: string }
  | { kind: "board"; view: Extract<BoardView, { status: "ok" }>; generatedAt: string | null };

export interface RenderOptions {
  onOpenBoard: (url: string) => void;
  /** Formats the "as of" time in the viewer's own clock. */
  formatTime?: (iso: string) => string;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function labelClass(color: string): string {
  return `vc-label l-${LABEL_COLORS.has(color) ? color : "zinc"}`;
}

function renderCard(doc: Document, card: BoardViewCard): HTMLElement {
  const root = el(doc, "div", "vc-card");
  root.appendChild(el(doc, "div", "vc-num", `#${card.number}`));
  root.appendChild(el(doc, "div", "vc-title", card.title));

  if (card.labels.length > 0) {
    const meta = el(doc, "div", "vc-meta");
    for (const label of card.labels) {
      meta.appendChild(el(doc, "span", labelClass(label.color), label.name));
    }
    if (card.more_labels > 0) meta.appendChild(el(doc, "span", "vc-frac", `+${card.more_labels}`));
    root.appendChild(meta);
  }

  const wf = card.workflow;
  if (wf) {
    const state = WORKFLOW_STATES.has(wf.state) ? wf.state : "idle";
    const meta = el(doc, "div", "vc-meta");
    if (state === "complete") {
      meta.appendChild(el(doc, "span", "vc-wf wf-complete", `✓ ${wf.done}/${wf.total}`));
    } else {
      const pill = el(doc, "span", `vc-wf wf-${state}`);
      pill.appendChild(el(doc, "span", undefined, wf.label));
      meta.appendChild(pill);
      meta.appendChild(el(doc, "span", "vc-frac", `${wf.done}/${wf.total}`));
    }
    root.appendChild(meta);
  }
  return root;
}

function renderColumn(doc: Document, col: BoardViewColumn): HTMLElement {
  const root = el(doc, "div", "vc-col");
  const head = el(doc, "div", "vc-col-head");
  const name = el(doc, "span");
  if (col.is_done_column) name.appendChild(el(doc, "span", "vc-done-tick", "✓"));
  name.appendChild(doc.createTextNode(col.title));
  head.appendChild(name);
  head.appendChild(el(doc, "span", "vc-count", String(col.total)));
  root.appendChild(head);

  if (col.cards.length === 0) {
    root.appendChild(el(doc, "div", "vc-empty", "No cards"));
  } else {
    for (const card of col.cards) root.appendChild(renderCard(doc, card));
    if (col.more > 0) root.appendChild(el(doc, "div", "vc-more", `+ ${col.more} more`));
  }
  return root;
}

export function defaultFormatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Replaces the contents of `root` with the view for `state`. */
export function renderView(root: HTMLElement, state: ViewState, options: RenderOptions): void {
  const doc = root.ownerDocument;
  root.replaceChildren();

  const head = el(doc, "div", "vc-head");
  head.appendChild(el(doc, "span", "vc-brand", "VibeCodes"));

  if (state.kind === "board") {
    head.appendChild(el(doc, "span", "vc-board", state.view.board.title));
    head.appendChild(el(doc, "span", "vc-spacer"));
    const asOf = state.generatedAt ? (options.formatTime ?? defaultFormatTime)(state.generatedAt) : "";
    if (asOf) head.appendChild(el(doc, "span", "vc-asof", `as of ${asOf}`));
    const open = el(doc, "button", "vc-open", "Open in VibeCodes ↗");
    open.type = "button";
    const url = state.view.board.url;
    open.addEventListener("click", () => options.onOpenBoard(url));
    head.appendChild(open);
  }
  root.appendChild(head);

  switch (state.kind) {
    case "loading":
      root.appendChild(el(doc, "div", "vc-message", "Loading board…"));
      return;
    case "error": {
      const box = el(doc, "div", "vc-message vc-error");
      box.setAttribute("role", "alert");
      box.appendChild(el(doc, "strong", undefined, "Couldn't show the board."));
      box.appendChild(doc.createTextNode(state.message));
      root.appendChild(box);
      return;
    }
    case "message": {
      const box = el(doc, "div", "vc-message");
      box.appendChild(el(doc, "strong", undefined, state.title));
      box.appendChild(doc.createTextNode(state.body));
      root.appendChild(box);
      return;
    }
    case "board": {
      const cols = el(doc, "div", "vc-cols");
      for (const col of state.view.columns) cols.appendChild(renderColumn(doc, col));
      root.appendChild(cols);
      root.appendChild(el(doc, "div", "vc-foot", FOOTER_TEXT));
      return;
    }
  }
}

interface ToolResultLike {
  isError?: boolean;
  structuredContent?: unknown;
  content?: { type: string; text?: string }[];
}

function isViewPayload(x: unknown): x is BoardView & { generated_at?: string } {
  if (typeof x !== "object" || x === null) return false;
  const s = (x as { status?: unknown }).status;
  return s === "ok" || s === "not_yours" || s === "no_boards";
}

/** Turns the host's tool result into something to draw. Errors are shown, never swallowed. */
export function stateFromToolResult(result: ToolResultLike): ViewState {
  if (result.isError) {
    const text = result.content?.find((c) => c.type === "text")?.text;
    return { kind: "error", message: text ?? "The board could not be loaded." };
  }
  let payload: unknown = result.structuredContent;
  if (!isViewPayload(payload)) {
    payload = undefined;
    for (const block of result.content ?? []) {
      if (block.type !== "text" || !block.text) continue;
      try {
        const parsed: unknown = JSON.parse(block.text);
        if (isViewPayload(parsed)) {
          payload = parsed;
          break;
        }
      } catch {
        // Not JSON: the plain-text summary block. Keep looking.
      }
    }
  }
  if (!isViewPayload(payload)) {
    return { kind: "error", message: "The board data came back in a shape this view doesn't understand." };
  }
  if (payload.status === "ok") {
    return { kind: "board", view: payload, generatedAt: payload.generated_at ?? null };
  }
  return {
    kind: "message",
    title: payload.status === "not_yours" ? "That board isn't one of yours." : "No board yet.",
    body: payload.status === "not_yours"
      ? "This view only shows boards you own or have been added to. Ask Claude to list your boards to pick another."
      : "Create an idea on VibeCodes to get a board.",
  };
}
