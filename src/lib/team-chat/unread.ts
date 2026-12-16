/**
 * Does this message count as unread for me? Not what I typed on the website, but yes my own AI
 * session's posts and what I sent from Telegram (I haven't seen them on the website). One rule for
 * every place that counts; the server summary in src/actions/team-chat.ts must say the same thing.
 */
export function countsAsUnread(message: { author_id: string; posted_via: string }, me: string): boolean {
  return message.author_id !== me || message.posted_via === "ai_session" || message.posted_via === "telegram";
}
