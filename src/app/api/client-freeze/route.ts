// Writes a board freeze report to the browser fault log (card 677c6ddf), next
// to the faults error-log.ts writes, under the same "client_error_diag" name.
//
// A plain route rather than a server action: when a board freezes, server
// actions can be stuck in Next's own queue, so the report would never leave.
//
// Signed-in users only, 8 KB at most, 10 reports per user per 10 minutes on
// each server instance. Only the fields allowed in report.ts are logged.

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { cleanFreezeReport, MAX_REPORT_BYTES } from "@/lib/board-freeze/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WINDOW_MS = 10 * 60_000;
const MAX_PER_WINDOW = 10;
const recent = new Map<string, number[]>();

function overLimit(userId: string, now: number): boolean {
  for (const [id, times] of recent) {
    if (now - times[times.length - 1] > WINDOW_MS) recent.delete(id);
  }
  const times = (recent.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (times.length >= MAX_PER_WINDOW) return true;
  recent.set(userId, [...times, now]);
  return false;
}

export async function POST(req: Request) {
  try {
    if (Number(req.headers.get("content-length") ?? 0) > MAX_REPORT_BYTES) {
      return NextResponse.json({ error: "Report too large" }, { status: 413 });
    }
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

    const text = await req.text();
    if (new TextEncoder().encode(text).length > MAX_REPORT_BYTES) {
      return NextResponse.json({ error: "Report too large" }, { status: 413 });
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }
    const report = cleanFreezeReport(body);
    if (!report) return NextResponse.json({ error: "Invalid report" }, { status: 400 });
    if (overLimit(user.id, Date.now())) {
      return NextResponse.json({ error: "Too many reports" }, { status: 429 });
    }

    const { kind, path, ...details } = report;
    logger.error("client_error_diag", {
      msg: `Board freeze: ${kind}`,
      source: "board_freeze",
      url: path,
      ua: req.headers.get("user-agent")?.slice(0, 300),
      userId: user.id,
      kind,
      ...details,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    logger.error("Board freeze report failed", { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "An unexpected error occurred" }, { status: 500 });
  }
}
