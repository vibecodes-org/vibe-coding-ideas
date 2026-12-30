// Terminal session NAME: a session names its own tab (card e90cd22f).
//
// `POST { sid, token, name? }`, called by the bridge.
//   - With `name`: cleans it and saves it as the session's automatic name.
//   - Without: changes nothing, only answers what the session is called.
// Either way it answers `{ named, typed, ownName }`: `named` when the session
// has any name (typed, automatic or its card's title), `typed` when a person
// typed one. `ownName` is the automatic name when the session should keep it up
// to date as the work changes. It is null when a person typed a name, and for a
// session launched from a card, which only changes its name when asked.
//
// It can only ever set `auto_name`, never `display_name`, so a name a person
// typed always wins. An ended or expired session is refused with 409.
//
// AUTH: the bridge's own session token (src/lib/terminal/bridge-session-auth.ts).
// The session and its owner come from the checked token and the session row,
// never from anything else in the request. The name itself is never logged.

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { authorizeBridgeSession } from "@/lib/terminal/bridge-session-auth";
import { cleanAutoName } from "@/lib/terminal/display-name";
import type { Database } from "@/types/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NAME_COLUMNS = "display_name, auto_name, task_title";

const BodySchema = z.object({
  sid: z.string().min(1).max(128),
  token: z.string().min(1).max(4096),
  name: z.string().max(1000).optional(),
});

export async function POST(req: Request) {
  try {
    const secret = process.env.TERMINAL_SESSION_SECRET;
    if (!secret) {
      logger.error("Terminal session name failed: TERMINAL_SESSION_SECRET not configured");
      return NextResponse.json({ error: "Terminal sessions are not configured" }, { status: 503 });
    }

    const parsed = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    const { sid, token } = parsed.data;

    const supabase = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );

    const auth = await authorizeBridgeSession(supabase, { sid, token, secret });
    if (!auth.ok) {
      if (auth.status === 500) {
        logger.error("Terminal session name: registry read failed", { sid });
        return NextResponse.json({ error: "Couldn't read the session registry" }, { status: 500 });
      }
      logger.warn("Terminal session name rejected (auth)", { sid, reason: auth.reason });
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!auth.live || !auth.row) {
      return NextResponse.json({ error: "session-not-active" }, { status: 409 });
    }

    let autoName: string | null = null;
    if (parsed.data.name !== undefined) {
      autoName = cleanAutoName(parsed.data.name);
      if (!autoName) return NextResponse.json({ error: "empty-name" }, { status: 400 });
    }

    const table = supabase.from("terminal_sessions");
    const { data, error } = await (autoName === null
      ? table.select(NAME_COLUMNS).eq("sid", sid).eq("user_id", auth.row.user_id)
      : table
          .update({ auto_name: autoName })
          .eq("sid", sid)
          .eq("user_id", auth.row.user_id)
          .eq("status", "active")
          .select(NAME_COLUMNS)
    ).maybeSingle();
    if (error) {
      logger.error("Terminal session name: database call failed", { sid, saving: autoName !== null, error: error.message });
      return NextResponse.json({ error: "Couldn't save the name" }, { status: 500 });
    }
    // No row came back: the session ended between the check above and the save.
    if (!data) return NextResponse.json({ error: "session-not-active" }, { status: 409 });

    const typed = !!data.display_name?.trim();
    const auto = data.auto_name?.trim() || null;
    const fromCard = !!data.task_title?.trim();
    return NextResponse.json({
      named: typed || !!auto || fromCard,
      typed,
      ownName: typed || fromCard ? null : auto,
    });
  } catch (err) {
    logger.error("Terminal session name error", {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: "An unexpected error occurred" }, { status: 500 });
  }
}
