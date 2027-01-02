import { useSyncExternalStore } from "react";

// What this tab has marked as read since it loaded. Saving a read mark doesn't reload
// the page's data (card 677c6ddf), so a list drawn by the server, or the older copy
// Back shows, would keep its unread dots. Anything drawing `read` from the server
// checks here too. Only saved marks are recorded, so a failed save leaves the dot.

type Notification = { id: string; user_id: string; created_at: string; read: boolean };

const NONE = { ids: new Set<string>(), allUpTo: new Map<string, number>() };
let marked = NONE;
const listeners = new Set<() => void>();

function change(next: typeof NONE) {
  marked = next;
  listeners.forEach((listener) => listener());
}

export function recordRead(id: string) {
  change({ ...marked, ids: new Set(marked.ids).add(id) });
}

/** "Mark all read" covers one person's notifications up to the newest they had then. */
export function recordAllRead(newest: { user_id: string; created_at: string } | null) {
  if (!newest) return;
  change({ ...marked, allUpTo: new Map(marked.allUpTo).set(newest.user_id, Date.parse(newest.created_at)) });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells whether a notification is read, by the server's copy or by this tab since. */
export function useIsRead() {
  const { ids, allUpTo } = useSyncExternalStore(subscribe, () => marked, () => NONE);
  return (n: Notification) =>
    n.read || ids.has(n.id) || Date.parse(n.created_at) <= (allUpTo.get(n.user_id) ?? -Infinity);
}
