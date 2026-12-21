import { describe, it, expect, vi, beforeEach } from "vitest";

const getBoardLoadReads = vi.fn();
vi.mock("@/actions/board-load-reads", () => ({ getBoardLoadReads: (...a: unknown[]) => getBoardLoadReads(...a) }));

import { readBoardLoad, boardIdeaIdFromPath, resetBoardLoadReadsForTests } from "./board-load-reads-client";

const IDEA = "11111111-2222-4333-8444-555555555555";

function bundle() {
  return {
    viewerSettings: { ok: true, value: { marker: "viewer" } },
    chatSummary: { ok: true, value: { unreadCount: 3 } },
    chatSessions: { ok: true, value: { ok: true, sessions: [] } },
    chatAppGuess: { ok: true, value: { ok: true, recentEnough: true } },
    recentBoards: { ok: true, value: [{ ideaId: IDEA }] },
  };
}

describe("board load reads (card 1174 stage 2)", () => {
  beforeEach(() => {
    getBoardLoadReads.mockReset();
    resetBoardLoadReadsForTests();
  });

  it("finds the board id in a board path", () => {
    expect(boardIdeaIdFromPath(`/ideas/${IDEA}/board`)).toBe(IDEA);
    expect(boardIdeaIdFromPath(`/ideas/${IDEA}`)).toBeNull();
    expect(boardIdeaIdFromPath("/dashboard")).toBeNull();
  });

  it("answers every slice from ONE server call", async () => {
    getBoardLoadReads.mockResolvedValue(bundle());
    const [a, b, c, d, e] = await Promise.all([
      readBoardLoad(IDEA, "viewerSettings"),
      readBoardLoad(IDEA, "chatSummary"),
      readBoardLoad(IDEA, "chatSessions"),
      readBoardLoad(IDEA, "chatAppGuess"),
      readBoardLoad(IDEA, "recentBoards"),
    ]);
    expect(getBoardLoadReads).toHaveBeenCalledTimes(1);
    expect(getBoardLoadReads).toHaveBeenCalledWith(IDEA);
    expect(a).toEqual({ marker: "viewer" });
    expect(b).toEqual({ unreadCount: 3 });
    expect(c).toEqual({ ok: true, sessions: [] });
    expect(d).toEqual({ ok: true, recentEnough: true });
    expect(e).toEqual([{ ideaId: IDEA }]);
  });

  it("hands each one-shot slice out once, so later refreshes go to the server", async () => {
    getBoardLoadReads.mockResolvedValue(bundle());
    await readBoardLoad(IDEA, "chatSummary");
    expect(await readBoardLoad(IDEA, "chatSummary")).toBe(undefined);
  });

  it("rejects when one slice failed, leaving the others usable", async () => {
    const b = bundle();
    (b as Record<string, unknown>).chatSummary = { ok: false };
    getBoardLoadReads.mockResolvedValue(b);
    await expect(readBoardLoad(IDEA, "chatSummary")).rejects.toThrow();
    await expect(readBoardLoad(IDEA, "recentBoards")).resolves.toEqual([{ ideaId: IDEA }]);
  });

  it("treats a failed slice as used: first read rejects, later reads resolve undefined so callers ask the server", async () => {
    const b = bundle();
    (b as Record<string, unknown>).chatSummary = { ok: false };
    (b as Record<string, unknown>).viewerSettings = { ok: false };
    getBoardLoadReads.mockResolvedValue(b);
    await expect(readBoardLoad(IDEA, "chatSummary")).rejects.toThrow();
    await expect(readBoardLoad(IDEA, "chatSummary")).resolves.toBeUndefined();
    await expect(readBoardLoad(IDEA, "viewerSettings")).rejects.toThrow();
    await expect(readBoardLoad(IDEA, "viewerSettings")).resolves.toBeUndefined();
    expect(getBoardLoadReads).toHaveBeenCalledTimes(1);
  });

  it("rejects every slice when the whole call fails, and lets a later call retry", async () => {
    getBoardLoadReads.mockRejectedValueOnce(new Error("boom"));
    await expect(readBoardLoad(IDEA, "chatSessions")).rejects.toThrow("boom");
    getBoardLoadReads.mockResolvedValue(bundle());
    await expect(readBoardLoad(IDEA, "viewerSettings")).resolves.toEqual({ marker: "viewer" });
    expect(getBoardLoadReads).toHaveBeenCalledTimes(2);
  });
});

describe("viewer settings on a board page", () => {
  it("come from the board's one call, not their own", async () => {
    vi.resetModules();
    getBoardLoadReads.mockReset();
    const own = vi.fn();
    vi.doMock("@/actions/viewer-terminal-settings", () => ({ getViewerTerminalSettings: own }));
    vi.doMock("@/actions/board-load-reads", () => ({ getBoardLoadReads: () => getBoardLoadReads() }));
    getBoardLoadReads.mockResolvedValue({
      ...bundle(),
      viewerSettings: { ok: true, value: { viewerModel: { ok: true, value: "opus" } } },
    });
    window.history.pushState({}, "", `/ideas/${IDEA}/board`);
    const mod = await import("./viewer-terminal-settings-client");
    expect(await mod.readSharedSetting("viewerModel")).toBe("opus");
    expect(own).not.toHaveBeenCalled();
    expect(getBoardLoadReads).toHaveBeenCalledTimes(1);
    window.history.pushState({}, "", "/");
  });
});

describe("viewer settings after a failed part of the board call", () => {
  it("first lookup falls back, a later one calls the plain settings action", async () => {
    vi.resetModules();
    getBoardLoadReads.mockReset();
    const own = vi.fn().mockResolvedValue({ viewerModel: { ok: true, value: "haiku" } });
    vi.doMock("@/actions/viewer-terminal-settings", () => ({ getViewerTerminalSettings: own }));
    vi.doMock("@/actions/board-load-reads", () => ({ getBoardLoadReads: () => getBoardLoadReads() }));
    getBoardLoadReads.mockResolvedValue({ ...bundle(), viewerSettings: { ok: false } });
    window.history.pushState({}, "", `/ideas/${IDEA}/board`);
    const mod = await import("./viewer-terminal-settings-client");
    await expect(mod.readSharedSetting("viewerModel")).rejects.toThrow();
    expect(own).not.toHaveBeenCalled();
    expect(await mod.readSharedSetting("viewerModel")).toBe("haiku");
    expect(own).toHaveBeenCalledTimes(1);
    expect(getBoardLoadReads).toHaveBeenCalledTimes(1);
    window.history.pushState({}, "", "/");
  });
});
