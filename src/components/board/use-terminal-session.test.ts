// Behavioural regression net for the pure refactor that extracted
// use-terminal-session.ts out of terminal-dock.tsx (multi-session stage 1). These
// tests exercise the hook's session mechanics — mint → open → data → connected,
// read-only gating, user-end, mint failure, and the grace-window reconnect — via a
// mocked fetch + WebSocket, standing in for terminal-dock.tsx's previous inline
// tests-by-manual-verification of the same paths. connection.ts's OWN pure logic
// (terminalReducer, mapCloseCode, decideResize, …) is unit-tested independently in
// connection.test.ts and is NOT re-tested here — this file is about the wiring.

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import {
  useTerminalSession,
  type AttachExistingPair,
  type TerminalSessionDescriptor,
} from "./use-terminal-session";
import {
  buildCompactPromptEssentials,
  buildGuideBootstrapStep,
  GUIDE_LAUNCH_REFUSAL_MESSAGE,
} from "@/lib/launch-claude-code";
import { MAX_LAUNCH_URL_LENGTH } from "@/lib/terminal/deep-link";
import { isSameOwnerPreemptedClose, RECONNECT_GRACE_MS } from "@/lib/terminal/connection";
import { readTabSessionInfos } from "@/lib/terminal/session-snapshot";
import { clearMachineIdentity, getMachineIdentities } from "@/lib/terminal/machine-identity";
import { FrameEncryptor, generateSessionKey, DIRECTION_BRIDGE_TO_BROWSER } from "@/lib/terminal/pty-crypto";

// Reattach-without-relaunch (1–2 Sep 2026): a reattach now waits
// RELAUNCH_IF_BRIDGE_SILENT_MS for proof of a live bridge before firing the
// resume deep link. The existing deep-link tests below don't care about the
// wait, so it's 0 by default; the dedicated describe at the end of this file
// raises it to exercise the cancel-on-evidence path under fake timers.
const relaunchWait = vi.hoisted(() => ({ ms: 0 }));
vi.mock("@/lib/terminal/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/terminal/connection")>();
  return {
    ...actual,
    get RELAUNCH_IF_BRIDGE_SILENT_MS() {
      return relaunchWait.ms;
    },
  };
});

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
// Tracks every mock Terminal instance created — used by the scrollback
// transfer tests below to inspect reset()/write() calls, the same way
// `mockSockets` tracks WebSockets. `vi.hoisted` because the mock factory
// (itself hoisted above this file's other statements) needs a live
// reference to push into.
const mockTerminals = vi.hoisted(
  () => [] as { written: string[]; resetCount: number; dataCb: ((d: string) => void) | null }[],
);
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    written: string[] = [];
    resetCount = 0;
    // The hook's keystroke handler — lets a test "type" (card 3746b312).
    dataCb: ((d: string) => void) | null = null;
    buffer = { active: { length: 0 } };
    constructor() {
      mockTerminals.push(this);
    }
    onData(cb: (d: string) => void) {
      this.dataCb = cb;
    }
    open() {}
    loadAddon(addon: { activate: (term: unknown) => void }) {
      addon.activate(this);
    }
    write(data: string) {
      this.written.push(data);
    }
    clear() {}
    reset() {
      this.resetCount += 1;
    }
    focus() {}
    dispose() {}
    // Split view (task df7a0134): the hook registers a custom key handler at
    // init to swallow the pane-focus chord / a drag-cancelling Escape before
    // they reach the PTY — see use-terminal-session.ts's xterm-init effect.
    // Real xterm.js always has this method; the mock needs it too or the
    // hook's init effect throws and never reaches `setXtermReady(true)`.
    keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.keyHandler = handler;
    }
    // Split-view focus-sync defect fix (task df7a0134, QA rework): a real
    // DOM node so the hook can attach its focus/blur listeners to it (and a
    // test can dispatch real FocusEvents against it) exactly like real
    // xterm.js's own `term.textarea`.
    textarea = document.createElement("textarea");
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    activate() {}
    dispose() {}
    fit() {}
  },
}));
// scrollback-transfer.ts's own real serialize/restore logic is unit-tested
// in its own test file (mocking the addon there, since the addon reaches
// into a real xterm Terminal's internals). Here it's mocked with a tiny fake
// so the HOOK WIRING (attachExisting.initialBuffer, serializeNow/restoreBuffer)
// can be exercised against the plain mock Terminal above without either
// needing to satisfy the real addon's internals.
vi.mock("@xterm/addon-serialize", () => ({
  SerializeAddon: class {
    private term: { written: string[] } | null = null;
    activate(term: { written: string[] }) {
      this.term = term;
    }
    dispose() {}
    serialize() {
      return (this.term?.written ?? []).join("");
    }
  },
}));

const toastError = vi.fn();
const toastInfo = vi.fn();
const toastSuccess = vi.fn();
// Nick, 3 Sep 2026: connect() re-reads the recorded folders before a
// hook-initiated mint (see refreshRecordedPaths). Null by default = "read
// failed / nothing recorded, keep the descriptor snapshot".
const mockListRecordedProjectPaths = vi.fn(
  async (_ideaId: string): Promise<{ hostname: string; absolute_path: string }[] | null> => null,
);
vi.mock("@/actions/launch-path", () => ({
  listRecordedProjectPaths: (ideaId: string) => mockListRecordedProjectPaths(ideaId),
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: (...args: unknown[]) => toastSuccess(...args),
    info: (...args: unknown[]) => toastInfo(...args),
  },
}));

// ── mock WebSocket ────────────────────────────────────────────────────────────
class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  binaryType = "";
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: unknown[] = [];

  constructor(url: string) {
    this.url = url;
    mockSockets.push(this);
  }

  send(data: unknown) {
    this.sent.push(data);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  // test helpers — simulate the relay's side of the protocol
  simulateOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({});
  }

  simulateBinaryMessage(bytes: Uint8Array = new Uint8Array([1, 2, 3])) {
    this.onmessage?.({ data: bytes.buffer });
  }

  simulateAbnormalDrop() {
    // A real drop never calls close() first — the socket just dies. Mirror that:
    // set CLOSED and fire onclose directly with an abnormal code, bypassing our
    // own close() (which the dock's own teardown uses and would look identical).
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code: 1006, reason: "" });
  }
}

let mockSockets: MockWebSocket[] = [];
function latestSocket(): MockWebSocket {
  const s = mockSockets[mockSockets.length - 1];
  if (!s) throw new Error("no WebSocket was constructed");
  return s;
}

function latestTerminal(): (typeof mockTerminals)[number] {
  const t = mockTerminals[mockTerminals.length - 1];
  if (!t) throw new Error("no Terminal was constructed");
  return t;
}

const descriptor: TerminalSessionDescriptor = {
  ideaId: "idea-1",
  ideaTitle: "Recipe Saver",
  ideaGithubUrl: null,
};

function mintResponse(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    ok: true,
    json: async () => ({
      sessionId: "sid-abc123",
      browserToken: "browser-token",
      bridgeToken: "bridge-token",
      expiresAt: Date.now() + 300_000,
      ...overrides,
    }),
  };
}

describe("useTerminalSession", () => {
  beforeEach(() => {
    // Card 6b2cb8ac: a recorded folder is only used when it was saved under
    // one of THIS Mac's names. The fixtures below record theirs under
    // "nicks-mac", so this browser knows that name (as if a session launched
    // from it had announced it).
    window.localStorage.setItem("vc:term:machines", JSON.stringify(["nicks-mac"]));
    mockSockets = [];
    mockTerminals.length = 0;
    toastError.mockClear();
    toastInfo.mockClear();
    toastSuccess.mockClear();
    vi.stubGlobal("WebSocket", MockWebSocket);
    vi.stubGlobal("fetch", vi.fn(async () => mintResponse()));
    // jsdom doesn't implement ResizeObserver. Every OTHER test in this file
    // never actually attaches a DOM node to containerRef (renderHook doesn't
    // render the consumer's <div ref={containerRef}/> for it), so the hook's
    // resize-observer effect (gated on `containerRef.current`) never used to
    // fire — the scrollback transfer tests below are the first to attach a
    // real container, so they're also the first to reach this code path.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function setup(expanded = true) {
    const requestExpand = vi.fn();
    const utils = renderHook(() =>
      useTerminalSession(descriptor, { enabled: true, expanded, requestExpand }),
    );
    return { ...utils, requestExpand };
  }

  it("starts idle with no pair and read-write input", () => {
    const { result } = setup();
    expect(result.current.state.status).toBe("idle");
    expect(result.current.pair).toBeNull();
    expect(result.current.readOnly).toBe(false);
    expect(result.current.inputEnabled).toBe(false); // not connected yet
  });

  it("connect() mints a session, opens the browser leg, and reaches connected on first byte", async () => {
    const { result, requestExpand } = setup();

    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });

    expect(requestExpand).toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/terminal/session",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ ideaId: "idea-1" }) }),
    );
    expect(result.current.pair).toEqual({
      sessionId: "sid-abc123",
      bridgeToken: "bridge-token",
      browserToken: "browser-token",
    });
    // buildRelayUrl shape: <base>/?session=<sid>&role=browser&token=<token>
    expect(latestSocket().url).toBe(
      "ws://127.0.0.1:8787/?session=sid-abc123&role=browser&token=browser-token",
    );

    act(() => latestSocket().simulateOpen());
    expect(result.current.state.status).toBe("waiting-to-pair");

    act(() => latestSocket().simulateBinaryMessage());
    expect(result.current.state.status).toBe("connected");
    expect(result.current.inputEnabled).toBe(true);
    // First successful byte marks this browser paired (install-first gate, #87).
    expect(window.localStorage.getItem("vibecodes:terminal:paired-v1")).toBe("1");
  });

  it("helperVersion starts null and picks up a bridge-version control frame (release-gate rework 2a)", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    expect(result.current.helperVersion).toBeNull();

    act(() => latestSocket().simulateOpen());
    act(() => {
      latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: "0.2.0" }) });
    });
    expect(result.current.helperVersion).toBe("0.2.0");

    // A malformed `v` must never regress a known-good value back to unknown.
    act(() => {
      latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: 123 }) });
    });
    expect(result.current.helperVersion).toBe("0.2.0");
  });

  describe("what an older helper leaves out (card ea6519ad)", () => {
    async function launchCodex(version: string, sessions: unknown[]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          String(url).includes("/session/list")
            ? { ok: true, json: async () => ({ sessions }) }
            : mintResponse({ isolate: true, permissionMode: "auto" }),
        ),
      );
      const utils = setup(); // no on-screen terminal needed: the notices are the hook's own state
      await act(async () => {
        await utils.result.current.actions.connect({ autoLaunch: true, agent: "codex" });
      });
      expect(utils.result.current.leftOutNotices).toEqual([]); // nothing claimed before the helper answers
      act(() => latestSocket().simulateOpen());
      act(() => {
        latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: version }) });
      });
      return utils;
    }
    const other = (machineLabel: string) => ({ sid: "other", ideaId: "idea-1", status: "active", machineLabel });

    it("says the folder is shared and auto mode was left out", async () => {
      const { result } = await launchCodex("0.4.19", [other("nicks-mac")]);
      await waitFor(() => expect(result.current.leftOutNotices).toHaveLength(2));
      expect(result.current.leftOutNotices?.[0]).toContain("give Codex its own copy");
      expect(result.current.leftOutNotices?.[1]).toContain("auto mode with Codex");
    });

    it("leaves the copy line out when the other session is on another Mac", async () => {
      const { result } = await launchCodex("0.4.19", [other("another-mac")]);
      await waitFor(() => expect(result.current.leftOutNotices).toHaveLength(1));
      expect(result.current.leftOutNotices?.[0]).toContain("auto mode with Codex");
    });

    it("says nothing to a helper that has the extras", async () => {
      const { result } = await launchCodex("0.4.20", [other("nicks-mac")]);
      expect(result.current.leftOutNotices).toEqual([]);
      expect(result.current.autoAccept).toBe(true);
    });

    it("shows no Auto mode badge when the helper is too old to pass it", async () => {
      const { result } = await launchCodex("0.4.19", []);
      expect(result.current.autoAccept).toBe(false);
    });

    it("drops the Auto mode badge when the bridge says the program can't do it", async () => {
      const { result } = await launchCodex("0.4.20", []);
      act(() => {
        latestSocket().onmessage?.({
          data: JSON.stringify({ t: "bridge-version", v: "0.4.20", dropped: ["auto"] }),
        });
      });
      expect(result.current.autoAccept).toBe(false);
    });

    it("keeps the badge when only something else was left out", async () => {
      const { result } = await launchCodex("0.4.20", []);
      act(() => {
        latestSocket().onmessage?.({
          data: JSON.stringify({ t: "bridge-version", v: "0.4.20", dropped: ["remote-control"] }),
        });
      });
      expect(result.current.autoAccept).toBe(true);
    });
  });

  // Card ea6519ad: an older app drops Antigravity's model and effort without a word.
  it.each([
    ["a new session with a chosen model", "0.4.19", {}, { model: "gemini-test", effort: "high" }, true],
    ["a new session on my machine's default", "0.4.19", {}, {}, false],
    ["resuming by id", "0.4.19", { resumeId: "11111111-2222-3333-4444-555555555555" }, { model: "gemini-test" }, false],
    ["resuming the last conversation", "0.4.19", { resume: true, cwd: "/Users/nick/projects/x" }, { model: "gemini-test" }, false],
    ["a current app", "0.4.20", {}, { model: "gemini-test", effort: "high" }, false],
  ])("Antigravity's model notice on %s", async (_name, version, parts, mint, said) => {
    // A launch from a card only fires on a paired desktop Mac.
    window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
      maxTouchPoints: 0,
    });
    vi.stubGlobal("fetch", vi.fn(async () => mintResponse(mint)));
    const { result } = setup();
    result.current.containerRef.current = document.createElement("div");
    await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
    await act(async () => {
      result.current.actions.launchFromBus({ ...parts, agent: "antigravity" });
    });
    await waitFor(() => expect(result.current.pair?.sessionId).toBe("sid-abc123"));
    await flushEffects();
    act(() => latestSocket().simulateOpen());
    act(() => {
      latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: version }) });
    });
    const line =
      "Your VibeCodes Mac app is too old to start Antigravity on the chosen model and effort, so this session is using Antigravity's own default.";
    if (said) expect(result.current.leftOutNotices).toContain(line);
    else expect(result.current.leftOutNotices).not.toContain(line);
    // Not a pass by default: the older app's other Antigravity line is showing.
    expect(result.current.leftOutNotices?.some((t) => t.includes("workflow tiers"))).toBe(version === "0.4.19");
  });

  // Card ea6519ad: the bridge never passes the auto flag on a resume.
  it.each([
    ["a fresh launch", {}, true],
    ["resuming by id", { resumeId: "11111111-2222-3333-4444-555555555555" }, false],
    ["resuming the last conversation", { resume: true }, false],
  ])("Auto mode badge on %s", async (_name, parts, badge) => {
    // A launch from a card only fires on a paired desktop Mac.
    window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
      maxTouchPoints: 0,
    });
    vi.stubGlobal("fetch", vi.fn(async () => mintResponse({ permissionMode: "auto" })));
    const { result } = setup();
    result.current.containerRef.current = document.createElement("div");
    await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
    await act(async () => {
      result.current.actions.launchFromBus({ ...parts, agent: "claude" });
    });
    await waitFor(() => expect(result.current.pair?.sessionId).toBe("sid-abc123"));
    await flushEffects();
    expect(result.current.autoAccept).toBe(badge);
  });

  it("a session-named message asks for the names again and never reaches the terminal (card e90cd22f)", async () => {
    const onSessionNamed = vi.fn();
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand: vi.fn(), onSessionNamed }),
    );
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().simulateBinaryMessage());
    const before = { status: result.current.state.status, written: mockTerminals.map((t) => t.written.length) };
    act(() => latestSocket().onmessage?.({ data: JSON.stringify({ t: "session-named" }) }));
    expect(onSessionNamed).toHaveBeenCalledTimes(1);
    expect(result.current.state.status).toBe(before.status);
    expect(mockTerminals.map((t) => t.written.length)).toEqual(before.written);
  });

  it("a resume carries the automatic name into the new session (card e90cd22f)", async () => {
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand: vi.fn(), autoName: "List sharing" }),
    );
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/terminal/session",
      expect.objectContaining({ body: JSON.stringify({ ideaId: "idea-1", autoName: "List sharing" }) }),
    );
  });

  it("helperVersion resets to null on a fresh connect() (a new mint may pair with a different bridge)", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    act(() => {
      latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: "0.2.0" }) });
    });
    expect(result.current.helperVersion).toBe("0.2.0");

    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    expect(result.current.helperVersion).toBeNull();
  });

  it("PATCHes the announced conv id onto the registry row, once per session (exact-conversation Resume, rework 5)", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockClear();

    const conv = "99999999-8888-7777-6666-555555555555";
    act(() => {
      latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", conv }) });
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/terminal/session/sid-abc123",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ claudeSessionId: conv }),
        }),
      );
    });

    // Re-announcing the SAME id on a later frame (e.g. a grace-window
    // reconnect) must not re-fire the PATCH — once-per-session, mirroring
    // the machine-identity guard.
    fetchMock.mockClear();
    act(() => {
      latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", conv }) });
    });
    expect(fetchMock).not.toHaveBeenCalledWith("/api/terminal/session/sid-abc123", expect.anything());
  });

  it("does not PATCH a malformed conv id (non-UUID) — never forwarded to the registry", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockClear();

    act(() => {
      latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", conv: "not-a-uuid" }) });
    });
    expect(fetchMock).not.toHaveBeenCalledWith("/api/terminal/session/sid-abc123", expect.anything());
  });

  it("read-only gates inputEnabled while connected, independent of status", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().simulateBinaryMessage());
    expect(result.current.inputEnabled).toBe(true);

    act(() => result.current.actions.setReadOnly(true));
    expect(result.current.readOnly).toBe(true);
    expect(result.current.inputEnabled).toBe(false);

    act(() => result.current.actions.setReadOnly(false));
    expect(result.current.inputEnabled).toBe(true);
  });

  it("end() closes the socket with a user-end reason and reaches session-ended", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().simulateBinaryMessage());

    const ws = latestSocket();
    const closeSpy = vi.spyOn(ws, "close");
    act(() => result.current.actions.end());

    expect(closeSpy).toHaveBeenCalledWith(1000, "user-end");
    expect(result.current.state.status).toBe("session-ended");
    expect(result.current.state.endedReason).toBe("user");
  });

  it("a mint failure dispatches session-mint-failed and toasts, without opening a socket", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: "boom" }) })),
    );
    const { result } = setup();

    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });

    expect(result.current.state.status).toBe("error");
    expect(result.current.state.errorKind).toBe("session-mint-failed");
    expect(result.current.pair).toBeNull();
    expect(toastError).toHaveBeenCalled();
    expect(mockSockets).toHaveLength(0);
  });

  it("forwards taskId/taskTitle on mint when provided (C1)", async () => {
    const fetchMock = vi.fn(async () => mintResponse());
    vi.stubGlobal("fetch", fetchMock);
    const requestExpand = vi.fn();
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, {
        enabled: true,
        expanded: true,
        requestExpand,
        taskId: "task-1",
        taskTitle: "Fix login",
      }),
    );
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/terminal/session",
      expect.objectContaining({
        body: JSON.stringify({ ideaId: "idea-1", taskId: "task-1", taskTitle: "Fix login" }),
      }),
    );
  });

  it("a 409 cap refusal shows the server's copy, fires the onCapExceeded callback, and never opens a socket", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 409,
        json: async () => ({
          error: "You already have 5 terminals running — end one to start another.",
          code: "cap_exceeded",
          cap: 5,
          active: [],
        }),
      })),
    );
    const onCapExceeded = vi.fn();
    const requestExpand = vi.fn();
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand, onCapExceeded }),
    );

    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });

    expect(result.current.state.status).toBe("error");
    // Ghost-sessions fix C: the cap refusal must reach the reducer's
    // errorKind (not just the toast) so the persistent pane can render
    // cap-specific copy instead of the generic "check your connection".
    expect(result.current.state.errorKind).toBe("cap-reached");
    // Card 695c2c54: the refusal body's own cap rides into state so the pane
    // renders the server's number, never a stale client default.
    expect(result.current.state.refusalCap).toBe(5);
    expect(mockSockets).toHaveLength(0);
    expect(toastError).toHaveBeenCalled();
    const [title, opts] = toastError.mock.calls[0];
    expect(title).toContain("You already have 5 terminals running");
    expect(opts?.action?.label).toBe("View my sessions");
    opts.action.onClick();
    expect(onCapExceeded).toHaveBeenCalled();
  });

  it("a 429 rate-limit refusal shows distinct copy with no action button and never mentions ending a session", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 429,
        json: async () => ({
          error: "You've started a lot of new sessions in the last few minutes, so this one has to wait.",
          code: "rate_limited",
        }),
      })),
    );
    const onCapExceeded = vi.fn();
    const requestExpand = vi.fn();
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand, onCapExceeded }),
    );

    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });

    expect(result.current.state.status).toBe("error");
    // Ending a session wouldn't be the right advice here, unlike the cap above.
    expect(result.current.state.errorKind).toBe("rate-limited");
    // This reply names no wait, so the tab picks its own.
    expect(result.current.state.retryAt).toBeGreaterThan(Date.now());
    expect(toastError).toHaveBeenCalledWith("You've started a lot of new sessions in the last few minutes, so this one has to wait.");
    expect(onCapExceeded).not.toHaveBeenCalled();
  });

  it("a 429 daily-relay-budget refusal (MITIGATION 3) shows distinct copy with no action button", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 429,
        json: async () => ({
          error:
            "Terminal relay is near its free daily capacity — existing sessions keep running; new sessions available after midnight UTC.",
          code: "daily_relay_budget",
        }),
      })),
    );
    const onCapExceeded = vi.fn();
    const requestExpand = vi.fn();
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand, onCapExceeded }),
    );

    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });

    expect(result.current.state.status).toBe("error");
    expect(mockSockets).toHaveLength(0);
    expect(toastError).toHaveBeenCalledWith(
      "Terminal relay is near its free daily capacity — existing sessions keep running; new sessions available after midnight UTC.",
    );
    expect(onCapExceeded).not.toHaveBeenCalled();
  });

  it("end() fire-and-forgets a POST to /api/terminal/session/end with the sid (C3 registry truth)", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/terminal/session/end") return { ok: true, json: async () => ({ results: [] }) };
      return mintResponse();
    });
    vi.stubGlobal("fetch", fetchMock);
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().simulateBinaryMessage());

    act(() => result.current.actions.end());

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/terminal/session/end",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ sid: "sid-abc123" }),
      }),
    );
  });

  it("an abnormal drop after a live stream reattaches within the grace window (same sid, no re-mint)", async () => {
    vi.useFakeTimers();
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().simulateBinaryMessage());
    expect(result.current.state.status).toBe("connected");

    act(() => latestSocket().simulateAbnormalDrop());
    expect(result.current.state.status).toBe("disconnected");
    expect(mockSockets).toHaveLength(1); // no reattach socket yet — backoff pending

    // First backoff attempt fires at ~1000ms + up to 250ms jitter.
    await act(async () => {
      vi.advanceTimersByTime(1300);
    });
    expect(mockSockets).toHaveLength(2);
    expect(latestSocket().url).toContain("session=sid-abc123");
    expect(latestSocket().url).toContain("token=browser-token"); // retained token, no re-mint
    expect(global.fetch).toHaveBeenCalledTimes(1); // still just the original mint

    act(() => latestSocket().simulateBinaryMessage());
    expect(result.current.state.status).toBe("connected");
  });

  it("reconnect-exhausted (grace window spent) ends the session honestly, not as an error", async () => {
    vi.useFakeTimers();
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().simulateBinaryMessage());
    act(() => latestSocket().simulateAbnormalDrop());

    // Exhaust the 90s grace window; the reconnect loop keeps reattaching (each new
    // socket immediately drops again) until the deadline passes. Backoff is capped
    // at 8s/attempt, so ~12 attempts comfortably clears the 90s window.
    await act(async () => {
      for (let i = 0; i < 16 && result.current.state.status !== "session-ended"; i++) {
        vi.advanceTimersByTime(12_000);
        const ws = mockSockets[mockSockets.length - 1];
        if (ws.readyState !== MockWebSocket.CLOSED) ws.simulateAbnormalDrop();
      }
    });

    expect(result.current.state.status).toBe("session-ended");
    expect(result.current.state.endedReason).toBe("reconnect-failed");
    // Bug fix (regression backfill): the app must tell the server this session
    // is over the moment IT concludes that, rather than only relying on the
    // relay's own best-effort grace-alarm notification — otherwise "My
    // sessions" / the chooser can show nothing for a session that has, from
    // here, unambiguously ended.
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/terminal/session/end",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ sid: "sid-abc123" }) }),
    );
  });

  it("a reconnect refused (BAD_TOKEN) well past the calm threshold ends honestly AND tells the server", async () => {
    vi.useFakeTimers();
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().simulateBinaryMessage());
    act(() => latestSocket().simulateAbnormalDrop());

    // Burn well past BAD_TOKEN_CALM_THRESHOLD_MS (20s) via a few reconnect
    // attempts, each dropping abnormally (once actually opened) so the loop
    // keeps retrying.
    await act(async () => {
      for (let i = 0; i < 3; i++) {
        vi.advanceTimersByTime(9_000);
        const ws = mockSockets[mockSockets.length - 1];
        if (ws.readyState !== MockWebSocket.CLOSED) ws.simulateAbnormalDrop();
      }
    });

    // Let the NEXT scheduled reconnect attempt actually open a fresh socket —
    // THIS is the one the relay refuses outright (the exact case ghost-sessions
    // fix A/B target: grace window already expired server-side).
    const beforeRefusal = mockSockets.length;
    await act(async () => {
      vi.advanceTimersByTime(9_000);
    });
    expect(mockSockets.length).toBeGreaterThan(beforeRefusal);
    await act(async () => {
      mockSockets[mockSockets.length - 1].close(4006, "invalid, tampered, or expired session token");
    });

    expect(result.current.state.status).toBe("session-ended");
    expect(result.current.state.endedReason).toBe("reconnect-failed");
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/terminal/session/end",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ sid: "sid-abc123" }) }),
    );
  });

  // Card e5a062a3: "Reconnect now" pressed after this tab's own 90 s grace
  // window has lapsed — while the session is still running on the machine
  // (the reconnect socket opened but never closed, so the retry loop that
  // would have ended it never ran; a sleeping Mac or a throttled tab does the
  // same). It used to call connect({autoLaunch:true}) and mint a brand-new
  // session beside the live one. It must ask the reattach route about the
  // SAME session instead, and never mint.
  describe("Reconnect now after the grace window is spent (card e5a062a3)", () => {
    const REATTACH = "/api/terminal/session/reattach";
    const MINT = "/api/terminal/session";

    function fetchCallsTo(url: string): number {
      return vi.mocked(global.fetch).mock.calls.filter(([u]) => u === url).length;
    }

    // Live session, dropped, retry socket opened but silent (no output, no
    // close), then the clock runs well past the grace window with no timer
    // firing — exactly the window-lapsed-but-still-live case.
    async function reachSpentWindowWithLiveSession() {
      vi.useFakeTimers();
      const utils = setup();
      const { result } = utils;
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      act(() => latestSocket().simulateAbnormalDrop());
      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      expect(mockSockets).toHaveLength(2);
      act(() => latestSocket().simulateOpen());
      expect(result.current.state.status).toBe("disconnected");
      vi.setSystemTime(Date.now() + RECONNECT_GRACE_MS + 5_000);
      return utils;
    }

    it("window spent but session live → reattaches the SAME session with fresh tokens, never mints", async () => {
      const { result } = await reachSpentWindowWithLiveSession();
      vi.mocked(global.fetch).mockImplementation(async (url) =>
        url === REATTACH
          ? ({
              ok: true,
              json: async () => ({
                sessionId: "sid-abc123",
                browserToken: "fresh-browser-token",
                bridgeToken: "fresh-bridge-token",
                helperToken: "fresh-helper-token",
                cwd: "/Users/nick/project",
                claudeSessionId: null,
              }),
            } as unknown as Response)
          : (mintResponse() as unknown as Response),
      );

      await act(async () => {
        result.current.actions.reconnectNow();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(global.fetch).toHaveBeenCalledWith(
        REATTACH,
        expect.objectContaining({ method: "POST", body: JSON.stringify({ sid: "sid-abc123" }) }),
      );
      expect(fetchCallsTo(MINT)).toBe(1); // just the original mint — no new session
      expect(mockSockets).toHaveLength(3);
      expect(latestSocket().url).toContain("session=sid-abc123");
      expect(latestSocket().url).toContain("token=fresh-browser-token");
      expect(result.current.pair?.sessionId).toBe("sid-abc123");
      expect(result.current.state.sessionId).toBe("sid-abc123");

      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");
    });

    it("session genuinely ended (reattach route 409) → the existing ended panel, never a silent mint", async () => {
      const { result } = await reachSpentWindowWithLiveSession();
      vi.mocked(global.fetch).mockImplementation(async (url) =>
        url === REATTACH
          ? ({
              ok: false,
              status: 409,
              json: async () => ({ error: "This session has ended — start a new one or resume it.", code: "reattach_ended" }),
            } as unknown as Response)
          : (mintResponse() as unknown as Response),
      );

      await act(async () => {
        result.current.actions.reconnectNow();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(result.current.state.status).toBe("session-ended");
      expect(result.current.state.endedReason).toBe("reconnect-failed");
      expect(fetchCallsTo(MINT)).toBe(1);
      expect(mockSockets).toHaveLength(2); // no new socket either
    });

    it("unknown session (reattach route 404) → ended panel, no mint", async () => {
      const { result } = await reachSpentWindowWithLiveSession();
      vi.mocked(global.fetch).mockImplementation(async (url) =>
        url === REATTACH
          ? ({ ok: false, status: 404, json: async () => ({ error: "Session not found" }) } as unknown as Response)
          : (mintResponse() as unknown as Response),
      );
      await act(async () => {
        result.current.actions.reconnectNow();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(result.current.state.status).toBe("session-ended");
      expect(fetchCallsTo(MINT)).toBe(1);
    });

    it("reattach request fails (network) → toast, keeps retrying the SAME session with the retained token, no mint", async () => {
      const { result } = await reachSpentWindowWithLiveSession();
      vi.mocked(global.fetch).mockImplementation(async (url) => {
        if (url === REATTACH) throw new TypeError("Failed to fetch");
        return mintResponse() as unknown as Response;
      });

      await act(async () => {
        result.current.actions.reconnectNow();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(toastError).toHaveBeenCalled();
      expect(fetchCallsTo(MINT)).toBe(1);
      expect(mockSockets).toHaveLength(3);
      expect(latestSocket().url).toContain("session=sid-abc123");
      expect(latestSocket().url).toContain("token=browser-token");
      expect(result.current.state.status).toBe("disconnected");
      act(() => latestSocket().simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");
    });

    // Verify-step gaps (Sentinel): a server hiccup is not "ended", and a
    // double-click can't mint or leave two live legs.
    it("reattach route 5xx → toast, keeps retrying the SAME session, not the ended panel, no mint", async () => {
      const { result } = await reachSpentWindowWithLiveSession();
      vi.mocked(global.fetch).mockImplementation(async (url) =>
        url === REATTACH
          ? ({ ok: false, status: 500, json: async () => ({ error: "Couldn't look up that session" }) } as unknown as Response)
          : (mintResponse() as unknown as Response),
      );
      await act(async () => {
        result.current.actions.reconnectNow();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(toastError).toHaveBeenCalled();
      expect(result.current.state.status).not.toBe("session-ended");
      expect(fetchCallsTo(MINT)).toBe(1);
      expect(mockSockets).toHaveLength(3);
      expect(latestSocket().url).toContain("session=sid-abc123");
      expect(latestSocket().url).toContain("token=browser-token");
    });

    it("double-clicking Reconnect now never mints and ends on ONE live leg of the same session", async () => {
      const { result } = await reachSpentWindowWithLiveSession();
      vi.mocked(global.fetch).mockImplementation(async (url) =>
        url === REATTACH
          ? ({
              ok: true,
              json: async () => ({
                sessionId: "sid-abc123",
                browserToken: "fresh-browser-token",
                bridgeToken: "fresh-bridge-token",
                helperToken: "fresh-helper-token",
                cwd: null,
                claudeSessionId: null,
              }),
            } as unknown as Response)
          : (mintResponse() as unknown as Response),
      );
      await act(async () => {
        result.current.actions.reconnectNow();
        result.current.actions.reconnectNow();
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });
      expect(fetchCallsTo(MINT)).toBe(1);
      expect(fetchCallsTo(REATTACH)).toBeLessThanOrEqual(2);
      const live = latestSocket();
      expect(live.url).toContain("session=sid-abc123");
      // Every earlier leg is closed and can't drive the tab.
      expect(live.url).toContain("token=fresh-browser-token");
      const earlier = mockSockets.slice(0, -1);
      for (const s of earlier) expect(s.readyState).toBe(MockWebSocket.CLOSED);
      act(() => live.simulateOpen());
      act(() => live.simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");
      // A late preempt close from any earlier leg can't drive the tab.
      for (const s of earlier) act(() => s.onclose?.({ code: 4001, reason: "preempted" } as CloseEvent));
      expect(result.current.state.status).toBe("connected");
    });
  });

  // Card 3746b312 ("froze — couldn't type"): "Reconnect now" pressed while
  // the auto-retry socket was still opening left BOTH sockets wired. The
  // relay then preempted the older one (4001), whose close flipped the tab to
  // the "taken over" error and nulled the live socket ref — while the newer
  // socket kept streaming output. Output showed; keystrokes went nowhere.
  // Card f4be2981: with a helper at 0.3.34+ the Mac may be away for hours, so the
  // browser must never give up on a clock; older helpers keep the 90s window.
  describe("long-hold sessions (card f4be2981)", () => {
    async function connected(helperVersion: string) {
      vi.useFakeTimers();
      const { result } = setup();
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: helperVersion }) }));
      act(() => latestSocket().simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");
      return result;
    }
    async function dropRepeatedly(result: { current: { state: { status: string } } }, rounds: number) {
      await act(async () => {
        for (let i = 0; i < rounds && result.current.state.status !== "session-ended"; i++) {
          vi.advanceTimersByTime(12_000);
          const ws = mockSockets[mockSockets.length - 1];
          if (ws.readyState !== MockWebSocket.CLOSED) ws.simulateAbnormalDrop();
        }
      });
    }

    it("(a) 0.3.34: no reconnect-exhausted after the 90s window, nor after an 8h clock jump", async () => {
      const result = await connected("0.3.34");
      act(() => latestSocket().simulateAbnormalDrop());
      await dropRepeatedly(result, 16); // well past RECONNECT_GRACE_MS
      expect(result.current.state.status).toBe("disconnected");
      act(() => {
        vi.setSystemTime(Date.now() + 8 * 3600 * 1000); // the Mac slept for 8 hours
      });
      await dropRepeatedly(result, 4);
      expect(result.current.state.status).toBe("disconnected");
      expect(result.current.state.endedReason).toBeNull();
    });

    it("(a) 0.3.33: the 90s window still ends it", async () => {
      const result = await connected("0.3.33");
      act(() => latestSocket().simulateAbnormalDrop());
      await dropRepeatedly(result, 16);
      expect(result.current.state.status).toBe("session-ended");
      expect(result.current.state.endedReason).toBe("reconnect-failed");
    });

    it("(b) 0.3.34: peer-degraded does not end the session after 90s", async () => {
      const result = await connected("0.3.34");
      act(() => latestSocket().onmessage?.({ data: JSON.stringify({ t: "peer-degraded" }) }));
      expect(result.current.peerDegraded).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
      expect(result.current.state.status).toBe("connected");
      expect(result.current.peerDegraded).toBe(true);
    });

    it("(b) 0.3.33: peer-degraded still ends it after the 90s window", async () => {
      const result = await connected("0.3.33");
      act(() => latestSocket().onmessage?.({ data: JSON.stringify({ t: "peer-degraded" }) }));
      await act(async () => {
        vi.advanceTimersByTime(95_000);
      });
      expect(result.current.state.status).toBe("session-ended");
    });

    it("(c) the tab becoming visible while disconnected reattaches at once and resets the backoff", async () => {
      const result = await connected("0.3.34");
      act(() => latestSocket().simulateAbnormalDrop());
      // Raise the backoff: a few failed attempts push the next delay well past 1s.
      await dropRepeatedly(result, 3);
      const before = mockSockets.length;
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(mockSockets.length).toBe(before + 1); // no waiting for the backoff timer
      // Backoff reset: after this attempt drops, the next try is ~1s away.
      act(() => latestSocket().simulateAbnormalDrop());
      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      expect(mockSockets.length).toBe(before + 2);
    });

    it("(c) the network coming back while disconnected reattaches at once", async () => {
      const result = await connected("0.3.34");
      act(() => latestSocket().simulateAbnormalDrop());
      await dropRepeatedly(result, 3);
      const before = mockSockets.length;
      await act(async () => {
        window.dispatchEvent(new Event("online"));
      });
      expect(mockSockets.length).toBe(before + 1);
    });

    it("(c) a clock jump (the Mac slept) while disconnected reattaches at once", async () => {
      const result = await connected("0.3.34");
      act(() => latestSocket().simulateAbnormalDrop());
      await dropRepeatedly(result, 3);
      const before = mockSockets.length;
      await act(async () => {
        vi.setSystemTime(Date.now() + 10 * 60 * 1000);
        vi.advanceTimersByTime(5_000);
      });
      expect(mockSockets.length).toBeGreaterThan(before);
    });
  });

  describe("typeLine (card 688)", () => {
    async function connectedTab() {
      const utils = setup();
      const { result } = utils;
      result.current.containerRef.current = document.createElement("div");
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0), { timeout: 5000 });
      const ws = latestSocket();
      act(() => ws.simulateOpen());
      act(() => ws.simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");
      return { ...utils, ws };
    }
    const decoded = (ws: MockWebSocket) =>
      ws.sent.filter((d): d is Uint8Array => ArrayBuffer.isView(d)).map((b) => new TextDecoder().decode(b));

    it("returns false and sends nothing before the tab is connected", () => {
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: false, expanded: false, requestExpand: vi.fn() }),
      );
      expect(result.current.actions.typeLine("hello")).toBe(false);
    });

    it("sends the line, then Enter a moment later, when connected", async () => {
      const { result, ws } = await connectedTab();
      vi.useFakeTimers();
      try {
        expect(result.current.actions.typeLine("Carry on.")).toBe(true);
        expect(decoded(ws)).toContain("Carry on.");
        expect(decoded(ws)).not.toContain("\r");
        act(() => {
          vi.advanceTimersByTime(200);
        });
        expect(decoded(ws)).toContain("\r");
      } finally {
        vi.useRealTimers();
      }
    });

    it("sends nothing while the tab is read-only", async () => {
      const { result, ws } = await connectedTab();
      act(() => result.current.actions.setReadOnly(true));
      const before = decoded(ws).length;
      expect(result.current.actions.typeLine("Carry on.")).toBe(false);
      expect(decoded(ws).length).toBe(before);
    });
  });

  describe("stale sockets can't freeze the tab (card 3746b312)", () => {
    function typedBytes(ws: MockWebSocket): string[] {
      // ArrayBuffer.isView, not instanceof: TextEncoder's bytes can come from another realm under jsdom.
      return ws.sent
        .filter((d): d is Uint8Array => ArrayBuffer.isView(d))
        .map((b) => new TextDecoder().decode(b));
    }

    async function liveThenDroppedWithRetryOpening() {
      const utils = setup();
      const { result } = utils;
      result.current.containerRef.current = document.createElement("div");
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      const s1 = latestSocket();
      act(() => s1.simulateOpen());
      act(() => s1.simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");
      vi.useFakeTimers();
      act(() => s1.simulateAbnormalDrop());
      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      const s2 = latestSocket(); // the auto-retry's reattach, still opening
      expect(s2).not.toBe(s1);
      return { ...utils, s2 };
    }

    it("Reconnect now retires the still-opening retry socket instead of leaving it wired", async () => {
      const { result, s2 } = await liveThenDroppedWithRetryOpening();
      act(() => result.current.actions.reconnectNow());
      const s3 = latestSocket();
      expect(s3).not.toBe(s2);
      expect(s2.onclose).toBeNull();
      expect(s2.onmessage).toBeNull();
      expect(s2.readyState).toBe(MockWebSocket.CLOSED);
    });

    it("a late close/message from a superseded socket can't flip the tab or swallow typing", async () => {
      const { result, s2 } = await liveThenDroppedWithRetryOpening();
      // Keep s2's handlers as the relay would still hold them, to exercise the
      // per-handler guard independently of the retire step.
      const staleOnClose = s2.onclose!;
      const staleOnMessage = s2.onmessage!;
      act(() => result.current.actions.reconnectNow());
      const s3 = latestSocket();
      act(() => s3.simulateOpen());
      act(() => s3.simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");

      // The relay preempts the older same-owner leg.
      act(() => staleOnClose({ code: 4001, reason: "preempted" }));
      act(() => staleOnMessage({ data: new Uint8Array([9]).buffer }));
      expect(result.current.state.status).toBe("connected");
      expect(result.current.state.errorKind).toBeNull();

      // Typing still reaches the live socket.
      act(() => latestTerminal().dataCb?.("ls\r"));
      expect(typedBytes(s3)).toEqual(["ls\r"]);
    });

    it("repeated Reconnect presses never end on the 'taken over' error and typing keeps working", async () => {
      const { result } = await liveThenDroppedWithRetryOpening();
      for (let i = 0; i < 3; i++) {
        const prev = latestSocket();
        act(() => result.current.actions.reconnectNow());
        const next = latestSocket();
        expect(next).not.toBe(prev);
        act(() => next.simulateOpen());
        act(() => next.simulateBinaryMessage());
        // The relay preempting the previous leg is a no-op for this tab.
        act(() => prev.close(4001, "preempted"));
        expect(result.current.state.status).toBe("connected");
      }
      act(() => latestTerminal().dataCb?.("y"));
      expect(typedBytes(latestSocket())).toEqual(["y"]);
    });

    // Verify-step gap (Sentinel): the stale-socket guard must not swallow a
    // GENUINE takeover — another tab preempting this tab's CURRENT socket
    // still lands on the existing "taken over" (duplicate) state.
    it("a genuine takeover of the CURRENT socket still shows the 'taken over' state", async () => {
      const { result } = await liveThenDroppedWithRetryOpening();
      act(() => result.current.actions.reconnectNow());
      const s3 = latestSocket();
      act(() => s3.simulateOpen());
      act(() => s3.simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");
      act(() => s3.close(4001, ""));
      expect(result.current.state.status).toBe("error");
      expect(result.current.state.errorKind).toBe("duplicate");
      expect(result.current.state.closeCode).toBe(4001);
    });
  });

  // Card e5a062a3 (cause B): the relay replays nothing on reattach, and a
  // same-size resize changes nothing on the machine, so an idle agent left
  // the reconnected tab blank. On a RE-attach the hook narrows the width by
  // one column and then restores it, so the agent repaints.
  describe("redraw nudge after a reattach (card e5a062a3)", () => {
    function resizeFrames(ws: MockWebSocket): string[] {
      return ws.sent.filter((d): d is string => typeof d === "string" && d.includes('"type":"resize"'));
    }

    it("a fresh launch sends one plain resize — no nudge", async () => {
      const { result } = setup();
      result.current.containerRef.current = document.createElement("div");
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      await new Promise((r) => setTimeout(r, 150));
      expect(resizeFrames(latestSocket())).toEqual(['{"type":"resize","cols":80,"rows":24}']);
    });

    it("reconnecting to a live session narrows by one column, then restores the real size", async () => {
      const { result } = setup();
      result.current.containerRef.current = document.createElement("div");
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      act(() => latestSocket().simulateAbnormalDrop());
      expect(result.current.state.status).toBe("disconnected");

      // "Reconnect now" inside the window → same-sid reopen.
      act(() => result.current.actions.reconnectNow());
      const ws = latestSocket();
      act(() => ws.simulateOpen());
      act(() => ws.simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");

      expect(resizeFrames(ws)[0]).toBe('{"type":"resize","cols":79,"rows":24}');
      await waitFor(() =>
        expect(resizeFrames(ws)).toEqual([
          '{"type":"resize","cols":79,"rows":24}',
          '{"type":"resize","cols":80,"rows":24}',
        ]),
      );
    });

    it("the bridge coming back while connected (peer-reattached) also nudges", async () => {
      const { result } = setup();
      result.current.containerRef.current = document.createElement("div");
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      const ws = latestSocket();
      act(() => ws.simulateOpen());
      act(() => ws.simulateBinaryMessage());
      const before = resizeFrames(ws).length;
      act(() => {
        ws.onmessage?.({ data: JSON.stringify({ t: "peer-reattached" }) });
      });
      await waitFor(() =>
        expect(resizeFrames(ws).slice(before)).toEqual([
          '{"type":"resize","cols":79,"rows":24}',
          '{"type":"resize","cols":80,"rows":24}',
        ]),
      );
    });
  });

  // Multi-session stage 2: `autoConnectWhenExpanded` stops a freshly-minted tab
  // (mounted with `expanded` already true, delivering its own explicit launch in
  // the same tick) from ALSO tripping the paired-auto-connect effect and minting
  // a second, orphaned session. Requires a "supported" platform + a pre-paired
  // browser, so these two stub navigator to a Mac UA.
  describe("autoConnectWhenExpanded", () => {
    const macUserAgent =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

    beforeEach(() => {
      vi.stubGlobal("navigator", { userAgent: macUserAgent, maxTouchPoints: 0 });
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
    });

    it("auto-connects a paired, expanded, idle instance by default (unchanged P1 behaviour)", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand }),
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(global.fetch).toHaveBeenCalled();
      expect(result.current.state.status).not.toBe("idle");
    });

    // Also the hook-level half of the last-tab-close auto-relaunch fix
    // (terminal-dock.tsx's `createPristineEntry`/`SessionEntry
    // .autoConnectSuppressed`): the hook itself doesn't know or care WHY
    // `autoConnectWhenExpanded` is false — a freshly-minted tab and a
    // just-ended-my-last-session pristine entry both route through this same
    // guard, so this generic case is the coverage for both.
    it("does NOT auto-connect when autoConnectWhenExpanded is false (a freshly-minted tab)", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
        }),
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(global.fetch).not.toHaveBeenCalled();
      expect(result.current.state.status).toBe("idle");
    });
  });

  async function flushEffects() {
    await act(async () => {
      await Promise.resolve();
    });
  }

  // Multi-session stage 4 (D1/D2, popout-channel.ts): the popped-out window's
  // whole entry point — attach to an ALREADY-MINTED session with no mint, no
  // deep link, no install-first gate.
  describe("attachExisting", () => {
    it("attaches directly to the transferred sid/browserToken — no mint, no deep link", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );

      await flushEffects();

      // No mint round-trip at all — the whole point of attaching.
      expect(global.fetch).not.toHaveBeenCalled();
      expect(result.current.state.status).toBe("connecting");
      expect(result.current.pair).toEqual({
        sessionId: "sid-popped",
        browserToken: "popped-browser-token",
      });
      expect(latestSocket().url).toBe(
        "ws://127.0.0.1:8787/?session=sid-popped&role=browser&token=popped-browser-token",
      );

      act(() => latestSocket().simulateOpen());
      expect(result.current.state.status).toBe("waiting-to-pair");

      act(() => latestSocket().simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");
      expect(result.current.inputEnabled).toBe(true);
    });

    // Nick, 1 Jan 2027: of two open sessions, only the busy one came back after a
    // hard refresh; the one quiet for over a minute was left out.
    describe("the page going away", () => {
      const attached = async () => {
        sessionStorage.clear();
        renderHook(() =>
          useTerminalSession(descriptor, {
            enabled: true,
            expanded: true,
            requestExpand: vi.fn(),
            autoConnectWhenExpanded: false,
            attachExisting: { sessionId: "sid-quiet", browserToken: "t" },
          }),
        );
        await flushEffects();
        act(() => latestSocket().simulateOpen());
        act(() => latestSocket().simulateBinaryMessage());
      };
      const leaveTenMinutesLater = () => {
        const now = Date.now() + 10 * 60_000;
        const spy = vi.spyOn(Date, "now").mockReturnValue(now);
        window.dispatchEvent(new Event("pagehide"));
        spy.mockRestore();
        return now;
      };

      it("records a session that has printed nothing for ten minutes as still open here", async () => {
        await attached();
        window.dispatchEvent(new Event("pagehide")); // saves everything printed so far
        const now = leaveTenMinutesLater();
        expect(readTabSessionInfos()).toEqual([{ sid: "sid-quiet", savedAt: now }]);
      });

      it("records a session whose link had dropped", async () => {
        await attached();
        act(() => latestSocket().simulateAbnormalDrop());
        const now = leaveTenMinutesLater();
        expect(readTabSessionInfos()).toEqual([{ sid: "sid-quiet", savedAt: now }]);
      });

      it("does not claim a session another window took over", async () => {
        await attached();
        act(() => latestSocket().close(4001, "preempted by a newer browser leg"));
        const now = leaveTenMinutesLater();
        expect(readTabSessionInfos().some((i) => i.savedAt === now)).toBe(false);
      });
    });

    it("reports the relay's 4001 preempted close via closeCode, distinct from every other close", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );
      await flushEffects();
      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");

      // The relay's DUP_BROWSER close — a "Bring back to dock" reattach
      // preempted THIS window's leg.
      act(() => latestSocket().close(4001, ""));
      expect(result.current.state.status).toBe("error");
      expect(result.current.state.errorKind).toBe("duplicate");
      expect(result.current.state.closeCode).toBe(4001);
    });

    // Card cbe60db5 rework 6: the SAME 4001 close, but with the relay's
    // same-owner PREEMPTION reason — the embedded dock's discriminator
    // (isSameOwnerPreemptedClose) needs this to render the calm "taken over"
    // state instead of the generic duplicate-session error (see
    // terminal-session-view.tsx / connection.ts for where it's consumed).
    it("carries the relay's preempted close REASON through onclose, not just the code", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );
      await flushEffects();
      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");

      act(() => latestSocket().close(4001, "preempted"));
      expect(result.current.state.status).toBe("error");
      expect(result.current.state.closeCode).toBe(4001);
      expect(result.current.state.closeReason).toBe("preempted");
      expect(isSameOwnerPreemptedClose(result.current.state.closeCode, result.current.state.closeReason)).toBe(true);
    });

    it("only attaches once per distinct transferred sessionId — a stable object on a later render is a no-op", async () => {
      const requestExpand = vi.fn();
      const attachExisting = { sessionId: "sid-popped", browserToken: "popped-browser-token" };
      const { rerender } = renderHook(
        (props: { attachExisting: typeof attachExisting | null }) =>
          useTerminalSession(descriptor, {
            enabled: true,
            expanded: true,
            requestExpand,
            autoConnectWhenExpanded: false,
            attachExisting: props.attachExisting,
          }),
        { initialProps: { attachExisting } },
      );
      await flushEffects();
      expect(mockSockets).toHaveLength(1);

      rerender({ attachExisting: { ...attachExisting } }); // same sessionId, new object identity
      await flushEffects();
      expect(mockSockets).toHaveLength(1); // no second socket opened
    });

    // Card cbe60db5-followup / reconnect-relaunch fix: every OTHER test above
    // mounts the hook with `attachExisting` already populated in
    // `initialProps` — that's the popped-out window's shape (a fresh
    // component instance whose payload arrives async but before this
    // effect's first run), not the dock's own "My sessions"/chooser Reconnect
    // shape. There, the SAME already-mounted tab slot gets its `attach` field
    // set on a LATER render (terminal-dock.tsx's pristine-slot-reuse,
    // `performReattach` around lines 781-796) — `attachExisting` starts out
    // `null`/absent and flips to a real pair well after mount. This test
    // exercises THAT transition directly, confirming the effect still fires
    // (and the watchdog still arms) rather than assuming the dedupe test
    // above already covers it.
    it("attaches when attachExisting flips from null to populated on a LATER render (the real pristine-slot-reuse transition, not an already-populated mount)", async () => {
      vi.useFakeTimers();
      const requestExpand = vi.fn();
      const { result, rerender } = renderHook(
        (props: { attachExisting: AttachExistingPair | null }) =>
          useTerminalSession(descriptor, {
            enabled: true,
            expanded: true,
            requestExpand,
            autoConnectWhenExpanded: false,
            attachExisting: props.attachExisting,
          }),
        { initialProps: { attachExisting: null as AttachExistingPair | null } },
      );

      // Mounted with nothing to attach to yet — an idle pristine slot.
      await act(async () => {
        await Promise.resolve();
      });
      expect(result.current.state.status).toBe("idle");
      expect(mockSockets).toHaveLength(0);

      // The dock reuses THIS SAME slot for a reattach — attachExisting flips
      // null → populated on a later render of the SAME hook instance.
      rerender({ attachExisting: { sessionId: "sid-late", browserToken: "late-browser-token" } });
      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.state.status).toBe("connecting");
      expect(result.current.pair).toEqual({ sessionId: "sid-late", browserToken: "late-browser-token" });
      expect(mockSockets).toHaveLength(1);
      expect(latestSocket().url).toBe(
        "ws://127.0.0.1:8787/?session=sid-late&role=browser&token=late-browser-token",
      );

      act(() => latestSocket().simulateOpen());
      expect(result.current.state.status).toBe("waiting-to-pair");

      // The watchdog must still arm for this transition, exactly like the
      // already-mounted-populated case (see the "pairing watchdog" describe
      // below) — a bridge that never shows up still surfaces pairingTimedOut.
      await act(async () => {
        vi.advanceTimersByTime(RECONNECT_GRACE_MS + 1000);
      });
      expect(result.current.pairingTimedOut).toBe(true);
    });

    // Reconnect-relaunch fix (the bug this file's suite name references): a
    // reattach whose pair carries a bridgeToken (the reattach route now
    // mints one — /api/terminal/session/reattach) means a real Reconnect,
    // not a popped-out window's hand-off. attachToExisting must fire the
    // SAME vibecodes:// deep link connect({autoLaunch:true}) fires for a
    // fresh mint, or the local helper (which auto-quits when idle) never
    // gets told to come back and the session waits forever.
    it("fires the vibecodes:// deep link when the attach pair carries a bridgeToken (Reconnect actually relaunches the helper)", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: {
            sessionId: "sid-reconnect",
            browserToken: "reconnect-browser-token",
            bridgeToken: "reconnect-bridge-token",
            helperToken: "reconnect-helper-token",
          },
        }),
      );
      // Squashed-reattach fix (task 6ac2cd44): the deep link is now deferred
      // until xterm has actually mounted (see the "squashed-reattach fix"
      // describe block below for the fresh-mount-race coverage) — mount a
      // real container so the mocked xterm import resolves and the fire
      // actually happens, matching production (the container is ALWAYS
      // present; only xterm's async import is what's racing).
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await flushEffects();

      // openLaunchLinkAndArmTimeout only sets "opening" once a link actually
      // fired — this is the observable proof fireLaunchDeepLink ran.
      expect(result.current.launchPhase).toBe("opening");
      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src.startsWith("vibecodes://launch?")).toBe(true);
      expect(src).toContain("session=sid-reconnect");
      expect(src).toContain(`token=${encodeURIComponent("reconnect-bridge-token")}`);
      expect(src).toContain(`helperToken=${encodeURIComponent("reconnect-helper-token")}`);
      // The browser leg still opens normally alongside the deep link.
      expect(mockSockets).toHaveLength(1);
    });

    // Launch-link size fix (board task d40ce211): `helperToken` (~283 chars,
    // the single biggest avoidable contributor to launch links overflowing
    // their 2048-char cap) is omitted ONLY when the caller's last helper-
    // status check was recently (<30s) confirmed connected — see
    // shouldSkipHelperToken (src/lib/terminal/helper-row.ts). Every other
    // reading (stale, disconnected, unknown) must keep sending it exactly as
    // before this fix, no behaviour change. Reuses the fixture immediately
    // above, varying only `lastHelperStatus`.
    describe("launch-link size fix — omitting helperToken (board task d40ce211)", () => {
      const attachExisting = {
        sessionId: "sid-reconnect",
        browserToken: "reconnect-browser-token",
        bridgeToken: "reconnect-bridge-token",
        helperToken: "reconnect-helper-token",
      };

      async function fireAndGetSrc(lastHelperStatus: { connected: boolean; checkedAt: number } | null) {
        const requestExpand = vi.fn();
        const { result } = renderHook(() =>
          useTerminalSession(descriptor, {
            enabled: true,
            expanded: true,
            requestExpand,
            autoConnectWhenExpanded: false,
            attachExisting,
            lastHelperStatus,
          }),
        );
        mountContainer(result);
        await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
        await flushEffects();
        expect(result.current.launchPhase).toBe("opening");
        const iframes = document.querySelectorAll("iframe");
        expect(iframes).toHaveLength(1);
        return iframes[0].getAttribute("src") ?? "";
      }

      it("omits helperToken when the status is connected and fresh (<30s)", async () => {
        const src = await fireAndGetSrc({ connected: true, checkedAt: Date.now() - 5_000 });
        expect(src).not.toContain("helperToken=");
      });

      it("includes helperToken when the status is connected but stale (>=30s)", async () => {
        const src = await fireAndGetSrc({ connected: true, checkedAt: Date.now() - 45_000 });
        expect(src).toContain(`helperToken=${encodeURIComponent("reconnect-helper-token")}`);
      });

      it("includes helperToken when the status is disconnected", async () => {
        const src = await fireAndGetSrc({ connected: false, checkedAt: Date.now() });
        expect(src).toContain(`helperToken=${encodeURIComponent("reconnect-helper-token")}`);
      });

      it("includes helperToken when the status is unknown (lastHelperStatus omitted)", async () => {
        const src = await fireAndGetSrc(null);
        expect(src).toContain(`helperToken=${encodeURIComponent("reconnect-helper-token")}`);
      });
    });

    // URGENT reattach fix (task 27d19c68, 2026-08-17 incident): Nick hit this
    // TWICE live — a hard refresh, then a cross-tab Reconnect, both reattached
    // successfully and then <1s later replaced the live conversation with an
    // empty boot screen. Root cause: fireLaunchDeepLink used to decide
    // resume-vs-fresh from promptPartsRef, which is null on BOTH triggers
    // (wiped by reload; never populated by a brand-new tab) — exactly the
    // state every test in this describe block is already in, since none of
    // them ever call launchFromBus/connect on this hook instance. The fix
    // forces the relaunch to be resume-shaped from the reattach payload's own
    // cwd/claudeSessionId instead, whenever those are present.
    it("forces an EXACT resume-shaped deep link on reattach when the pair carries cwd + claudeSessionId — even though promptPartsRef is null (regression, task 27d19c68)", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: {
            sessionId: "sid-reattach-live",
            browserToken: "reattach-browser-token",
            bridgeToken: "reattach-bridge-token",
            helperToken: "reattach-helper-token",
            cwd: "/Users/nick/projects/vibe-coding-ideas",
            claudeSessionId: "live-conv-id",
          },
        }),
      );
      // Squashed-reattach fix (task 6ac2cd44): see the comment on the first
      // test in this describe block — mount a real container so xterm
      // actually mounts and the now-deferred fire happens.
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await flushEffects();

      expect(result.current.launchPhase).toBe("opening");
      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src.startsWith("vibecodes://launch?")).toBe(true);
      expect(src).toContain("session=sid-reattach-live");
      expect(src).toContain(`resume_id=${encodeURIComponent("live-conv-id")}`);
      expect(src).toContain(`cwd=${encodeURIComponent("/Users/nick/projects/vibe-coding-ideas")}`);
      // Never a fresh-boot prompt for a live reattach — that's the whole bug:
      // a duplicate process still gets spawned (unchanged, lower-risk
      // plumbing), but it must resume the SAME conversation, not boot empty.
      expect(src).not.toContain("prompt=");
      // Exact resume_id wins over the legacy resume=1 flag (buildLaunchDeepLink's
      // own precedence — drift-tested in deep-link.test.ts).
      expect(src).not.toContain("resume=1");
      // The browser leg still opens normally alongside the forced relaunch.
      expect(mockSockets).toHaveLength(1);
    });

    it.each([
      ["codex", "conv-1"],
      ["antigravity", "conv-1"],
      ["codex", undefined],
      ["antigravity", undefined],
    ] as const)("relaunches a %s session in the same program on reattach (conversation: %s)", async (agent, claudeSessionId) => {
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand: vi.fn(),
          autoConnectWhenExpanded: false,
          attachExisting: {
            sessionId: "sid-reattach-agent",
            browserToken: "reattach-browser-token",
            bridgeToken: "reattach-bridge-token",
            helperToken: "reattach-helper-token",
            cwd: claudeSessionId ? "/projects/recipe-box" : undefined,
            claudeSessionId,
            agent,
          },
        }),
      );
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await flushEffects();
      const src = document.querySelector("iframe")?.getAttribute("src") ?? "";
      expect(src).toContain(`agent=${agent}`);
      if (claudeSessionId) expect(src).toContain("resume_id=conv-1");
      expect(result.current.sessionAgent).toBe(agent);
    });

    // Task 18a37612: a resumed conversation does not keep its effort, so the
    // reattach relaunch asks for the resolved level again.
    it("carries the resolved Claude effort on the reattach relaunch link, and none when absent", async () => {
      for (const [effort, expected] of [["xhigh", true], [undefined, false]] as const) {
        document.querySelectorAll("iframe").forEach((n) => n.remove());
        const { result, unmount } = renderHook(() =>
          useTerminalSession(descriptor, {
            enabled: true,
            expanded: true,
            requestExpand: vi.fn(),
            autoConnectWhenExpanded: false,
            attachExisting: {
              sessionId: "sid-reattach-effort",
              browserToken: "reattach-browser-token",
              bridgeToken: "reattach-bridge-token",
              helperToken: "reattach-helper-token",
              cwd: "/Users/nick/projects/vibe-coding-ideas",
              claudeSessionId: "live-conv-id",
              effort,
            },
          }),
        );
        mountContainer(result);
        await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
        await flushEffects();
        const src = document.querySelectorAll("iframe")[0]?.getAttribute("src") ?? "";
        expect(src).toContain(`resume_id=${encodeURIComponent("live-conv-id")}`);
        if (expected) expect(src).toContain("effort=xhigh");
        else expect(src).not.toContain("effort=");
        unmount();
      }
    });

    it("forces a legacy resume (--continue style) on reattach when the pair carries cwd but no claudeSessionId yet", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: {
            sessionId: "sid-reattach-no-conv-id",
            browserToken: "reattach-browser-token",
            bridgeToken: "reattach-bridge-token",
            helperToken: "reattach-helper-token",
            cwd: "/Users/nick/projects/vibe-coding-ideas",
            // claudeSessionId intentionally omitted — e.g. a pre-2a bridge
            // that never announced one, or a session still mid-first-turn.
            // The registry's own two columns are independent/uncoordinated,
            // so this combination is real, not hypothetical.
          },
        }),
      );
      // Squashed-reattach fix (task 6ac2cd44): see the comment on the first
      // test in this describe block — mount a real container so xterm
      // actually mounts and the now-deferred fire happens.
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await flushEffects();

      expect(result.current.launchPhase).toBe("opening");
      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src).toContain(`cwd=${encodeURIComponent("/Users/nick/projects/vibe-coding-ideas")}`);
      expect(src).toContain("resume=1");
      expect(src).not.toContain("resume_id=");
      expect(src).not.toContain("prompt=");
    });

    it("falls back to the fresh-launch deep link when the reattach pair has no recorded cwd at all (edge case — never worse than the pre-fix behaviour)", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: {
            sessionId: "sid-reattach-no-cwd",
            browserToken: "reattach-browser-token",
            bridgeToken: "reattach-bridge-token",
            helperToken: "reattach-helper-token",
            // No cwd, no claudeSessionId — the registry row itself never
            // resolved a folder (e.g. a "new project" launch). Nothing to
            // resume into, so this intentionally falls through to the
            // pre-existing fresh-launch branch (logged as a warning in
            // fireLaunchDeepLink so the gap stays visible).
          },
        }),
      );
      // Squashed-reattach fix (task 6ac2cd44): see the comment on the first
      // test in this describe block — mount a real container so xterm
      // actually mounts and the now-deferred fire happens.
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await flushEffects();

      expect(result.current.launchPhase).toBe("opening");
      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src).not.toContain("resume_id=");
      expect(src).not.toContain("resume=1");
      expect(src).toContain("prompt=");
    });

    // Squashed-reattach fix (task 6ac2cd44, 2026-08-17 follow-up to 27d19c68):
    // Nick's report — a reattach reconnects, flickers, and the terminal
    // renders squashed into part of the screen. QA traced this to
    // attachToExisting firing the reattach relaunch deep link SYNCHRONOUSLY,
    // in the same effect-flush pass as a fresh mount's still-in-flight async
    // xterm import — currentLaunchDims() (which reads termRef/fitRef) is
    // therefore GUARANTEED null then, so the remote PTY spawns at the
    // bridge's narrow 80x24 fallback instead of the real panel size. The fix
    // mirrors the existing pendingInitialBufferRef pattern: queue the fire
    // and flush it from the xterm-init effect once termRef/fitRef are
    // actually populated, instead of firing immediately with no dims.
    describe("squashed-reattach fix — deferred deep link until xterm is ready (task 6ac2cd44)", () => {
      it("defers the reattach relaunch deep link on a fresh mount where xterm hasn't loaded yet, then fires it with real dims once it has", async () => {
        const requestExpand = vi.fn();
        const { result } = renderHook(() =>
          useTerminalSession(descriptor, {
            enabled: true,
            expanded: true,
            requestExpand,
            autoConnectWhenExpanded: false,
            attachExisting: {
              sessionId: "sid-fresh-mount",
              browserToken: "fresh-browser-token",
              bridgeToken: "fresh-bridge-token",
              helperToken: "fresh-helper-token",
              cwd: "/Users/nick/projects/vibe-coding-ideas",
              claudeSessionId: "fresh-conv-id",
            },
          }),
        );
        // Mirrors the real fresh-mount race: the container is present (as it
        // always is in production — terminal-session-view.tsx keeps the
        // xterm host div permanently mounted regardless of status) but
        // xterm's own async import() hasn't resolved yet at this exact
        // synchronous point, since the attach-trigger effect (declared far
        // below the xterm-init effect) runs in the SAME synchronous
        // effect-flush pass as that still-in-flight import.
        mountContainer(result);

        // Not fired yet — this is the actual behaviour change. Before this
        // fix, this would already be "opening" here, having fired with null
        // dims (the squash's root cause).
        expect(result.current.launchPhase).toBe("idle");
        expect(document.querySelectorAll("iframe")).toHaveLength(0);

        // Let the mocked xterm dynamic import resolve and mount.
        await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
        await flushEffects();

        // Now it has fired — with REAL dims (never omitted), and the exact
        // same forceResumeCwd/forceResumeId this reattach carried, so the
        // deferral doesn't lose the resume-shaped behaviour PR #174 added.
        expect(result.current.launchPhase).toBe("opening");
        const iframes = document.querySelectorAll("iframe");
        expect(iframes).toHaveLength(1);
        const src = iframes[0].getAttribute("src") ?? "";
        expect(src).toContain("session=sid-fresh-mount");
        expect(src).toContain(`resume_id=${encodeURIComponent("fresh-conv-id")}`);
        expect(src).toContain(`cwd=${encodeURIComponent("/Users/nick/projects/vibe-coding-ideas")}`);
        // The pre-fix bug: cols/rows OMITTED entirely because
        // currentLaunchDims() returned null at fire time. The whole point of
        // this fix is that a reattach's deep link now always carries them.
        expect(src).toContain("cols=");
        expect(src).toContain("rows=");
      });

      it("fires the deep link immediately, unchanged, when xterm is ALREADY mounted (fast path — e.g. a same-tab Reconnect reusing an already-live pristine slot)", async () => {
        const requestExpand = vi.fn();
        const { result, rerender } = renderHook(
          (props: { attachExisting: AttachExistingPair | null }) =>
            useTerminalSession(descriptor, {
              enabled: true,
              expanded: true,
              requestExpand,
              autoConnectWhenExpanded: false,
              attachExisting: props.attachExisting,
            }),
          { initialProps: { attachExisting: null as AttachExistingPair | null } },
        );
        // xterm mounts on this idle pristine slot BEFORE any reattach is
        // requested — mirrors reusing a tab whose terminal was already
        // showing something (findPristineSlot in terminal-dock.tsx).
        mountContainer(result);
        await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
        expect(document.querySelectorAll("iframe")).toHaveLength(0);

        // The dock reuses this SAME slot for a reattach — attachExisting
        // flips null -> populated on a later render, exactly like the
        // pristine-slot-reuse test above, but this time xterm is already up.
        rerender({
          attachExisting: {
            sessionId: "sid-fast-path",
            browserToken: "fast-browser-token",
            bridgeToken: "fast-bridge-token",
            helperToken: "fast-helper-token",
            cwd: "/Users/nick/projects/vibe-coding-ideas",
            claudeSessionId: "fast-conv-id",
          },
        });

        // Reattach-without-relaunch (1–2 Sep 2026): the fire now sits behind
        // the RELAUNCH_IF_BRIDGE_SILENT_MS wait for bridge evidence (0 ms in
        // this file — one macrotask). Nothing arrives, so it fires straight
        // through — termRef/fitRef were already populated, no xterm-init
        // deferral involved (the point of this test).
        expect(result.current.launchPhase).toBe("idle");
        await act(async () => {
          await new Promise((r) => setTimeout(r, 0));
        });
        expect(result.current.launchPhase).toBe("opening");
        const iframes = document.querySelectorAll("iframe");
        expect(iframes).toHaveLength(1);
        const src = iframes[0].getAttribute("src") ?? "";
        expect(src).toContain("session=sid-fast-path");
        expect(src).toContain(`resume_id=${encodeURIComponent("fast-conv-id")}`);
      });

      it("drops a queued reattach deep link if a NEWER attachToExisting (a distinct sessionId) superseded it before xterm became ready (no duplicate fire)", async () => {
        // Deliberately does NOT drive the race through connect()'s own
        // await — the mocked xterm import resolves on its own microtask
        // schedule, so yielding via ANY await (including connect()'s mint
        // fetch) risks it resolving before or after the gen bump
        // nondeterministically. Two SYNCHRONOUS attachToExisting calls (via
        // rerender, which testing-library flushes synchronously) avoid that
        // race entirely: both queue attempts happen before xterm's import
        // has any chance to run, so mounting the container afterwards
        // deterministically exercises "two queued attempts, only the
        // latest should fire."
        const requestExpand = vi.fn();
        const { result, rerender } = renderHook(
          (props: { attachExisting: AttachExistingPair | null }) =>
            useTerminalSession(descriptor, {
              enabled: true,
              expanded: true,
              requestExpand,
              autoConnectWhenExpanded: false,
              attachExisting: props.attachExisting,
            }),
          {
            initialProps: {
              attachExisting: {
                sessionId: "sid-stale",
                browserToken: "stale-browser-token",
                bridgeToken: "stale-bridge-token",
                helperToken: "stale-helper-token",
                cwd: "/Users/nick/projects/vibe-coding-ideas",
                claudeSessionId: "stale-conv-id",
              } as AttachExistingPair | null,
            },
          },
        );
        // No mountContainer() yet — xterm never mounts, so the sid-stale
        // fire queues instead of firing (same setup as the fresh-mount test
        // above).
        expect(result.current.launchPhase).toBe("idle");
        expect(document.querySelectorAll("iframe")).toHaveLength(0);

        // A NEWER reattach for a DIFFERENT session (the dock reusing this
        // same pristine slot again before the first ever settled) claims a
        // later connect generation and overwrites the queued entry.
        rerender({
          attachExisting: {
            sessionId: "sid-fresh",
            browserToken: "fresh-browser-token",
            bridgeToken: "fresh-bridge-token",
            helperToken: "fresh-helper-token",
            cwd: "/Users/nick/projects/vibe-coding-ideas",
            claudeSessionId: "fresh-conv-id",
          },
        });
        expect(document.querySelectorAll("iframe")).toHaveLength(0); // still queued, not fired yet

        // NOW let xterm mount — only the LATEST (sid-fresh) fire must land;
        // the stale sid-stale queue entry must never be replayed alongside
        // (or instead of) it. If two iframes appear, or the stale session
        // id shows up, that's the duplicate-fire bug the task explicitly
        // warned against.
        mountContainer(result);
        await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
        await flushEffects();

        const iframes = document.querySelectorAll("iframe");
        expect(iframes).toHaveLength(1);
        const src = iframes[0].getAttribute("src") ?? "";
        expect(src).toContain("session=sid-fresh");
        expect(src).not.toContain("session=sid-stale");
      });
    });

    it("never fires a deep link when the attach pair carries no bridgeToken (popped-out hand-off — unchanged behaviour)", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );
      await flushEffects();

      expect(result.current.launchPhase).toBe("idle");
      expect(document.querySelectorAll("iframe")).toHaveLength(0);
    });

    it("never trips the paired auto-connect effect, even on a browser that WOULD otherwise ambient-connect (would double-mint)", async () => {
      // Same paired/supported setup the "autoConnectWhenExpanded" describe
      // above uses to make the ambient auto-connect effect's guard pass —
      // proving `autoConnectWhenExpanded: false` (a real popped window's
      // actual wiring) is enough to stop it from ALSO firing connect()
      // alongside attachToExisting and minting a second, orphaned session.
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      const requestExpand = vi.fn();
      renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );
      await flushEffects();
      expect(global.fetch).not.toHaveBeenCalled();
      expect(mockSockets).toHaveLength(1); // exactly the attach's own socket, nothing extra
    });

    // ── scrollback transfer, Flow A (card 35cffc10) ─────────────────────────
    //
    // The xterm-init effect bails out early (`!containerRef.current`) unless
    // something has attached a real DOM node to `containerRef` — normally the
    // consumer's `<div ref={containerRef} />`, which `renderHook` never
    // renders since it exercises the hook in isolation. `mountContainer`
    // stands in for that JSX by assigning a detached element directly, the
    // same ref object the hook itself reads at effect-resume time.
    function mountContainer(result: { current: { containerRef: { current: HTMLDivElement | null } } }) {
      result.current.containerRef.current = document.createElement("div");
    }

    it("restores a handed-over initialBuffer into the terminal — reset then marker then data, BEFORE any socket data arrives", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: {
            sessionId: "sid-popped",
            browserToken: "popped-browser-token",
            initialBuffer: { data: "hello from the dock\r\n", truncated: true },
          },
        }),
      );
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      const term = latestTerminal();
      await waitFor(() => expect(term.resetCount).toBe(1));
      expect(term.written[0]).toContain("older history trimmed during hand-off");
      expect(term.written[1]).toBe("hello from the dock\r\n");
    });

    it("falls back to a plain clear() (no reset/write) when no initialBuffer rides the attach — deploy skew / nothing to serialize", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await flushEffects();

      const term = latestTerminal();
      expect(term.resetCount).toBe(0);
      expect(term.written).toEqual([]);
    });

    it("restores the buffer even when the terminal mounts AFTER attachToExisting already ran (the pending-buffer race)", async () => {
      // Reproduces the ordering where the attach effect fires before the
      // async xterm-init effect has finished mounting the Terminal — the
      // buffer must not be silently dropped just because termRef was still
      // null at the moment attachToExisting ran.
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: {
            sessionId: "sid-popped",
            browserToken: "popped-browser-token",
            initialBuffer: { data: "queued before mount\r\n", truncated: false },
          },
        }),
      );
      mountContainer(result);
      // No flushEffects() at all yet — attachToExisting may or may not have
      // already run synchronously; either way the terminal mounts async.
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      const term = latestTerminal();
      await waitFor(() => expect(term.written).toContain("queued before mount\r\n"));
      expect(term.resetCount).toBe(1);
    });
  });

  // ── scrollback transfer actions: serializeNow / restoreBuffer ────────────

  describe("scrollback transfer actions", () => {
    it("serializeNow() returns null before the xterm instance has mounted", () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: true, expanded: false, requestExpand }),
      );
      // Synchronous — no flush, no container attached — the async xterm-init
      // effect hasn't (and here, can't yet have) resolved.
      expect(result.current.actions.serializeNow()).toBeNull();
    });

    it("serializeNow() returns a buffer once the terminal has mounted", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand }),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      const buffer = result.current.actions.serializeNow();
      expect(buffer).toEqual({ data: "", truncated: false }); // nothing written yet — honestly empty, not null
    });

    it("restoreBuffer() writes into the live terminal (reset, marker, data) and is a no-op before mount", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand }),
      );

      // Before mount: a no-op, never throws.
      expect(() =>
        result.current.actions.restoreBuffer({ data: "too early", truncated: false }),
      ).not.toThrow();

      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      act(() => {
        result.current.actions.restoreBuffer({ data: "restored content", truncated: false });
      });
      const term = latestTerminal();
      expect(term.resetCount).toBeGreaterThanOrEqual(1);
      expect(term.written).toContain("restored content");
    });
  });

  // Card cbe60db5 rework 9 (Bug A — Nick's field test 2026-08-14): the
  // session-ended overlay's "Resume this conversation" action needs THIS
  // tab's own cwd/claudeSessionId to survive past the session actually
  // ending (unlike `promptPartsRef`, which the hook deliberately clears on
  // session-ended — see that effect). These pin the exposed `cwd`/
  // `claudeSessionId` result fields' full lifecycle: resolved at connect()
  // time, seeded from a carried resumeId, overwritten by the bridge's own
  // announcement, and retained (never reset) once the session ends.
  describe("cwd/claudeSessionId bookkeeping (Bug A)", () => {
    it("resolves no cwd/claudeSessionId for a plain (non-resume) launch with no recorded folder", async () => {
      const { result } = setup();
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      // This idea has no GitHub repo, no saved localStorage path, and no
      // recorded DB path — resolveDefaultLaunchState falls to "new" mode,
      // whose cwd is the caller's effective target (undefined here), so no
      // cwd is ever resolved. Deterministic, not a false negative.
      expect(result.current.cwd).toBeNull();
      expect(result.current.claudeSessionId).toBeNull();
    });

    // Bug cbe60db5-followup-2 (QA, high severity): a fallback connect() —
    // paired auto-connect on panel open, or Retry — never had access to
    // recordedProjectPaths, so it always passed `undefined` into
    // resolveDefaultLaunchState even when the agent HAD recorded a real
    // folder for this idea+machine (idea_project_paths). That silently
    // dropped `cwd`, which meant a later session-ended overlay's Resume
    // button (requires a known cwd) never showed even though the folder was
    // fully known server-side. Fixed by threading recordedProjectPaths
    // through the descriptor into resolveLaunchPromptParts, mirroring the
    // launch button's own resolveEffectiveLaunchTarget resolution.
    it("resolves a recorded folder for a fallback (no-bus-payload) launch, when one is recorded for this idea", async () => {
      const { result } = renderHook(() =>
        useTerminalSession(
          { ...descriptor, recordedProjectPaths: [{ absolute_path: "/Users/nick/projects/recipe-saver", hostname: "nicks-mac" }] },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      expect(result.current.cwd).toBe("/Users/nick/projects/recipe-saver");
    });

    // Card 6b2cb8ac rewrote this (it pinned the old "more than one machine
    // is ambiguous" rule): another Mac's folder is never used, so with only
    // another machine's row recorded the launch falls through to the
    // "new project" flow exactly like having none recorded at all.
    it("still falls back to 'new project' (no cwd) when only another Mac has a recorded folder", async () => {
      const { result } = renderHook(() =>
        useTerminalSession(
          {
            ...descriptor,
            recordedProjectPaths: [{ absolute_path: "/home/nick/recipe-saver", hostname: "nicks-linux-box" }],
          },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      expect(result.current.cwd).toBeNull();
    });

    it("seeds claudeSessionId from a carried resumeId and exposes the carried cwd immediately after mint", async () => {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      const { result } = setup();
      act(() => {
        result.current.actions.launchFromBus({
          resumeId: "claude-conv-carried",
          cwd: "/Users/nick/projects/vibe-coding-ideas",
        });
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      await flushEffects();

      expect(result.current.cwd).toBe("/Users/nick/projects/vibe-coding-ideas");
      // Seeded from the carried resumeId even before the bridge announces
      // anything — a legacy bridge that never announces a `conv` still lets a
      // LATER resume-of-this-resume carry the right id.
      expect(result.current.claudeSessionId).toBe("claude-conv-carried");
    });

    it("overwrites the seeded claudeSessionId once the bridge announces its own conv id", async () => {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      const { result } = setup();
      act(() => {
        result.current.actions.launchFromBus({
          resumeId: "claude-conv-carried",
          cwd: "/Users/nick/projects/vibe-coding-ideas",
        });
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      await flushEffects();
      act(() => latestSocket().simulateOpen());

      const announced = "99999999-8888-7777-6666-555555555555";
      act(() => {
        latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", conv: announced }) });
      });
      expect(result.current.claudeSessionId).toBe(announced);
    });

    it("keeps cwd/claudeSessionId once the session ends (unlike promptPartsRef, never cleared on session-ended)", async () => {
      const { result } = setup();
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      act(() => latestSocket().simulateOpen());
      const announced = "99999999-8888-7777-6666-555555555555";
      act(() => {
        latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", conv: announced }) });
      });
      expect(result.current.claudeSessionId).toBe(announced);

      act(() => {
        result.current.actions.end();
      });
      expect(result.current.state.status).toBe("session-ended");
      // The Resume action reads exactly these two fields off the ended
      // session — they must still be here to read.
      expect(result.current.claudeSessionId).toBe(announced);
    });

    // Bug cbe60db5-followup (QA, 2026-08-16): a reload-reattach / instant-
    // continue / chooser-Reconnect never showed "Resume this conversation"
    // once the reattached session later ended for a non-user reason, even
    // though the server had the folder on record — attachToExisting() never
    // called setSessionCwd/setClaudeSessionId, unlike connect(). Fixed by
    // threading the reattach route's cwd/claudeSessionId through
    // AttachExistingPair into attachToExisting.
    it("attachToExisting seeds cwd/claudeSessionId from the attach pair, and they survive a non-user session end", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: {
            sessionId: "sid-reattached",
            browserToken: "reattached-browser-token",
            cwd: "/Users/nick/projects/vibe-coding-ideas",
            claudeSessionId: "claude-conv-from-registry",
          },
        }),
      );
      await flushEffects();

      // Seeded immediately, before the socket ever opens — mirrors connect()'s
      // seeding, not something that only shows up once a bridge announces.
      expect(result.current.cwd).toBe("/Users/nick/projects/vibe-coding-ideas");
      expect(result.current.claudeSessionId).toBe("claude-conv-from-registry");

      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");

      // Ends for a NON-user reason (the bridge's own idle/max-duration close,
      // or an exhausted reconnect) — exactly the case canResume in
      // terminal-session-view.tsx cares about.
      act(() => latestSocket().close(1000, "idle timeout"));
      expect(result.current.state.status).toBe("session-ended");
      expect(result.current.state.endedReason).toBe("idle");
      expect(result.current.cwd).toBe("/Users/nick/projects/vibe-coding-ideas");
      expect(result.current.claudeSessionId).toBe("claude-conv-from-registry");
    });

    it("attachToExisting falls back to null cwd/claudeSessionId when the attach pair omits them (pop-out hand-off, or a pre-fix reattach response)", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );
      await flushEffects();

      expect(result.current.cwd).toBeNull();
      expect(result.current.claudeSessionId).toBeNull();
    });
  });

  // Bug B (card cbe60db5, Nick's field test 2026-08-15): a promptless
  // (Resume) launch's PTY used to spawn at a hardcoded 80x24 because the
  // browser's own resize can't reach a not-yet-existent process in time.
  // Fixed by carrying the browser's real, already-fitted cols/rows on the
  // SAME launch deep link — see currentLaunchDims's doc comment above
  // sendResize(). These tests mount a real containerRef (mountContainer,
  // matching the scrollback-transfer tests' own rationale above) so the
  // mocked xterm Terminal actually exists, then mutate its cols/rows the way
  // a real fit-addon would have computed them from the panel's real size.
  describe("PTY spawn dims on the launch deep link (Bug B, card cbe60db5)", () => {
    function mountContainer(result: { current: { containerRef: { current: HTMLDivElement | null } } }) {
      result.current.containerRef.current = document.createElement("div");
    }

    it("carries the real fitted cols/rows on a resume launch once xterm has mounted", async () => {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      const { result } = setup();
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      const term = mockTerminals[mockTerminals.length - 1] as unknown as { cols: number; rows: number };
      term.cols = 137;
      term.rows = 42;

      act(() => {
        result.current.actions.launchFromBus({
          resumeId: "claude-conv-carried",
          cwd: "/Users/nick/projects/vibe-coding-ideas",
        });
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      await flushEffects();

      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src).toContain("cols=137");
      expect(src).toContain("rows=42");
      // cols/rows ride AFTER resume_id (rides before prompt either way) per
      // the shared builder's param ordering (drift-tested in deep-link.test.ts).
      expect(src.indexOf("resume_id=")).toBeLessThan(src.indexOf("cols="));
    });

    it("omits cols/rows entirely when xterm hasn't mounted yet (fast-click race) — falls back to the bridge's own default, never worse than before this fix", async () => {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      const { result } = setup();
      // No mountContainer() — termRef/fitRef stay null, exactly the race a
      // brand-new tab (no pristine slot to reuse) can hit.
      act(() => {
        result.current.actions.launchFromBus({
          resumeId: "claude-conv-carried",
          cwd: "/Users/nick/projects/vibe-coding-ideas",
        });
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      await flushEffects();

      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src).not.toContain("cols=");
      expect(src).not.toContain("rows=");
    });

    it("carries the real fitted cols/rows on a normal (prompt-carrying) launch too", async () => {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      const { result } = setup();
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      const term = mockTerminals[mockTerminals.length - 1] as unknown as { cols: number; rows: number };
      term.cols = 220;
      term.rows = 55;

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src).toContain("cols=220");
      expect(src).toContain("rows=55");
      expect(src).toContain("prompt=");
      expect(src.indexOf("cols=")).toBeLessThan(src.indexOf("prompt="));
    });
  });

  // Task 5c8969cc ("Start with Remote Control on"): the mint/reattach route's
  // `remoteControl` answer rides fresh AND resume-shaped links as
  // `remoteControl=1` (before `prompt`), for every agent (card 1187).
  describe("Remote Control on the launch link (task 5c8969cc)", () => {
    function mountAndWait(result: { current: { containerRef: { current: HTMLDivElement | null } } }) {
      result.current.containerRef.current = document.createElement("div");
      return waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
    }
    function firedSrc(): string {
      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      return iframes[0].getAttribute("src") ?? "";
    }
    // launchFromBus only fires on a paired desktop Mac (same stub as Bug B above).
    function pairedMac() {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
    }

    it("fresh launch carries remoteControl=1 before prompt when the mint says remoteControl:true", async () => {
      vi.mocked(global.fetch).mockImplementation(async () => mintResponse({ remoteControl: true }) as unknown as Response);
      const { result } = setup();
      await mountAndWait(result);
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });
      const src = firedSrc();
      expect(src).toContain("&remoteControl=1");
      expect(src.indexOf("remoteControl=")).toBeLessThan(src.indexOf("prompt="));
    });

    it("omits it when the mint doesn't send it", async () => {
      const { result } = setup();
      await mountAndWait(result);
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });
      const src = firedSrc();
      expect(src).toContain("prompt=");
      expect(src).not.toContain("remoteControl");
    });

    it("a resume-shaped (resumeId) launch carries it", async () => {
      pairedMac();
      vi.mocked(global.fetch).mockImplementation(async () => mintResponse({ remoteControl: true }) as unknown as Response);
      const { result } = setup();
      await mountAndWait(result);
      act(() => {
        result.current.actions.launchFromBus({ resumeId: "claude-conv-carried", cwd: "/Users/nick/projects/x" });
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      await flushEffects();
      const src = firedSrc();
      expect(src).toContain("resume_id=");
      expect(src).toContain("&remoteControl=1");
    });

    it.each(["codex", "antigravity"] as const)("a %s launch carries it, fresh and resume (card 1187)", async (agent) => {
      vi.mocked(global.fetch).mockImplementation(async () => mintResponse({ remoteControl: true }) as unknown as Response);
      const fresh = setup();
      await mountAndWait(fresh.result);
      await act(async () => {
        await fresh.result.current.actions.connect({ autoLaunch: true, agent });
      });
      const freshSrc = firedSrc();
      expect(freshSrc).toContain(`agent=${agent}`);
      expect(freshSrc).toContain("&remoteControl=1");
      fresh.unmount();
      document.querySelectorAll("iframe").forEach((f) => f.remove());

      pairedMac();
      const resumed = setup();
      await mountAndWait(resumed.result);
      act(() => {
        resumed.result.current.actions.launchFromBus({
          resumeId: "other-conv",
          cwd: "/Users/nick/projects/x",
          agent,
        });
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      await flushEffects();
      const resumeSrc = firedSrc();
      expect(resumeSrc).toContain(`agent=${agent}`);
      expect(resumeSrc).toContain("&remoteControl=1");
    });

    function renderAttach(remoteControl?: boolean) {
      return renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand: vi.fn(),
          autoConnectWhenExpanded: false,
          attachExisting: {
            sessionId: "sid-reattach-rc",
            browserToken: "reattach-browser-token",
            bridgeToken: "reattach-bridge-token",
            helperToken: "reattach-helper-token",
            cwd: "/Users/nick/projects/vibe-coding-ideas",
            claudeSessionId: "live-conv-id",
            ...(remoteControl === undefined ? {} : { remoteControl }),
          },
        }),
      );
    }

    it("an attachExisting relaunch carries it when the pair has remoteControl:true", async () => {
      const { result } = renderAttach(true);
      await mountAndWait(result);
      await flushEffects();
      const src = firedSrc();
      expect(src).toContain("resume_id=");
      expect(src).toContain("&remoteControl=1");
    });

    it("an attachExisting relaunch omits it otherwise", async () => {
      const { result } = renderAttach();
      await mountAndWait(result);
      await flushEffects();
      const src = firedSrc();
      expect(src).toContain("resume_id=");
      expect(src).not.toContain("remoteControl");
    });

    it("reattachSameSession forwards the reattach route's remoteControl into the relaunch link", async () => {
      const { result } = setup();
      await mountAndWait(result);
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      vi.useFakeTimers();
      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      act(() => latestSocket().simulateAbnormalDrop());
      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      act(() => latestSocket().simulateOpen());
      vi.setSystemTime(Date.now() + RECONNECT_GRACE_MS + 5_000);
      vi.mocked(global.fetch).mockImplementation(async (url) =>
        url === "/api/terminal/session/reattach"
          ? ({
              ok: true,
              json: async () => ({
                sessionId: "sid-abc123",
                browserToken: "fresh-browser-token",
                bridgeToken: "fresh-bridge-token",
                helperToken: "fresh-helper-token",
                cwd: "/Users/nick/project",
                claudeSessionId: "conv-1",
                remoteControl: true,
              }),
            } as unknown as Response)
          : (mintResponse() as unknown as Response),
      );
      await act(async () => {
        result.current.actions.reconnectNow();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        vi.advanceTimersByTime(10);
      });
      const src = firedSrc();
      expect(src).toContain("token=fresh-bridge-token");
      expect(src).toContain("&remoteControl=1");
    });
  });

  // Task 5c8969cc §4 (Nick, 10 Oct 2026): live check V3 — an old Claude Code
  // exits at once with "unknown option '--remote-control'", and that error is
  // hidden under the ended overlay. The hook flags it for the ended panel.
  describe("remoteControlEarlyExit (task 5c8969cc, live check V3)", () => {
    const UNKNOWN_OPTION = new TextEncoder().encode("error: unknown option '--remote-control'\r\n");

    async function freshLaunch(mint: Record<string, unknown>, connectOpts: { agent?: "claude" | "codex" | "antigravity" } = {}) {
      vi.mocked(global.fetch).mockImplementation(async () => mintResponse(mint) as unknown as Response);
      const utils = setup();
      utils.result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await act(async () => {
        await utils.result.current.actions.connect({ autoLaunch: true, ...connectOpts });
      });
      act(() => latestSocket().simulateOpen());
      return utils;
    }

    function exitAtOnce() {
      act(() => latestSocket().simulateBinaryMessage(UNKNOWN_OPTION));
      act(() => latestSocket().close(1000, ""));
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it("the exact V3 sequence (fresh Remote Control launch, unknown-option bytes, close 1000) → true", async () => {
      const { result } = await freshLaunch({ remoteControl: true });
      exitAtOnce();
      expect(result.current.state.status).toBe("session-ended");
      expect(result.current.state.endedReason).toBe("remote");
      expect(result.current.remoteControlEarlyExit).toBe(true);
    });

    it("a mint without remoteControl → false", async () => {
      const { result } = await freshLaunch({});
      exitAtOnce();
      expect(result.current.state.status).toBe("session-ended");
      expect(result.current.remoteControlEarlyExit).toBe(false);
    });

    it.each(["codex", "antigravity"] as const)("a %s launch with remoteControl → true (card 1187)", async (agent) => {
      const { result } = await freshLaunch({ remoteControl: true }, { agent });
      exitAtOnce();
      expect(result.current.remoteControlEarlyExit).toBe(true);
    });

    it("streams, then closes 16s after its first output → false", async () => {
      const { result } = await freshLaunch({ remoteControl: true });
      act(() => latestSocket().simulateBinaryMessage(UNKNOWN_OPTION));
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 16_000);
      act(() => latestSocket().close(1000, ""));
      expect(result.current.state.status).toBe("session-ended");
      expect(result.current.remoteControlEarlyExit).toBe(false);
    });

    it("a user End → false", async () => {
      const { result } = await freshLaunch({ remoteControl: true });
      act(() => latestSocket().simulateBinaryMessage(UNKNOWN_OPTION));
      act(() => result.current.actions.end());
      expect(result.current.state.status).toBe("session-ended");
      expect(result.current.remoteControlEarlyExit).toBe(false);
    });

    it("a resume-shaped Remote Control launch that exits at once → true", async () => {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      vi.mocked(global.fetch).mockImplementation(async () => mintResponse({ remoteControl: true }) as unknown as Response);
      const { result } = setup();
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      act(() => {
        result.current.actions.launchFromBus({ resumeId: "claude-conv-carried", cwd: "/Users/nick/projects/x" });
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      await flushEffects();
      expect(document.querySelector("iframe")?.getAttribute("src")).toContain("remoteControl=1");
      act(() => latestSocket().simulateOpen());
      exitAtOnce();
      expect(result.current.remoteControlEarlyExit).toBe(true);
    });

    it("a later connect() without Remote Control resets it to false", async () => {
      const { result } = await freshLaunch({ remoteControl: true });
      exitAtOnce();
      expect(result.current.remoteControlEarlyExit).toBe(true);
      vi.mocked(global.fetch).mockImplementation(async () => mintResponse({ sessionId: "sid-next" }) as unknown as Response);
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });
      expect(result.current.remoteControlEarlyExit).toBe(false);
      act(() => latestSocket().simulateOpen());
      exitAtOnce();
      expect(result.current.state.status).toBe("session-ended");
      expect(result.current.remoteControlEarlyExit).toBe(false);
    });

    it("an attachExisting without a bridgeToken never turns it on", async () => {
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand: vi.fn(),
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token", remoteControl: true },
        }),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await flushEffects();
      act(() => latestSocket().simulateOpen());
      exitAtOnce();
      expect(result.current.state.status).toBe("session-ended");
      expect(result.current.remoteControlEarlyExit).toBe(false);
    });
  });

  // Nick, 29 Aug 2026: the in-browser launch NEVER trades the folder away to
  // make the prompt fit. The old ladder dropped `cwd=` from a launch whose
  // prompt missed the cap by 56 chars (long board title + a longer folder);
  // the bridge then spawned claude at `/` (a helper-forked process's cwd),
  // the prompt said "cd in first", and the agent cd'd into — and recorded —
  // another project's checkout as that board's folder. Now: the prompt
  // shrinks around the folder, and a folder that can't fit at all refuses to
  // launch (toast) rather than launching folder-less.
  describe("the folder is never dropped from the launch link", () => {
    // Long enough alone (well past MAX_LAUNCH_URL_LENGTH) that no prompt
    // trimming could ever make room for it.
    const veryLongPath = `/Users/nick/projects/${"x".repeat(MAX_LAUNCH_URL_LENGTH + 150)}`;

    it("refuses to launch (toast, no link fired) when the recorded folder can't fit the link at all — never a folder-less launch", async () => {
      const { result } = renderHook(() =>
        useTerminalSession(
          {
            ...descriptor,
            recordedProjectPaths: [{ absolute_path: veryLongPath, hostname: "nicks-mac" }],
          },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      // The recorded folder is still resolved as this session's cwd (that
      // resolution is independent of the URL budget).
      expect(result.current.cwd).toBe(veryLongPath);

      // No link fired: a folder-less launch would start the agent at `/`.
      expect(document.querySelectorAll("iframe")).toHaveLength(0);
      // A Claude launch carries no guide step (card 5e654dd1, stage 4), so the
      // refusal is the plain "path too long" copy; a Codex launch, which does
      // carry the required guide step, uses the design's copy (next test).
      expect(toastError).toHaveBeenCalledWith(
        "Project path too long to launch — open the folder manually and run Claude Code there",
      );
    });

    it("a Codex launch with a folder that can't fit refuses with the guide-step copy, and still fires nothing", async () => {
      const { result } = renderHook(() =>
        useTerminalSession(
          {
            ...descriptor,
            recordedProjectPaths: [{ absolute_path: veryLongPath, hostname: "nicks-mac" }],
          },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true, agent: "codex" });
      });

      expect(document.querySelectorAll("iframe")).toHaveLength(0);
      expect(toastError).toHaveBeenCalledWith(GUIDE_LAUNCH_REFUSAL_MESSAGE);
    });

    it("keeps the folder and fits the prompt when the full prompt + folder used to overflow the cap (the personal-finance-board repro)", async () => {
      // The real shape: a 67-char folder and a 55-char board title. With
      // %20-encoded spaces the full "find work" step overflowed by a few
      // dozen chars and only the compact work step rode. Since 3 Sep 2026
      // the prompt's spaces ride as `+` (encodePromptParam), which frees
      // ~340 chars — the folder stays AND the full work step fits.
      const realPath = "/Users/devuser1/projects/household-budgeting-and-expense-planning";
      const { result } = renderHook(() =>
        useTerminalSession(
          {
            ...descriptor,
            ideaTitle: "Household budgeting and planning review and reporting",
            recordedProjectPaths: [{ absolute_path: realPath, hostname: "nicks-mac" }],
          },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src.length).toBeLessThanOrEqual(MAX_LAUNCH_URL_LENGTH);
      expect(src).toContain(`cwd=${encodeURIComponent(realPath)}`);
      // Decode exactly as the helper/bridge do (URLSearchParams: `+` → space).
      const prompt = new URL(src).searchParams.get("prompt") ?? "";
      expect(src).not.toContain("%20"); // spaces ride as `+`, never %20
      expect(prompt).toContain(`get_board (idea_id ${descriptor.ideaId}, up_next 5)`);
      expect(prompt).toContain("ASK first");
      // The FULL work step, not the compact fallback — and the directory
      // echo too. This is the headroom the `+` encoding bought.
      expect(prompt).toContain("NOT get_my_tasks");
      expect(prompt).toContain(`You should already be in ${realPath}`);
    });

    // Nick, 3 Sep 2026: a task-card launch went out with NO work step at all
    // — new-project mode (stale folder snapshot) + both real 283-char tokens
    // left assembleAtomicTail at its head-only rung. The helperToken is the
    // one optional thing on the link (the helper re-establishes its control
    // connection from persisted credentials by itself), so when the work
    // step doesn't survive alongside it, the link is rebuilt without it.
    it("drops the helperToken rather than the work step when both can't fit (new-project mode, long title, real-length tokens)", async () => {
      // 283 is a real token's length; the test relay URL / param set here is
      // ~80 chars shorter than production's, so pad the tokens by that much.
      // Task b563f4da raised the cap by 652 chars (2048 → 2700), which lets
      // this real-world shape keep the helper token — so pad both tokens by
      // that much again to force the squeeze the fallback exists for.
      const realToken = "x".repeat(283 + 40 + (MAX_LAUNCH_URL_LENGTH - 2048));
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => mintResponse({ bridgeToken: realToken, helperToken: realToken })),
      );
      const { result } = renderHook(() =>
        useTerminalSession(
          {
            ...descriptor,
            ideaTitle: "A".repeat(80) + " extra words past the eighty char header cap",
            recordedProjectPaths: [], // nothing recorded → "new project" prompt (mkdir step)
          },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src.length).toBeLessThanOrEqual(MAX_LAUNCH_URL_LENGTH);
      expect(src).toContain(`token=${encodeURIComponent(realToken)}`); // the bridge token always rides
      expect(src).not.toContain("helperToken=");
      const prompt = new URL(src).searchParams.get("prompt") ?? "";
      expect(prompt).toContain("mkdir -p");
      expect(prompt).toContain("record_project_path");
      // Card 5e654dd1 (stage 4): a Claude launch no longer carries the
      // agent-guide step, so there is no "read the rule book" line in the
      // prompt, so at this worst shape the FULL work step now fits (it used to
      // fall back to the compact form) — whole, with the idea id and the
      // ask-first rule.
      expect(prompt).not.toContain(buildGuideBootstrapStep("claude"));
      expect(prompt).not.toContain("checkout root");
      expect(prompt).toContain("Find work, but ASK first: call get_board (idea_id idea-1, up_next 5), NOT get_my_tasks");
      expect(prompt.trimEnd().endsWith("Comment as you go.")).toBe(true);
    });

    // Nick, 3 Sep 2026 (dock counterpart of the launch button's fresh read):
    // a hook-initiated launch used the descriptor's page-load folder list, so
    // a folder recorded by an earlier session on this page was invisible to
    // it. connect() now re-reads the folders first.
    it("a hook-initiated connect re-reads the recorded folders and launches into a folder the page snapshot didn't have", async () => {
      mockListRecordedProjectPaths.mockResolvedValueOnce([
        { hostname: "nicks-mac", absolute_path: "/Users/nickball/projects/favourites" },
      ]);
      const { result } = renderHook(() =>
        useTerminalSession(
          { ...descriptor, recordedProjectPaths: [] }, // the stale-page shape
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      expect(mockListRecordedProjectPaths).toHaveBeenCalledWith("idea-1");
      const src = document.querySelectorAll("iframe")[0]?.getAttribute("src") ?? "";
      expect(src).toContain(`cwd=${encodeURIComponent("/Users/nickball/projects/favourites")}`);
      const prompt = new URL(src).searchParams.get("prompt") ?? "";
      expect(prompt).not.toContain("mkdir");
      expect(prompt).toContain("You should already be in /Users/nickball/projects/favourites");
      expect(result.current.cwd).toBe("/Users/nickball/projects/favourites");
    });

    it("a launch carried from the button (payload on the bus) does not re-read — the button already did", async () => {
      mockListRecordedProjectPaths.mockClear();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand: vi.fn() }),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      act(() => {
        result.current.actions.launchFromBus({
          essentials: buildCompactPromptEssentials({
            appUrl: "https://vibecodes.co.uk",
            ideaId: "idea-1",
            ideaTitle: "Recipe Saver",
            mode: "existing",
            repoUrl: null,
            existingPath: "/Users/nick/projects/recipes",
          }),
          cwd: "/Users/nick/projects/recipes",
        });
      });
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });
      expect(mockListRecordedProjectPaths).not.toHaveBeenCalled();
      const src = document.querySelectorAll("iframe")[0]?.getAttribute("src") ?? "";
      expect(src).toContain(`cwd=${encodeURIComponent("/Users/nick/projects/recipes")}`);
    });

    it("keeps the helperToken when the work step already fits alongside it (short title, existing folder)", async () => {
      // Task b563f4da: with the agent-guide step on every fresh browser
      // launch, two real-length tokens no longer leave room for the full
      // work step (the helper token is dropped — see the test above). Short
      // tokens keep this test on its point: when everything fits, the
      // helper token rides.
      const realToken = "x".repeat(120);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => mintResponse({ bridgeToken: realToken, helperToken: realToken })),
      );
      const { result } = renderHook(() =>
        useTerminalSession(
          {
            ...descriptor,
            recordedProjectPaths: [{ absolute_path: "/Users/nick/projects/recipes", hostname: "nicks-mac" }],
          },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      const src = document.querySelectorAll("iframe")[0]?.getAttribute("src") ?? "";
      expect(src).toContain(`helperToken=${encodeURIComponent(realToken)}`);
      const prompt = new URL(src).searchParams.get("prompt") ?? "";
      expect(prompt).toContain("NOT get_my_tasks");
    });

    it("still fires --worktree for the ordinary case: a short recorded folder that fits the cwd param AND another session is already live on the board", async () => {
      // The mint route reports a live sibling (session/route.ts (c.7)).
      vi.stubGlobal("fetch", vi.fn(async () => mintResponse({ isolate: true })));
      const shortPath = "/Users/nick/projects/recipe-saver";
      const { result } = renderHook(() =>
        useTerminalSession(
          {
            ...descriptor,
            recordedProjectPaths: [{ absolute_path: shortPath, hostname: "nicks-mac" }],
          },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      expect(result.current.cwd).toBe(shortPath);

      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src).toContain(`cwd=${encodeURIComponent(shortPath)}`);
      expect(src).toContain("worktree=1");
    });

    // Nick, 28 Aug 2026: the FIRST (only) session on a board must work in the
    // main project folder itself. Isolating it too put a lone session in a
    // throwaway `.claude/worktrees/<id>` copy, whose pwd then got recorded as
    // the project folder and sent every later launch there.
    it("does NOT fire --worktree for the first/only session on a board (mint reports no live sibling)", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => mintResponse({ isolate: false })));
      const shortPath = "/Users/nick/projects/recipe-saver";
      const { result } = renderHook(() =>
        useTerminalSession(
          {
            ...descriptor,
            recordedProjectPaths: [{ absolute_path: shortPath, hostname: "nicks-mac" }],
          },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      // Still opens in the recorded folder — just not in an isolated copy of it.
      expect(src).toContain(`cwd=${encodeURIComponent(shortPath)}`);
      expect(src).not.toContain("worktree=1");
    });

    it("does NOT fire --worktree when the mint response omits the flag entirely (older server)", async () => {
      // Default mintResponse() carries no `isolate` — anything but `true` means "main folder".
      const shortPath = "/Users/nick/projects/recipe-saver";
      const { result } = renderHook(() =>
        useTerminalSession(
          {
            ...descriptor,
            recordedProjectPaths: [{ absolute_path: shortPath, hostname: "nicks-mac" }],
          },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      const src = document.querySelectorAll("iframe")[0].getAttribute("src") ?? "";
      expect(src).not.toContain("worktree=1");
    });
  });

  // Nick, 7 Sep 2026: a Codex "Start new session" (chooser) launch reaches
  // fireLaunchDeepLink with promptPartsRef = { agent: "codex" } only — no
  // pre-built essentials — so resolveLaunchPromptParts builds them fresh. That
  // build was NOT threading the agent, so Codex was handed Claude's
  // board-connect step (`claude mcp add … -s local` / `/mcp`) and ran `claude`
  // instead of connecting. The board-connect copy must follow the chosen agent
  // on this hook path exactly as it already does on the launch-button path.
  // Card 5e654dd1, stage 12 (Reconnect guard test): Reconnect / Resume never
  // sends the start-up message again. A tab that was started fresh still holds
  // the start-up prompt in memory; after it times out, the reattach must fire a
  // resume-shaped link (resume_id, or resume=1) with no `prompt=`. The ONE
  // exception, named in its test: a session with neither a folder nor a
  // conversation id has nothing to resume, so it starts fresh and SAYS SO.
  describe("reconnect guard: Reconnect/Resume never sends the start-up prompt (card 5e654dd1)", () => {
    const REATTACH = "/api/terminal/session/reattach";

    function macBrowser() {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
    }

    async function freshThenTimedOutThenReconnect(reattach: Record<string, unknown>) {
      macBrowser();
      vi.useFakeTimers();
      const utils = setup();
      utils.result.current.containerRef.current = document.createElement("div");
      for (let i = 0; i < 20 && mockTerminals.length === 0; i++) await flushEffects();
      expect(mockTerminals.length).toBeGreaterThan(0);
      await act(async () => {
        await utils.result.current.actions.connect({ autoLaunch: true });
      });
      // Control: the first launch DID carry the start-up prompt.
      const first = document.querySelector("iframe")?.getAttribute("src") ?? "";
      expect(first).toContain("prompt=");
      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      // The link drops, the grace window is spent, and the user clicks Reconnect.
      act(() => latestSocket().simulateAbnormalDrop());
      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      act(() => latestSocket().simulateOpen());
      vi.setSystemTime(Date.now() + RECONNECT_GRACE_MS + 5_000);
      document.querySelectorAll("iframe").forEach((n) => n.remove());
      vi.mocked(global.fetch).mockImplementation(async (url) =>
        url === REATTACH
          ? ({
              ok: true,
              json: async () => ({
                sessionId: "sid-abc123",
                browserToken: "fresh-browser-token",
                bridgeToken: "fresh-bridge-token",
                helperToken: "fresh-helper-token",
                ...reattach,
              }),
            } as unknown as Response)
          : (mintResponse() as unknown as Response),
      );
      await act(async () => {
        utils.result.current.actions.reconnectNow();
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      const links = [...document.querySelectorAll("iframe")].map((n) => n.getAttribute("src") ?? "");
      return { ...utils, links };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it("AC3.1: folder + conversation id → resume_id link, no prompt", async () => {
      const { links } = await freshThenTimedOutThenReconnect({ cwd: "/Users/nick/projects/x", claudeSessionId: "conv-1" });
      expect(links.length).toBeGreaterThan(0);
      for (const src of links) {
        expect(src).toContain(`resume_id=${encodeURIComponent("conv-1")}`);
        expect(src).not.toContain("prompt=");
      }
    });

    it("AC3.2: folder but no conversation id → resume=1 link, no prompt", async () => {
      const { links } = await freshThenTimedOutThenReconnect({ cwd: "/Users/nick/projects/x", claudeSessionId: null });
      expect(links.length).toBeGreaterThan(0);
      for (const src of links) {
        expect(src).toContain("resume=1");
        expect(src).not.toContain("prompt=");
      }
    });

    it("AC3.3: a Resume chosen after a fresh launch in the same tab carries no prompt", async () => {
      macBrowser();
      const { result } = setup();
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });
      expect(document.querySelectorAll("iframe")[0]?.getAttribute("src") ?? "").toContain("prompt=");
      document.querySelectorAll("iframe").forEach((n) => n.remove());
      vi.mocked(global.fetch).mockImplementation(async () => mintResponse({ sessionId: "sid-resumed" }) as unknown as Response);
      act(() => {
        result.current.actions.launchFromBus({ resumeId: "claude-conv-carried", cwd: "/Users/nick/projects/x" });
      });
      await waitFor(() => expect(document.querySelectorAll("iframe").length).toBeGreaterThan(0));
      const src = document.querySelector("iframe")?.getAttribute("src") ?? "";
      expect(src).toContain("resume_id=claude-conv-carried");
      expect(src).not.toContain("prompt=");
    });

    it("no folder but a conversation id → still a resume link (the helper finds the folder), no prompt, no cwd", async () => {
      const { links } = await freshThenTimedOutThenReconnect({ cwd: null, claudeSessionId: "conv-2" });
      expect(links.length).toBeGreaterThan(0);
      for (const src of links) {
        expect(src).toContain(`resume_id=${encodeURIComponent("conv-2")}`);
        expect(src).not.toContain("cwd=");
        expect(src).not.toContain("prompt=");
      }
      expect(toastInfo).not.toHaveBeenCalled();
    });

    it("AC3.6 THE ONE EXCEPTION: no folder and no conversation id → a fresh launch, and Nick is told it started fresh", async () => {
      const { links } = await freshThenTimedOutThenReconnect({ cwd: null, claudeSessionId: null });
      expect(links.length).toBeGreaterThan(0);
      expect(links.some((src) => src.includes("prompt=") && !src.includes("resume"))).toBe(true);
      expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining("fresh session"));
    });
  });

  // Nick, 1 Jan 2027: "Try again" on an ended Antigravity tab opened Claude Code.
  describe("starting again keeps the tab's own program", () => {
    const mintBodies = () =>
      vi
        .mocked(global.fetch)
        .mock.calls.filter(([url]) => url === "/api/terminal/session")
        .map(([, init]) => JSON.parse(String(init?.body)) as { agent?: string });

    it.each(["codex", "antigravity"] as const)("Start again after a %s session ends opens it again", async (agent) => {
      localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand: vi.fn(), autoConnectWhenExpanded: false }),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await act(async () => {
        result.current.actions.launchFromBus({ resumeId: "conv-1", cwd: "/projects/recipe-box", agent });
      });
      await waitFor(() => expect(mintBodies()).toHaveLength(1));
      await flushEffects();
      act(() => result.current.actions.end());
      expect(result.current.state.status).toBe("session-ended");
      await flushEffects();

      await act(async () => {
        result.current.actions.beginBrowserLaunch();
      });
      await waitFor(() => expect(mintBodies()).toHaveLength(2));
      expect(mintBodies().map((b) => b.agent)).toEqual([agent, agent]);
      // A fresh start: the finished conversation is not carried along.
      expect(mintBodies()[1]).not.toHaveProperty("resumeId");

      // A new Claude launch on the same tab is still Claude.
      act(() => result.current.actions.end());
      await flushEffects();
      await act(async () => {
        result.current.actions.launchFromBus({ resumeId: "conv-2", cwd: "/projects/recipe-box" });
      });
      await waitFor(() => expect(mintBodies()).toHaveLength(3));
      expect(mintBodies()[2].agent).toBeUndefined();
    });
  });

  describe("Codex board-connect wiring (Nick, 7 Sep 2026)", () => {
    function promptFromLastIframe(): string {
      const src = document.querySelectorAll("iframe")[0]?.getAttribute("src") ?? "";
      const q = src.split("?")[1] ?? "";
      const raw = new URLSearchParams(q).get("prompt") ?? "";
      return decodeURIComponent(raw.replace(/\+/g, "%20"));
    }

    it("injects Codex's connector commands, not Claude's, for a Codex 'start new session' launch", async () => {
      const { result } = setup();
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true, agent: "codex" });
      });

      const prompt = promptFromLastIframe();
      expect(prompt).toContain("codex mcp add vibecodes");
      expect(prompt).toContain("codex mcp login vibecodes");
      // The Claude command form must never be handed to Codex (the Codex copy
      // may still NAME `claude mcp add` in a "do NOT use" clause, so key off the
      // command's `-s local` form, which only the Claude branch emits).
      expect(prompt).not.toContain("claude mcp add -s local");
    });

    it("still uses Claude's connector commands for a default (claude) launch — unchanged", async () => {
      const { result } = setup();
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      const prompt = promptFromLastIframe();
      expect(prompt).toContain("claude mcp add -s local");
      expect(prompt).not.toContain("codex mcp add");
    });
  });

  // Task b563f4da (docs/browser-agent-guide-bootstrap-ux-design.html): every
  // FRESH browser launch — button payload, dock/chooser hook launch, either
  // agent — carries the agent-guide step; a resume never does.
  describe("agent-guide bootstrap on fresh browser launches (task b563f4da)", () => {
    const folder = "/Users/nick/projects/recipes";
    const promptOfLaunch = (): string => {
      const src = document.querySelectorAll("iframe")[0]?.getAttribute("src") ?? "";
      return new URL(src).searchParams.get("prompt") ?? "";
    };

    async function hookLaunch(agent?: "claude" | "codex"): Promise<string> {
      const { result } = renderHook(() =>
        useTerminalSession(
          { ...descriptor, recordedProjectPaths: [{ absolute_path: folder, hostname: "nicks-mac" }] },
          { enabled: true, expanded: true, requestExpand: vi.fn() },
        ),
      );
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true, agent });
      });
      return promptOfLaunch();
    }

    it("a dock/chooser Claude launch carries no guide step (Claude Code loads CLAUDE.md itself)", async () => {
      const prompt = await hookLaunch();
      expect(prompt).not.toContain(buildGuideBootstrapStep("claude"));
      expect(prompt).not.toContain(buildGuideBootstrapStep("codex"));
      expect(prompt).not.toContain("checkout root");
      expect(prompt).toContain("claude mcp add -s local");
    });

    it("a dock/chooser Codex launch reads AGENTS.md natively (CLAUDE.md as the fallback source)", async () => {
      const prompt = await hookLaunch("codex");
      expect(prompt).toContain(buildGuideBootstrapStep("codex"));
      expect(prompt).not.toContain(buildGuideBootstrapStep("claude"));
      expect(prompt).toContain('agent: "codex"');
    });

    it.each(["claude", "codex"] as const)(
      "%s: a button-built payload and a hook-built launch for the same folder fire the same prompt",
      async (agent) => {
        const hookPrompt = await hookLaunch(agent);
        document.querySelectorAll("iframe").forEach((frame) => frame.remove());

        const { result } = renderHook(() =>
          useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand: vi.fn() }),
        );
        result.current.containerRef.current = document.createElement("div");
        await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
        act(() => {
          // Exactly what launch-claude-code-button.tsx's handleLaunchInBrowser
          // puts on the bus for this state.
          result.current.actions.launchFromBus({
            essentials: buildCompactPromptEssentials({
              appUrl: "https://vibecodes.co.uk",
              ideaId: descriptor.ideaId,
              ideaTitle: descriptor.ideaTitle,
              mode: "existing",
              repoUrl: null,
              existingPath: folder,
              agent,
              guideBootstrap: true,
            }),
            cwd: folder,
            agent,
          });
        });
        await act(async () => {
          await result.current.actions.connect({ autoLaunch: true });
        });
        expect(promptOfLaunch()).toBe(hookPrompt);
        if (agent === "codex") expect(hookPrompt).toContain(buildGuideBootstrapStep("codex"));
        else expect(hookPrompt).not.toContain("checkout root");
      },
    );

    it("a resume carries no bootstrap prompt at all — so no new guide step", async () => {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      const { result } = setup();
      act(() => {
        result.current.actions.launchFromBus({ resumeId: "claude-conv-carried", cwd: folder });
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      await flushEffects();
      const src = document.querySelectorAll("iframe")[0]?.getAttribute("src") ?? "";
      expect(src).toContain("resume_id=claude-conv-carried");
      expect(src).not.toContain("prompt=");
    });
  });

  // Task c4ca2d95 ("Terminal starting model") — the mint response's resolved
  // `model` field must reach the fresh-launch deep link, positioned before
  // `prompt`, and must NEVER reach a resume-shaped link.
  describe("terminal starting model (task c4ca2d95)", () => {
    it("carries the mint response's resolved model on a fresh (prompt-carrying) launch", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => mintResponse({ model: "opus" })),
      );
      const { result } = setup();
      // mountContainer stand-in (that helper is scoped to a sibling describe
      // block) — assigns a detached container directly, same idiom.
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src).toContain("model=opus");
      expect(src).toContain("prompt=");
      expect(src.indexOf("model=")).toBeLessThan(src.indexOf("prompt="));
    });

    it("omits model entirely from the launch link when the mint response doesn't carry one", async () => {
      // Default mintResponse() (no override) never sets `model` — mirrors the
      // "both platform and user are unset" resolution case.
      const { result } = setup();
      // mountContainer stand-in (that helper is scoped to a sibling describe
      // block) — assigns a detached container directly, same idiom.
      result.current.containerRef.current = document.createElement("div");
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));

      await act(async () => {
        await result.current.actions.connect({ autoLaunch: true });
      });

      const iframes = document.querySelectorAll("iframe");
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src).not.toContain("model=");
    });

    it("NEVER carries a model on a resume-shaped launch, even if the mint response somehow carried one (AC-8)", async () => {
      window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
      vi.stubGlobal("navigator", {
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
        maxTouchPoints: 0,
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => mintResponse({ model: "opus" })),
      );
      const { result } = setup();

      act(() => {
        result.current.actions.launchFromBus({
          resumeId: "claude-conv-carried",
          cwd: "/Users/nick/projects/vibe-coding-ideas",
        });
      });
      await waitFor(() => expect(global.fetch).toHaveBeenCalled());
      await flushEffects();

      const iframes = document.querySelectorAll("iframe");
      expect(iframes).toHaveLength(1);
      const src = iframes[0].getAttribute("src") ?? "";
      expect(src).toContain("resume_id=claude-conv-carried");
      expect(src).not.toContain("model=");
    });
  });

  // Card cbe60db5 rework 10 (stuck-pairing watchdog, 2026-08-14 incident): QA
  // root-caused a session stuck forever on "Waiting for your machine to
  // attach" — attachToExisting (reload-reattach/instant-continue, the
  // chooser's Reconnect) and reconnectNow's fresh-attach-reset (bring-back-
  // from-pop-out) both reach status "waiting-to-pair" with launchPhase
  // "idle" and NOTHING re-fires the vibecodes:// deep link, so the existing
  // 8s helperTimerRef (which only bounds a FRESH same-pageview
  // connect({autoLaunch:true}) launch) never engages. `pairingTimedOut`
  // reports the new watchdog's own outcome; the presentational swap to
  // TimeoutPanel is covered separately in terminal-session-view.test.tsx.
  describe("pairing watchdog (stuck 'waiting for your machine to attach')", () => {
    it("a manual connect({autoLaunch:false}) never times out — the one legitimate indefinite wait", async () => {
      vi.useFakeTimers();
      const { result } = setup();
      await act(async () => {
        await result.current.actions.connect({ autoLaunch: false });
      });
      act(() => latestSocket().simulateOpen());
      expect(result.current.state.status).toBe("waiting-to-pair");
      expect(result.current.launchPhase).toBe("idle");

      await act(async () => {
        vi.advanceTimersByTime(RECONNECT_GRACE_MS + 1000);
      });
      expect(result.current.pairingTimedOut).toBe(false);
    });

    it("attachToExisting arms the watchdog — pairingTimedOut fires after RECONNECT_GRACE_MS with no bridge attach", async () => {
      vi.useFakeTimers();
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );
      await act(async () => {
        await Promise.resolve();
      });
      act(() => latestSocket().simulateOpen());
      expect(result.current.state.status).toBe("waiting-to-pair");
      expect(result.current.launchPhase).toBe("idle");
      expect(result.current.pairingTimedOut).toBe(false);

      // Just short of the deadline — still waiting, no false positive.
      await act(async () => {
        vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1000);
      });
      expect(result.current.pairingTimedOut).toBe(false);

      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      expect(result.current.pairingTimedOut).toBe(true);
    });

    it("cancels the watchdog the instant the bridge attaches before the deadline", async () => {
      vi.useFakeTimers();
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );
      await act(async () => {
        await Promise.resolve();
      });
      act(() => latestSocket().simulateOpen());

      await act(async () => {
        vi.advanceTimersByTime(RECONNECT_GRACE_MS / 2);
      });
      act(() => latestSocket().simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");

      // Advance well past the original deadline — a cleared timer must never
      // fire late and flip a now-connected session into "timed out".
      await act(async () => {
        vi.advanceTimersByTime(RECONNECT_GRACE_MS);
      });
      expect(result.current.pairingTimedOut).toBe(false);
    });

    it("reconnectNow's fresh-attach-reset (bring-back-from-pop-out) arms the watchdog when the bridge never returns", async () => {
      vi.useFakeTimers();
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand,
          autoConnectWhenExpanded: false,
          attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
        }),
      );
      await act(async () => {
        await Promise.resolve();
      });
      act(() => latestSocket().simulateOpen());
      act(() => latestSocket().simulateBinaryMessage());
      expect(result.current.state.status).toBe("connected");

      // Bring-back-from-pop-out: this window's own leg was preempted (relay
      // 4001 "preempted") while the popped window took over — decideReconnectNow
      // routes this to "fresh-attach-reset".
      act(() => latestSocket().close(4001, "preempted"));
      expect(result.current.state.status).toBe("error");

      act(() => result.current.actions.reconnectNow());
      expect(result.current.state.status).toBe("connecting");
      act(() => latestSocket().simulateOpen());
      expect(result.current.state.status).toBe("waiting-to-pair");
      expect(result.current.launchPhase).toBe("idle");

      await act(async () => {
        vi.advanceTimersByTime(RECONNECT_GRACE_MS + 1000);
      });
      expect(result.current.pairingTimedOut).toBe(true);
    });
  });

  it("never sends Cmd+K to the session (it opens the search), and leaves Ctrl+K and the rest alone", async () => {
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand: vi.fn() }),
    );
    result.current.containerRef.current = document.createElement("div");
    await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
    const term = mockTerminals[mockTerminals.length - 1] as unknown as {
      keyHandler: (event: KeyboardEvent) => boolean;
    };
    const sends = (init: KeyboardEventInit) => term.keyHandler(new KeyboardEvent("keydown", { key: "k", ...init }));

    expect(sends({ metaKey: true })).toBe(false);
    expect(sends({ metaKey: true, key: "K" })).toBe(false);
    expect(sends({ ctrlKey: true })).toBe(true);
    expect(sends({ ctrlKey: true, metaKey: true })).toBe(true);
    expect(sends({ metaKey: true, shiftKey: true })).toBe(true);
    expect(sends({ metaKey: true, altKey: true })).toBe(true);
    expect(sends({ metaKey: true, key: "b" })).toBe(true);
    expect(sends({})).toBe(true);
  });

  // Split-view focus-sync defect fix (task df7a0134, QA rework — category-1,
  // blocks-release): the accepted repro was real DOM keyboard focus
  // diverging from the "Typing here"/"Watching" indicator with NO listener
  // anywhere catching it, and native Tab order walking straight into the
  // "Watching" pane's real xterm input. These tests exercise the hook's two
  // halves of the fix directly against xterm's own hidden input (the
  // `textarea` the mock Terminal above now exposes, same as real xterm.js):
  // `grabFocus` drives its `tabIndex` (so native Tab can't reach an
  // unfocused pane's input at all), and its real focus/blur events drive
  // `onKeyboardFocusChange` (so anything ELSE that moves DOM focus there —
  // Tab, assistive tech, a stray click — still gets caught). The dock-level
  // consequence (state actually following these signals, including the
  // exact Tab-into-the-watching-pane path) is covered in terminal-dock.test.tsx.
  describe("split-view keyboard-focus ground truth (task df7a0134, QA rework)", () => {
    function mountContainer(result: { current: { containerRef: { current: HTMLDivElement | null } } }) {
      result.current.containerRef.current = document.createElement("div");
    }

    it("leaves the xterm textarea's tabIndex at the native default (0) when grabFocus is true — every single-pane caller (tabs, pop-out) is unaffected", async () => {
      const requestExpand = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand }),
      );
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      const term = mockTerminals[mockTerminals.length - 1] as unknown as { textarea: HTMLTextAreaElement };
      await waitFor(() => expect(term.textarea.tabIndex).toBe(0));
    });

    it("removes the unfocused split pane's terminal from native Tab order (tabIndex -1), and restores it once grabFocus returns — the exact QA repro: Tab must never be able to reach the 'Watching' pane's real input", async () => {
      const requestExpand = vi.fn();
      const { result, rerender } = renderHook(
        ({ grabFocus }: { grabFocus: boolean }) =>
          useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand, grabFocus }),
        { initialProps: { grabFocus: true } },
      );
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      const term = mockTerminals[mockTerminals.length - 1] as unknown as { textarea: HTMLTextAreaElement };
      await waitFor(() => expect(term.textarea.tabIndex).toBe(0));

      // The dock flips `grabFocus` false for the pane that just lost the
      // keyboard (terminal-dock.tsx: `grabFocus={splitActive ? paneSide ===
      // focusedSide : true}`) — this mirrors the "Watching" pane's own
      // props transition. Sequential Tab navigation skips a tabIndex=-1
      // element entirely; it stays reachable by click/chord (programmatic
      // `.focus()` still works at tabIndex=-1).
      rerender({ grabFocus: false });
      await waitFor(() => expect(term.textarea.tabIndex).toBe(-1));

      // Reversible: a later chord/click move makes this pane the focused
      // one again — tabIndex must come back, not get stuck excluded.
      rerender({ grabFocus: true });
      await waitFor(() => expect(term.textarea.tabIndex).toBe(0));
    });

    it("calls onKeyboardFocusChange(true)/(false) on the xterm textarea's OWN real focus/blur — the ground truth path independent of any click handler", async () => {
      const requestExpand = vi.fn();
      const onKeyboardFocusChange = vi.fn();
      const { result } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand, onKeyboardFocusChange }),
      );
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      const term = mockTerminals[mockTerminals.length - 1] as unknown as { textarea: HTMLTextAreaElement };

      // Simulates exactly what a native Tab keypress does to a tabIndex=0
      // element — real DOM focus landing on the terminal's input with no
      // click involved. Before this fix nothing listened for this at all,
      // so the app never found out and the indicator kept lying.
      act(() => term.textarea.dispatchEvent(new FocusEvent("focus")));
      expect(onKeyboardFocusChange).toHaveBeenLastCalledWith(true);

      act(() => term.textarea.dispatchEvent(new FocusEvent("blur")));
      expect(onKeyboardFocusChange).toHaveBeenLastCalledWith(false);
    });

    it("stops calling onKeyboardFocusChange once the hook unmounts (listener cleanup, no stale-closure leak)", async () => {
      const requestExpand = vi.fn();
      const onKeyboardFocusChange = vi.fn();
      const { result, unmount } = renderHook(() =>
        useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand, onKeyboardFocusChange }),
      );
      mountContainer(result);
      await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
      const term = mockTerminals[mockTerminals.length - 1] as unknown as { textarea: HTMLTextAreaElement };

      unmount();
      onKeyboardFocusChange.mockClear();
      term.textarea.dispatchEvent(new FocusEvent("focus"));
      expect(onKeyboardFocusChange).not.toHaveBeenCalled();
    });
  });

// ── pop-out hand-off carries the E2EE key (2 Sep 2026) ─────────────────────────
// The popped window opens its OWN fresh attach; without the session key it
// painted ciphertext and sent its first keystroke as plaintext, which the
// bridge rejects and shuts claude down ("bring-back hangs").
describe("attachExisting + E2EE session key (pop-out fix)", () => {
  function b64(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes));
  }
  async function mountTerminal(result: { current: ReturnType<typeof useTerminalSession> }) {
    result.current.containerRef.current = document.createElement("div");
    await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
    await flushEffects();
  }

  it("with the key handed over, the popped window decrypts the bridge's frames", async () => {
    const key = generateSessionKey();
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, {
        enabled: true,
        expanded: true,
        requestExpand: vi.fn(),
        autoConnectWhenExpanded: false,
        attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token", sessionKey: b64(key) },
      }),
    );
    await mountTerminal(result);
    const terminalsBefore = mockTerminals.length;
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: "0.3.9", e2ee: true }) }));

    const bridgeEnc = new FrameEncryptor(key, DIRECTION_BRIDGE_TO_BROWSER, "sid-popped");
    const frame = await bridgeEnc.encrypt(new TextEncoder().encode("hello from claude"));
    act(() => latestSocket().simulateBinaryMessage(frame));
    // xterm is handed decrypted BYTES (Uint8Array), not a string — decode for the assertion.
    const writtenText = () =>
      (mockTerminals[terminalsBefore - 1].written as unknown as (string | Uint8Array)[])
        .map((w) => (typeof w === "string" ? w : new TextDecoder().decode(w)))
        .join("");
    await waitFor(() => expect(writtenText()).toContain("hello from claude"));
    expect(result.current.state.status).toBe("connected");
    expect(result.current.e2eeActive).toBe(true);
    expect(latestSocket().readyState).toBe(MockWebSocket.OPEN);
  });

  it("with NO key and an encrypting bridge, the attach fails closed (4011) instead of painting ciphertext / sending plaintext", async () => {
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, {
        enabled: true,
        expanded: true,
        requestExpand: vi.fn(),
        autoConnectWhenExpanded: false,
        attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token" },
      }),
    );
    await mountTerminal(result);
    act(() => latestSocket().simulateOpen());
    const socket = latestSocket();
    act(() => socket.onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: "0.3.9", e2ee: true }) }));
    expect(socket.readyState).toBe(MockWebSocket.CLOSED);
    expect(result.current.state.status).toBe("error");
    expect(result.current.state.errorKind).toBe("e2ee-required");
    expect(result.current.state.closeCode).toBe(4011);
  });

  it("the retained pair carries the key so the dock can hand it to a popped window", async () => {
    const key = generateSessionKey();
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, {
        enabled: true,
        expanded: true,
        requestExpand: vi.fn(),
        autoConnectWhenExpanded: false,
        attachExisting: { sessionId: "sid-popped", browserToken: "popped-browser-token", sessionKey: b64(key) },
      }),
    );
    await flushEffects();
    expect(result.current.pair).toEqual({ sessionId: "sid-popped", browserToken: "popped-browser-token", sessionKey: b64(key) });
  });
});

// ── reattach-without-relaunch (1–2 Sep 2026 incident) ─────────────────────────
// A reattach carrying a bridgeToken used to fire the resume deep link
// unconditionally, so the helper forked a SECOND bridge for a session whose
// bridge was still live — the relay preempted the original and its claude was
// killed and resumed on every hard refresh / Reconnect. Now the browser leg
// attaches first and the relaunch waits RELAUNCH_IF_BRIDGE_SILENT_MS for proof
// the bridge is live; the relay's bridge-version replay / peer-reattached
// broadcast / first PTY bytes cancel it.
describe("reattach-without-relaunch (RELAUNCH_IF_BRIDGE_SILENT_MS)", () => {
  const attachExisting = {
    sessionId: "sid-live",
    browserToken: "live-browser-token",
    bridgeToken: "live-bridge-token",
    helperToken: "live-helper-token",
  };

  async function mountUnderFakeTimers(result: { current: ReturnType<typeof useTerminalSession> }) {
    // Same stand-in for the consumer's `<div ref={containerRef} />` as the
    // squashed-reattach block's mountContainer (scoped to that describe).
    result.current.containerRef.current = document.createElement("div");
    // The mocked xterm import resolves through promises, not timers.
    for (let i = 0; i < 20 && mockTerminals.length === 0; i++) await flushEffects();
    expect(mockTerminals.length).toBeGreaterThan(0);
    await flushEffects();
  }

  beforeEach(() => {
    relaunchWait.ms = 3_000;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    relaunchWait.ms = 0;
  });

  it("does NOT relaunch when the relay replays the bridge-version frame (bridge is live)", async () => {
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, {
        enabled: true,
        expanded: true,
        requestExpand: vi.fn(),
        autoConnectWhenExpanded: false,
        attachExisting,
      }),
    );
    await mountUnderFakeTimers(result);
    act(() => latestSocket().simulateOpen());
    // Proof of a live bridge arrives well inside the wait.
    act(() => latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: "0.3.9" }) }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(result.current.launchPhase).toBe("idle");
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    // The browser leg itself attached normally.
    expect(mockSockets).toHaveLength(1);
  });

  it("does NOT relaunch when PTY bytes arrive (bridge is live and streaming)", async () => {
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, {
        enabled: true,
        expanded: true,
        requestExpand: vi.fn(),
        autoConnectWhenExpanded: false,
        attachExisting,
      }),
    );
    await mountUnderFakeTimers(result);
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().simulateBinaryMessage());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(result.current.state.status).toBe("connected");
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
  });

  it("DOES relaunch (resume-shaped) once the wait passes with no proof of a bridge", async () => {
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, {
        enabled: true,
        expanded: true,
        requestExpand: vi.fn(),
        autoConnectWhenExpanded: false,
        attachExisting: { ...attachExisting, cwd: "/Users/nick/proj", claudeSessionId: "0bc13560-640f-4a32-b391-5bb830ddf038" },
      }),
    );
    await mountUnderFakeTimers(result);
    act(() => latestSocket().simulateOpen());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_900);
    });
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(result.current.launchPhase).toBe("opening");
    const src = document.querySelector("iframe")?.getAttribute("src") ?? "";
    expect(src.startsWith("vibecodes://launch?")).toBe(true);
    expect(src).toContain("session=sid-live");
    expect(src).toContain(`token=${encodeURIComponent("live-bridge-token")}`);
    expect(src).toContain("resume_id=0bc13560-640f-4a32-b391-5bb830ddf038");
  });

  it("a superseding attach cancels the earlier attach's pending relaunch (no double fire)", async () => {
    const { result, rerender } = renderHook(
      ({ ae }: { ae: AttachExistingPair }) =>
        useTerminalSession(descriptor, {
          enabled: true,
          expanded: true,
          requestExpand: vi.fn(),
          autoConnectWhenExpanded: false,
          attachExisting: ae,
        }),
      { initialProps: { ae: attachExisting } },
    );
    await mountUnderFakeTimers(result);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    rerender({ ae: { ...attachExisting, sessionId: "sid-live-2", bridgeToken: "live-bridge-token-2" } });
    await flushEffects();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    const iframes = document.querySelectorAll("iframe");
    expect(iframes).toHaveLength(1);
    expect(iframes[0].getAttribute("src") ?? "").toContain("session=sid-live-2");
  });
});

// ── Card 6b2cb8ac ────────────────────────────────────────────────────────────
describe("helper answered / machine names (card 6b2cb8ac)", () => {
  function pairedMac() {
    window.localStorage.setItem("vibecodes:terminal:paired-v1", "1");
    vi.stubGlobal("navigator", {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
      maxTouchPoints: 0,
    });
  }
  async function mount(result: { current: ReturnType<typeof useTerminalSession> }) {
    result.current.containerRef.current = document.createElement("div");
    await waitFor(() => expect(mockTerminals.length).toBeGreaterThan(0));
  }
  beforeEach(() => {
    clearMachineIdentity();
  });
  afterEach(() => {
    clearMachineIdentity();
    document.querySelectorAll("iframe").forEach((f) => f.remove());
  });

  // Regression test 12 (cause F): the 8s "Couldn't reach the helper on this
  // Mac" timer used to be cleared only by PTY bytes, so an agent that died at
  // once (0 bytes) showed that message although the helper had answered.
  it("the bridge's hello (bridge-version) clears the 8s helper timer — no helper-timeout", async () => {
    pairedMac();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand: vi.fn() }),
    );
    await mount(result);
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: true });
    });
    expect(result.current.launchPhase).toBe("opening");
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: "0.3.25" }) }));
    expect(result.current.launchPhase).toBe("idle");
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    expect(result.current.launchPhase).not.toBe("helper-timeout");
  });

  // Regression test 18: a name is remembered only for a session launched
  // from this browser (it fired the deep link to THIS Mac's helper). An
  // attach to a session running on another Mac used to add that Mac's name,
  // and the page then treated the other Mac's folder as this one's.
  it("remembers the Mac's name for a session launched from this browser", async () => {
    pairedMac();
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, { enabled: true, expanded: true, requestExpand: vi.fn() }),
    );
    await mount(result);
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: true });
    });
    act(() => latestSocket().simulateOpen());
    act(() =>
      latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: "0.3.25", host: "Nicks-Mac-mini.local" }) }),
    );
    expect(getMachineIdentities()).toContain("Nicks-Mac-mini.local");
  });

  it("does NOT remember another Mac's name when attaching to its live session (machine_label still recorded)", async () => {
    // A live bridge answers well inside the relaunch wait, so no deep link
    // is fired from this browser (see reattach-without-relaunch below).
    relaunchWait.ms = 3_000;
    onTestFinished(() => {
      relaunchWait.ms = 0;
    });
    const { result } = renderHook(() =>
      useTerminalSession(descriptor, {
        enabled: true,
        expanded: true,
        requestExpand: vi.fn(),
        autoConnectWhenExpanded: false,
        attachExisting: { sessionId: "sid-other-mac", browserToken: "b", bridgeToken: "br", helperToken: "h" },
      }),
    );
    await mount(result);
    act(() => latestSocket().simulateOpen());
    act(() =>
      latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: "0.3.25", host: "Nicks-MacBook-Pro.local" }) }),
    );
    expect(getMachineIdentities()).not.toContain("Nicks-MacBook-Pro.local");
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/terminal/session/sid-other-mac",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ machineLabel: "Nicks-MacBook-Pro.local" }) }),
    );
  });

  it("a bridge-cwd frame sets the session folder without a PATCH", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    vi.mocked(global.fetch).mockClear();
    act(() => latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-cwd", cwd: "/Users/you/code/repo" }) }));
    expect(result.current.cwd).toBe("/Users/you/code/repo");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("a 1000 pty-exit before any output on an old helper reads as 'stopped straight away'", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.actions.connect({ autoLaunch: false });
    });
    act(() => latestSocket().simulateOpen());
    act(() => latestSocket().onmessage?.({ data: JSON.stringify({ t: "bridge-version", v: "0.3.24" }) }));
    act(() => latestSocket().close(1000, "pty-exit"));
    expect(result.current.state.endedReason).toBe("agent-stopped-early");
    expect(result.current.state.endedDetail).toBe("old-helper");
  });
});
});
