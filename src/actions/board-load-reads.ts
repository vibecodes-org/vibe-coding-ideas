"use server";

import { logger } from "@/lib/logger";
import { getViewerTerminalSettings, type ViewerTerminalSettings } from "@/actions/viewer-terminal-settings";
import { getTeamChatSummary, listMyChatSessions, getMyChatAppGuess, type TeamChatSummary } from "@/actions/team-chat";
import { getUserRecentBoards, type RecentBoard } from "@/actions/board";

/**
 * One read-only server action for everything a board asks the server on load.
 * Next.js runs a client's server actions one at a time, so these five lookups
 * used to queue ahead of the AI Team tab's role matching (card 1174, stage 2).
 *
 * It only calls the existing read actions, each of which does its own
 * sign-in check and reads only what the signed-in person can already read.
 * Each slice settles on its own: `{ ok: false }` means that one read failed
 * and its caller uses the fallback it always had.
 */
export type LoadSlice<T> = { ok: true; value: T } | { ok: false };

export type BoardLoadReads = {
  viewerSettings: LoadSlice<ViewerTerminalSettings>;
  chatSummary: LoadSlice<TeamChatSummary>;
  chatSessions: LoadSlice<Awaited<ReturnType<typeof listMyChatSessions>>>;
  chatAppGuess: LoadSlice<Awaited<ReturnType<typeof getMyChatAppGuess>>>;
  recentBoards: LoadSlice<RecentBoard[]>;
};

async function settle<T>(name: string, run: () => Promise<T>): Promise<LoadSlice<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    logger.warn("Board load reads: one read failed", {
      name,
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false };
  }
}

export async function getBoardLoadReads(ideaId: string): Promise<BoardLoadReads> {
  const [viewerSettings, chatSummary, chatSessions, chatAppGuess, recentBoards] = await Promise.all([
    settle("viewerSettings", () => getViewerTerminalSettings()),
    settle("chatSummary", () => getTeamChatSummary(ideaId)),
    settle("chatSessions", () => listMyChatSessions(ideaId)),
    settle("chatAppGuess", () => getMyChatAppGuess()),
    settle("recentBoards", () => getUserRecentBoards()),
  ]);
  return { viewerSettings, chatSummary, chatSessions, chatAppGuess, recentBoards };
}
