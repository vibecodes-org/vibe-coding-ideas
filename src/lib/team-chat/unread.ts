/**
 * Does this message count as unread for me? Not my own typing, but yes my own AI session's posts
 * (they are written under my name and I haven't seen them). One rule for every place that counts.
 */
export function countsAsUnread(message: { author_id: string; posted_via: string }, me: string): boolean {
  return message.author_id !== me || message.posted_via === "ai_session";
}
