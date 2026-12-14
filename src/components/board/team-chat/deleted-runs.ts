import type { TeamChatMessageRow } from "@/lib/team-chat/post";

export type ChatEntry =
  | { kind: "message"; message: TeamChatMessageRow; prev: TeamChatMessageRow | undefined; newDay: boolean }
  | { kind: "deleted-run"; messages: TeamChatMessageRow[]; newDay: boolean };

function sameDay(a: string, b: string): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

/**
 * Turns the message list into display entries. Two or more deleted messages in a row become one
 * "deleted-run" entry (shown as "N messages deleted", whoever wrote them). A single deleted message
 * stays a normal message. A run is broken by: any live message, a new day (the day line must show),
 * the unread marker, and the highlighted search-context message (so it can still be found).
 * Computed from the list on every render, so a live delete simply re-groups.
 */
export function buildChatEntries(
  items: TeamChatMessageRow[],
  opts: { highlightId?: string | null; newFromId?: string | null } = {}
): ChatEntry[] {
  const entries: ChatEntry[] = [];
  let run: TeamChatMessageRow[] = [];
  let runNewDay = false;
  let runStart = 0;

  const flush = () => {
    if (run.length >= 2) {
      entries.push({ kind: "deleted-run", messages: run, newDay: runNewDay });
    } else if (run.length === 1) {
      entries.push({
        kind: "message",
        message: run[0],
        prev: runNewDay ? undefined : items[runStart - 1],
        newDay: runNewDay,
      });
    }
    run = [];
  };

  items.forEach((m, i) => {
    const prevRaw = items[i - 1];
    const newDay = !prevRaw || !sameDay(prevRaw.created_at, m.created_at);
    const standalone = m.id === opts.highlightId;
    if (m.deleted_at && !standalone) {
      if (run.length > 0 && (newDay || m.id === opts.newFromId)) flush();
      if (run.length === 0) {
        runNewDay = newDay;
        runStart = i;
      }
      run.push(m);
      return;
    }
    flush();
    entries.push({ kind: "message", message: m, prev: newDay ? undefined : prevRaw, newDay });
  });
  flush();
  return entries;
}
