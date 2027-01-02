// Card f33a3621: what "Try again" really does, and what a refused tab says.
// Unlike terminal-session-view.test.tsx this runs the REAL hook (only xterm, the
// socket and the network are stand-ins), so a click is followed all the way to
// the request the server gets.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { BrowserLaunchPayload } from "@/lib/terminal/launch-mode";
import type { AttachExistingPair } from "./use-terminal-session";

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    buffer = { active: { length: 0 } };
    textarea = document.createElement("textarea");
    onData() {}
    open() {}
    loadAddon() {}
    write() {}
    clear() {}
    reset() {}
    focus() {}
    dispose() {}
    attachCustomKeyEventHandler() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { activate() {} dispose() {} fit() {} } }));
vi.mock("@xterm/addon-serialize", () => ({ SerializeAddon: class { activate() {} dispose() {} serialize() { return ""; } } }));
vi.mock("@/actions/launch-path", () => ({ listRecordedProjectPaths: async () => null }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn() } }));

const sockets: FakeSocket[] = [];
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "";
  onopen: unknown = null;
  onmessage: unknown = null;
  onerror: unknown = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {
    sockets.push(this);
  }
  send() {}
  close() {
    this.readyState = 3;
  }
  drop(code: number, reason = "") {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

import { TerminalSessionView } from "./terminal-session-view";

const CONV = "11111111-1111-4111-8111-111111111111";
const FOLDER = "/Users/me/projects/recipe-box";
const AGENTS = ["claude", "codex", "antigravity"] as const;
type Agent = (typeof AGENTS)[number];

type Reply = { status: number; body?: Record<string, unknown> } | "offline";
/** What the session request answers, in order; the last one repeats. */
let replies: Reply[] = [];
let mints: Record<string, unknown>[] = [];

const TOO_MANY = "You've started a lot of new sessions in the last few minutes, so this one has to wait.";
const refused = (retryAfterSeconds = 60): Reply => ({
  status: 429,
  body: { error: TOO_MANY, code: "rate_limited", retryAfterSeconds },
});
const minted: Reply = {
  status: 200,
  body: { sessionId: "sid-new", browserToken: "b", bridgeToken: "h", expiresAt: Date.now() + 300_000 },
};

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function view(over: { launchPayload?: BrowserLaunchPayload; attach?: AttachExistingPair } & Record<string, unknown> = {}) {
  const { launchPayload, attach, ...props } = over;
  return (
    <TerminalSessionView
      entry={{
        key: "tab-1",
        origin: "toolbar",
        createdAt: 1,
        launchSeq: launchPayload ? 1 : 0,
        launchPayload: launchPayload ?? null,
        attach,
        agent: (launchPayload?.agent ?? attach?.agent) as Agent | undefined,
      }}
      descriptor={{ ideaId: "idea-1", ideaTitle: "My Idea", ideaGithubUrl: null }}
      label="Session 1"
      isActive
      expanded
      onRequestExpand={vi.fn()}
      autoConnectWhenExpanded={false}
      onReportSummary={vi.fn()}
      onRegisterActions={vi.fn()}
      onAnnounce={vi.fn()}
      onResumeEndedSession={vi.fn()}
      onBrowseSessions={vi.fn()}
      {...props}
    />
  );
}

const resume = (agent: Agent): BrowserLaunchPayload => ({ resumeId: CONV, cwd: FOLDER, agent });
/** Codex and Antigravity are named in the request; no name means Claude. */
const sameConversation = (agent: Agent) => ({ resumeId: CONV, agent: agent === "claude" ? undefined : agent });
const lastMint = () => {
  const { resumeId, agent } = mints[mints.length - 1] as { resumeId?: string; agent?: string };
  return { resumeId, agent };
};
const tryAgain = async () => {
  fireEvent.click(screen.getByRole("button", { name: /try again/i }));
  await settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  sockets.length = 0;
  replies = [minted];
  mints = [];
  toastError.mockClear();
  localStorage.setItem("vibecodes:terminal:paired-v1", "1");
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
    maxTouchPoints: 0,
    onLine: true,
  });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/terminal/session") return { ok: true, status: 200, json: async () => ({ sessions: [] }) };
      mints.push(JSON.parse(String(init?.body)));
      const r = replies.length > 1 ? replies.shift()! : replies[0];
      if (r === "offline") throw new TypeError("Failed to fetch");
      return { ok: r.status < 400, status: r.status, json: async () => r.body ?? {} };
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

describe.each(AGENTS)("Try again after bringing back a %s conversation failed", (agent) => {
  it("sends the same conversation and agent after a refusal", async () => {
    replies = [refused(), minted];
    render(view({ launchPayload: resume(agent) }));
    await settle();
    expect(lastMint()).toEqual(sameConversation(agent));
    await tryAgain();
    expect(mints).toHaveLength(2);
    expect(lastMint()).toEqual(sameConversation(agent));
  });

  it("sends the same conversation and agent after the request never got through", async () => {
    replies = ["offline", minted];
    render(view({ launchPayload: resume(agent) }));
    await settle();
    await tryAgain();
    expect(lastMint()).toEqual(sameConversation(agent));
  });

  it("sends the same conversation and agent after the started session couldn't connect", async () => {
    render(view({ launchPayload: resume(agent) }));
    await settle();
    act(() => sockets[sockets.length - 1].drop(4006, "bad token"));
    await settle();
    await tryAgain();
    expect(mints).toHaveLength(2);
    expect(lastMint()).toEqual(sameConversation(agent));
  });

  it("sends the same conversation and agent when a reconnected tab couldn't get back in", async () => {
    render(
      view({ attach: { sessionId: "sid-old", browserToken: "b", cwd: FOLDER, claudeSessionId: CONV, agent } }),
    );
    await settle();
    expect(mints).toHaveLength(0);
    act(() => sockets[sockets.length - 1].drop(4006, "bad token"));
    await settle();
    await tryAgain();
    expect(mints).toHaveLength(1);
    expect(lastMint()).toEqual(sameConversation(agent));
  });
});

it("Start fresh on a finished session is still a fresh one, not the old conversation", async () => {
  render(view({ attach: { sessionId: "sid-old", browserToken: "b", cwd: FOLDER, claudeSessionId: CONV, agent: "codex" } }));
  await settle();
  act(() => sockets[sockets.length - 1].drop(1000, "bridge-exit"));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Start fresh" }));
  await settle();
  expect(lastMint()).toEqual({ resumeId: undefined, agent: "codex" });
});

it("Try again after a refused setup session runs that setup again", async () => {
  let actions: { beginSetup: (a: "signin", agent: Agent) => void } | undefined;
  replies = ["offline", minted];
  render(view({ onRegisterActions: (_key: string, a: never) => void (actions = a ?? actions) }));
  act(() => actions!.beginSetup("signin", "codex"));
  await settle();
  await tryAgain();
  expect(mints.map((m) => [m.setup, m.agent])).toEqual([
    ["signin", "codex"],
    ["signin", "codex"],
  ]);
});

describe("a tab refused for too many new sessions", () => {
  const fresh: BrowserLaunchPayload = { agent: "codex" };
  const MAC_PROBLEM = /check your connection/i;

  it("says the real reason and when it will try again, never that the connection is at fault", async () => {
    replies = [refused(200)];
    render(view({ launchPayload: fresh }));
    await settle();
    expect(screen.getByText("This session hasn't started yet")).toBeInTheDocument();
    expect(screen.getByText(TOO_MANY)).toBeInTheDocument();
    expect(screen.getByText("It will try again by itself in about 4 minutes.")).toBeInTheDocument();
    await settle(150_000);
    expect(screen.getByText("It will try again by itself in 50 seconds.")).toBeInTheDocument();
    expect(screen.queryByText(MAC_PROBLEM)).toBeNull();
    expect(screen.queryByRole("button", { name: /resume this conversation/i })).toBeNull();
    expect(mints).toHaveLength(1);
  });

  it("starts by itself once the wait is over, without reopening a panel the user closed", async () => {
    const onRequestExpand = vi.fn();
    replies = [refused(200), minted];
    render(view({ launchPayload: fresh, onRequestExpand }));
    await settle();
    onRequestExpand.mockClear();
    await settle(199_000);
    expect(mints).toHaveLength(1);
    await settle(2_000);
    expect(mints).toHaveLength(2);
    expect(lastMint()).toEqual({ resumeId: undefined, agent: "codex" });
    expect(sockets).toHaveLength(1);
    expect(screen.queryByText(TOO_MANY)).toBeNull();
    expect(onRequestExpand).not.toHaveBeenCalled();
  });

  it.each(AGENTS)("keeps asking for the same %s conversation when it was bringing one back", async (agent) => {
    replies = [refused(10), refused(10), minted];
    render(view({ launchPayload: resume(agent) }));
    await settle();
    await settle(25_000);
    expect(mints).toHaveLength(3);
    for (const m of mints) expect({ resumeId: m.resumeId, agent: m.agent }).toEqual(sameConversation(agent));
  });

  it("stops after five tries by itself and says so, with one message at each end", async () => {
    replies = [refused(10)];
    render(view({ launchPayload: fresh }));
    await settle();
    await settle(3_600_000);
    expect(mints).toHaveLength(6);
    expect(screen.getByText("It won't try again by itself. Press Try again when you're ready.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /stop waiting/i })).toBeNull();
    expect(toastError.mock.calls.map((c) => c[0])).toEqual([TOO_MANY, "Still can't start this session"]);
    // Pressing it is a new start, so it may wait and try by itself again.
    await tryAgain();
    expect(screen.getByText(/It will try again by itself/)).toBeInTheDocument();
  });

  it("Stop waiting stops it, and Try again still works", async () => {
    replies = [refused(10), minted];
    render(view({ launchPayload: fresh }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
    await settle(600_000);
    expect(mints).toHaveLength(1);
    expect(screen.getByText(/It won't try again by itself/)).toBeInTheDocument();
    await tryAgain();
    expect(mints).toHaveLength(2);
  });

  it("asks once, not twice, when the user presses Try again during the wait", async () => {
    replies = [refused(10), minted];
    render(view({ launchPayload: fresh }));
    await settle();
    await tryAgain();
    await settle(8_000);
    expect(mints).toHaveLength(2);
    expect(sockets).toHaveLength(1);
  });

  it("asks nothing more once its tab is closed", async () => {
    replies = [refused(10)];
    const { unmount } = render(view({ launchPayload: fresh }));
    await settle();
    unmount();
    await settle(600_000);
    expect(mints).toHaveLength(1);
  });

  it("gives the reason if the wait ends in a different refusal", async () => {
    const live = "That conversation is already open in another session.";
    replies = [refused(10), { status: 409, body: { error: live, code: "conversation_live" } }];
    render(view({ launchPayload: resume("claude") }));
    await settle();
    await settle(11_000);
    expect(screen.getByText(live)).toBeInTheDocument();
    await settle(600_000);
    expect(mints).toHaveLength(2);
  });
});

describe("the reason shown for other failures", () => {
  it("only blames the connection when nothing answered", async () => {
    replies = ["offline"];
    render(view({ launchPayload: resume("claude") }));
    await settle();
    expect(screen.getByText("The session request didn't go through. Check your connection and try again.")).toBeInTheDocument();
  });

  it.each([
    [429, { error: "Terminal is near its daily capacity.", code: "daily_relay_budget" }, "Terminal is near its daily capacity."],
    [503, { error: "The in-app terminal isn't configured yet." }, "The in-app terminal isn't configured yet."],
    [502, undefined, "VibeCodes couldn't start the session just now. Try again in a moment."],
  ])("shows what the server said (%d)", async (status, body, text) => {
    replies = [{ status, body }];
    render(view({ launchPayload: resume("claude") }));
    await settle();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/check your connection/i)).toBeNull();
  });
});
