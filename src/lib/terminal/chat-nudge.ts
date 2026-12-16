import { mintControlToken } from "../../../terminal/shared/session-token.mjs";
import { relayHttpBaseUrl } from "@/lib/terminal/relay-http";
import { logger } from "@/lib/logger";

/**
 * Tells one session's Mac app to look for a chat message now (card 1158). The nudge carries
 * nothing: no text, no ids. The app asks the website itself and the website decides whether
 * anything may be typed, so a lost or repeated nudge costs nothing (the app also checks at each
 * turn end, on wake and every few minutes).
 *
 * Returns how many connections were reached, or null when the relay could not be asked.
 * Never throws and never logs the session id beyond a short prefix.
 */
export async function nudgeSessionForChat(ownerId: string, sid: string): Promise<number | null> {
  const secret = process.env.TERMINAL_SESSION_SECRET?.trim();
  if (!secret) return null;
  try {
    const control = await mintControlToken({ sub: ownerId, sid, secret });
    const res = await fetch(`${relayHttpBaseUrl()}/nudge?session=${encodeURIComponent(sid)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${control}` },
      // The caller waits for this (a serverless request may stop right after it answers), so it must be short.
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { reached?: number } | null;
    return typeof body?.reached === "number" ? body.reached : null;
  } catch (e) {
    logger.warn("Chat nudge failed", { error: e instanceof Error ? e.message : "unknown" });
    return null;
  }
}
