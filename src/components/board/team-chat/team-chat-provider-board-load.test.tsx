import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, cleanup } from "@testing-library/react";

// Card 1174, stage 2: on a board page the chat's first three lookups come from the board's one
// load call, not three server actions of their own (they queue one after another in the browser).

const IDEA = "11111111-2222-4333-8444-555555555555";

const chat = vi.hoisted(() => ({
  getTeamChatSummary: vi.fn(),
  loadTeamChat: vi.fn().mockResolvedValue([]),
  touchTeamChat: vi.fn().mockResolvedValue({ readUpToId: null, gap: false, missingAt: null }),
  sendTeamChatMessage: vi.fn(),
  editTeamChatMessage: vi.fn(),
  deleteTeamChatMessage: vi.fn(),
  searchTeamChat: vi.fn(),
  getTeamChatContext: vi.fn(),
  listMyChatSessions: vi.fn(),
  getMyChatAppGuess: vi.fn(),
}));
vi.mock("@/actions/team-chat", () => chat);

const bundle = vi.hoisted(() => ({ getBoardLoadReads: vi.fn() }));
vi.mock("@/actions/board-load-reads", () => bundle);

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const channel: Record<string, unknown> = {};
    channel.on = () => channel;
    channel.subscribe = () => channel;
    const rows: Record<string, unknown> = {};
    for (const k of ["select", "eq", "order"]) rows[k] = () => rows;
    rows.limit = () => Promise.resolve({ data: [], error: null });
    return { channel: () => channel, removeChannel: vi.fn(), from: () => rows };
  },
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

import { TeamChatProvider } from "./team-chat-provider";
import { resetBoardLoadReadsForTests } from "@/lib/board-load-reads-client";

const summary = { lastReadAt: "2026-12-09T00:00:00Z", unreadCount: 4, here: [], away: [], agentCount: 0 };

function mount() {
  return render(
    <TeamChatProvider ideaId={IDEA} currentUserId="me" isOwner mentionable={[]} cards={[]}>
      <div />
    </TeamChatProvider>
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetBoardLoadReadsForTests();
  window.localStorage.clear();
  chat.touchTeamChat.mockResolvedValue({ readUpToId: null, gap: false, missingAt: null });
  chat.getTeamChatSummary.mockResolvedValue(summary);
  chat.listMyChatSessions.mockResolvedValue({ ok: true, sessions: [] });
  chat.getMyChatAppGuess.mockResolvedValue({ ok: true, recentEnough: false });
  bundle.getBoardLoadReads.mockResolvedValue({
    viewerSettings: { ok: false },
    chatSummary: { ok: true, value: summary },
    chatSessions: { ok: true, value: { ok: true, sessions: [] } },
    chatAppGuess: { ok: true, value: { ok: true, recentEnough: true } },
    recentBoards: { ok: true, value: [] },
  });
});
afterEach(() => {
  cleanup();
  window.history.pushState({}, "", "/");
});

describe("chat load reads on a board page", () => {
  it("makes no server call of its own for the summary, sessions or app guess", async () => {
    window.history.pushState({}, "", `/ideas/${IDEA}/board`);
    await act(async () => { mount(); });
    await act(async () => { await Promise.resolve(); });
    expect(bundle.getBoardLoadReads).toHaveBeenCalledTimes(1);
    expect(chat.getTeamChatSummary).not.toHaveBeenCalled();
    expect(chat.listMyChatSessions).not.toHaveBeenCalled();
    expect(chat.getMyChatAppGuess).not.toHaveBeenCalled();
  });

  it("still asks the server directly on any other page", async () => {
    window.history.pushState({}, "", "/somewhere-else");
    await act(async () => { mount(); });
    await act(async () => { await Promise.resolve(); });
    expect(bundle.getBoardLoadReads).not.toHaveBeenCalled();
    expect(chat.getTeamChatSummary).toHaveBeenCalledTimes(1);
    expect(chat.listMyChatSessions).toHaveBeenCalledTimes(1);
    expect(chat.getMyChatAppGuess).toHaveBeenCalledTimes(1);
  });

  it("does not read the summary a second time when the tab becomes visible right after load", async () => {
    window.history.pushState({}, "", `/ideas/${IDEA}/board`);
    await act(async () => { mount(); });
    await act(async () => { await Promise.resolve(); });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    await act(async () => { await Promise.resolve(); });
    expect(chat.getTeamChatSummary).not.toHaveBeenCalled();
    // The write that saves "here now" still runs.
    expect(chat.touchTeamChat).toHaveBeenCalled();
  });

  it("still refreshes the summary on a beat once the last read is old", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      window.history.pushState({}, "", `/ideas/${IDEA}/board`);
      await act(async () => { mount(); });
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      expect(chat.getTeamChatSummary).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
