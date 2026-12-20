/**
 * The one order of the team chat name list: people, then the person's own sessions, then AI agents.
 * Used by the website's @ list and the Telegram /team list, so the two cannot drift apart.
 */
export type OrderedMention<U, S> = { kind: "user"; user: U } | { kind: "session"; session: S };

export function orderMentions<U extends { is_bot: boolean }, S>(users: U[], sessions: S[]): OrderedMention<U, S>[] {
  return [
    ...users.filter((u) => !u.is_bot).map((user) => ({ kind: "user" as const, user })),
    ...sessions.map((session) => ({ kind: "session" as const, session })),
    ...users.filter((u) => u.is_bot).map((user) => ({ kind: "user" as const, user })),
  ];
}
