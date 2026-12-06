// Terminal session END — multi-session stage 3 (C3/F5: per-tab End, My-sessions
// "End" and the "End all sessions" panic button).
//
// `POST { sid }` ends ONE of the caller's own sessions; `POST { all: true }`
// ends every one of them; `POST { all: true, machines }` ends every one on
// that Mac only (card 6b2cb8ac). Ownership is resolved via the `terminal_sessions`
// registry (RLS-scoped to the caller — never a raw sid trusted blind), then
// each target is closed at the relay via a short-lived, sid-bound CONTROL
// token (terminal/shared/session-token.mjs → mintControlToken/authorizeControl)
// before the registry row is marked ended.
//
// SKEW-SAFETY: if the relay can't confirm (old relay with no /end route,
// transient network failure), the registry row is marked ended ANYWAY — it is
// a best-effort record (design doc §9, R2), and a user who clicked "End" must
// see it reflected in "My sessions" even when the relay call itself failed.
// `relayConfirmed` on each result reports that partial-success case honestly
// instead of silently masking it.

import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { mintControlToken } from "../../../../../../terminal/shared/session-token.mjs";
import { relayHttpBaseUrl } from "@/lib/terminal/relay-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.union([
  z.object({ sid: z.string().min(1).max(128) }),
  // Card 6b2cb8ac: `machines` scopes "end all" to ONE Mac (the helper update
  // flow on that Mac). Only active rows whose machine_label matches one of the
  // names (case-insensitive) end; rows with no label are left alone, since
  // they may be another Mac's.
  z
    .object({
      all: z.literal(true),
      machines: z.array(z.string().min(1).max(200)).min(1).max(5).optional(),
      // Card 943aeb0f: set only by the helper update flow. Ask the relay to
      // hand each ended session's bridge a "close the helper for an update"
      // order. Only ever with `machines`, so it can only close ONE Mac's helper.
      closeHelper: z.literal(true).optional(),
    })
    .refine((v) => !v.closeHelper || v.machines !== undefined, { message: "closeHelper needs machines" }),
]);

interface EndResult {
  sid: string;
  ended: boolean;
  /** Did the relay itself confirm the close, vs. a best-effort registry-only end? */
  relayConfirmed: boolean;
}

export async function POST(req: Request) {
  try {
    const secret = process.env.TERMINAL_SESSION_SECRET;
    if (!secret) {
      logger.error("Terminal session end failed: TERMINAL_SESSION_SECRET not configured");
      return NextResponse.json({ error: "Terminal sessions are not configured" }, { status: 503 });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }

    const parsed = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    // Resolve targets — ALWAYS the caller's own active rows. RLS also enforces
    // this (owner-only policies), but the explicit filter keeps the query
    // honest even if this route ever runs under a different client.
    let query = supabase
      .from("terminal_sessions")
      .select("id, sid, machine_label")
      .eq("user_id", user.id)
      .eq("status", "active");
    if ("sid" in parsed.data) query = query.eq("sid", parsed.data.sid);
    const { data: rows, error: targetsErr } = await query;
    if (targetsErr) {
      logger.error("Terminal session end: target lookup failed", { error: targetsErr.message });
      return NextResponse.json({ error: "Couldn't look up your sessions" }, { status: 500 });
    }
    // Filtered here, not in SQL: hostnames are stored in whatever case the
    // Mac reported, and `.in()` compares exactly.
    const machines =
      "all" in parsed.data && parsed.data.machines
        ? new Set(parsed.data.machines.map((m) => m.trim().toLowerCase()))
        : null;
    const targets = machines
      ? (rows ?? []).filter((r) => r.machine_label != null && machines.has(r.machine_label.trim().toLowerCase()))
      : rows;

    if (!targets || targets.length === 0) {
      // Not an error — an already-ended/foreign sid, or "end all" with none
      // active. The caller (My sessions) treats an empty result list as a no-op.
      return NextResponse.json({ results: [] satisfies EndResult[] });
    }

    const closeHelper = "all" in parsed.data && parsed.data.closeHelper === true;
    let helperCloseOrdered = false;
    const httpBase = relayHttpBaseUrl();
    const results: EndResult[] = [];
    for (const target of targets) {
      let relayConfirmed = false;
      try {
        const control = await mintControlToken({ sub: user.id, sid: target.sid, secret });
        const res = await fetch(`${httpBase}/end?session=${encodeURIComponent(target.sid)}${closeHelper ? "&closeHelper=1" : ""}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${control}` },
        });
        // Any response the relay actually sent (ended:true, or the honest
        // ended:false/"no-session") counts as CONFIRMED — the relay understood
        // the call. A thrown fetch (connection refused / DNS / old relay with
        // no route at all) is the "couldn't confirm" case handled below.
        relayConfirmed = res.ok;
        // An old relay ignores the flag and answers without `helperCloseSent`.
        if (closeHelper && res.ok) {
          const relayBody = (await res.json().catch(() => null)) as { helperCloseSent?: unknown } | null;
          if (relayBody?.helperCloseSent === true) helperCloseOrdered = true;
        }
        if (!res.ok) {
          logger.warn("Terminal session end: relay rejected the control call", {
            sid: target.sid,
            status: res.status,
          });
        }
      } catch (err) {
        logger.warn("Terminal session end: relay unreachable — ending registry-only (skew-safe)", {
          sid: target.sid,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      const { error: updateErr } = await supabase
        .from("terminal_sessions")
        // Terminal P2 (E2EE): clear the session key the moment a session
        // ends — the registry TTL is only a backstop, not the primary clear.
        .update({ status: "ended", ended_at: new Date().toISOString(), e2ee_session_key: null })
        .eq("id", target.id);
      if (updateErr) {
        logger.error("Terminal session end: registry update failed", {
          sid: target.sid,
          error: updateErr.message,
        });
      }
      results.push({ sid: target.sid, ended: true, relayConfirmed });
    }

    logger.info("Ended terminal session(s)", {
      userId: user.id,
      count: results.length,
      machines: machines ? [...machines] : null,
    });
    return NextResponse.json(closeHelper ? { results, helperCloseOrdered } : { results });
  } catch (err) {
    logger.error("Terminal session end error", {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: "An unexpected error occurred" }, { status: 500 });
  }
}
