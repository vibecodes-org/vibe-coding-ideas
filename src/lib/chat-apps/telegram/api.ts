import { getTelegramBotToken } from "./config";

export type TelegramOutcome =
  | { kind: "ok"; result: unknown }
  | { kind: "rate_limited"; retryAfterSec: number }
  | { kind: "blocked" } // 403: the person blocked the bot
  | { kind: "retry" } // 5xx or network failure before anything was sent
  | { kind: "unknown" } // timed out after sending: never resend
  | { kind: "failed"; code: number; description: string };

const REQUEST_TIMEOUT_MS = 10_000;
/** Sending picture bytes takes longer than a text message. */
const UPLOAD_TIMEOUT_MS = 30_000;

/** Bytes to send along with a call; the payload refers to each one as "attach://<field>". */
export type TelegramFiles = Record<string, { blob: Blob; filename: string }>;

/** Calls one Telegram method. Never throws. The bot key is read here and never logged. */
export async function callTelegram(
  method: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  files?: TelegramFiles
): Promise<TelegramOutcome> {
  const token = getTelegramBotToken();
  if (!token) return { kind: "failed", code: 0, description: "not configured" };
  let res: Response;
  try {
    const uploading = files && Object.keys(files).length > 0;
    let init: RequestInit;
    if (uploading) {
      // Multipart: plain values as text, lists and objects as JSON, and each file by its field name.
      const form = new FormData();
      for (const [k, v] of Object.entries(payload)) form.append(k, typeof v === "string" ? v : JSON.stringify(v));
      for (const [field, f] of Object.entries(files)) form.append(field, f.blob, f.filename);
      init = { method: "POST", body: form, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) };
    } else {
      init = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      };
    }
    res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, init);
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
