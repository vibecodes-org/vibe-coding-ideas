import { after } from "next/server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { isTelegramEnabled, verifyBearer } from "@/lib/chat-apps/telegram/config";
import { processDeliveries } from "@/lib/chat-apps/deliver";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The database pings this when a chat message needs sending to a chat app, and once a minute to
 * catch anything missed. It answers at once and does the sending after the reply.
 * Same secret as the notification email address, compared in constant time.
 */
export async function POST(request: Request) {
  if (!isTelegramEnabled()) return new Response("Not found", { status: 404 });
  if (!verifyBearer(request.headers.get("authorization"), process.env.NOTIFICATION_WEBHOOK_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  after(async () => {
    try {
      await processDeliveries(createServiceRoleClient());
    } catch (e) {
      logger.error("chat app delivery run failed", { error: e instanceof Error ? e.message : String(e) });
    }
  });
  return new Response("accepted", { status: 202 });
}
