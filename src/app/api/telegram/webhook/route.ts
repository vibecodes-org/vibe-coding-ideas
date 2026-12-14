import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isTelegramEnabled, verifyTelegramSecret } from "@/lib/chat-apps/telegram/config";
import { handleTelegramUpdate, type TelegramUpdate } from "@/lib/chat-apps/inbound";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY_BYTES = 256 * 1024;

/**
 * Telegram calls this for every message sent to the bot. The secret header is checked first and the
 * body is not read until it matches. With no bot key set it refuses everything.
 */
export async function POST(request: Request) {
  if (!isTelegramEnabled()) return new Response("Not found", { status: 404 });
  if (!verifyTelegramSecret(request.headers.get("x-telegram-bot-api-secret-token"))) {
    return new Response("Unauthorized", { status: 401 });
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new Response("Too large", { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return new Response("Too large", { status: 413 });
  let update: TelegramUpdate;
  try {
    update = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (typeof update?.update_id !== "number") return new Response("Bad request", { status: 400 });
  await handleTelegramUpdate(createServiceRoleClient(), update);
  // Always 200 once accepted: Telegram would otherwise keep re-sending the same update.
  return new Response("ok", { status: 200 });
}
