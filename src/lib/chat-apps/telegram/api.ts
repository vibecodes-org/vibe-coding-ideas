import { getTelegramBotToken } from "./config";

export type TelegramOutcome =
  | { kind: "ok"; result: unknown }
  | { kind: "rate_limited"; retryAfterSec: number }
  | { kind: "blocked" } // 403: the person blocked the bot
  | { kind: "retry" } // 5xx or network failure before anything was sent
  | { kind: "unknown" } // timed out after sending: never resend
  | { kind: "failed"; code: number; description: string };

const REQUEST_TIMEOUT_MS = 10_000;

/** Calls one Telegram method. Never throws. The bot key is read here and never logged. */
export async function callTelegram(
  method: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch
): Promise<TelegramOutcome> {
  const token = getTelegramBotToken();
  if (!token) return { kind: "failed", code: 0, description: "not configured" };
  let res: Response;
  try {
    res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    // A timeout may have happened after Telegram accepted the message: do not resend.
    if (name === "TimeoutError" || name === "AbortError") return { kind: "unknown" };
    return { kind: "retry" };
  }
  let json: { ok?: boolean; result?: unknown; error_code?: number; description?: string; parameters?: { retry_after?: number } } = {};
  try {
    json = await res.json();
  } catch {
    // fall through to the status code
  }
  if (res.ok && json.ok) return { kind: "ok", result: json.result };
  const code = json.error_code ?? res.status;
  if (code === 429) return { kind: "rate_limited", retryAfterSec: json.parameters?.retry_after ?? 5 };
  if (code === 403) return { kind: "blocked" }; // match on the code, not the words
  if (code >= 500) return { kind: "retry" };
  return { kind: "failed", code, description: json.description ?? "" };
}
