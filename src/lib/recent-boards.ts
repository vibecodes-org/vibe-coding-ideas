export interface RecentBoardIdea {
  id: string;
  title: string;
  updated_at: string;
}

export interface RecentBoardEntry {
  ideaId: string;
  title: string;
  lastActivity: string;
}

/**
 * Build the board picker list: only ideas that have a board, each with its
 * newest card activity (falling back to the idea's own updated_at), newest first.
 * Pure so the sort and fallback can be unit-tested.
 */
export function buildRecentBoards(
  ideas: Iterable<RecentBoardIdea>,
  ideaIdsWithBoards: ReadonlySet<string>,
  latestTaskActivity: ReadonlyMap<string, string>
): RecentBoardEntry[] {
  const boards: RecentBoardEntry[] = [];
  for (const idea of ideas) {
    if (!ideaIdsWithBoards.has(idea.id)) continue;
    boards.push({
      ideaId: idea.id,
      title: idea.title,
      lastActivity: latestTaskActivity.get(idea.id) ?? idea.updated_at,
    });
  }
  boards.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  return boards;
}
