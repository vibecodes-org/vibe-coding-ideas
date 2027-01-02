// Terminal session CHAT hand-over (card 1158, stage 2): the Mac app's one door for team chat
// messages passed on to a session.
//
// `POST { action, sid, token, ... }`, strict. Actions:
//   check      the app says whether this session is ready to take a message (and its version, Mac
//              name and conversation id). Answers only "is something waiting", never any text.
//   claim      the app is at a safe moment to type. The database picks the oldest waiting message
//              for this session, re-checks everything, and hands over the text exactly once.
//   report     what happened to a claim: passed, unsure, or not_typed (goes back to waiting).
//   ownerSpoke the person typed into the session themselves (so a later approval is theirs).
//
// AUTH: the bridge's own session token (authorizeBridgeSession), same as session/usage. The owner
// and project come from the registry row, never from the request. A claim is refused unless this
// session has said "ready" with a new enough app. Nothing here ever logs the text, the token or
// the session value; only ids and outcomes.

import { NextResponse } from "next/server";
import { z } from "zod";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { logger } from "@/lib/logger";
import { authorizeBridgeSession } from "@/lib/terminal/bridge-session-auth";
import { helperCanTakeChatHandover } from "@/lib/terminal/helper-version";
import { recordPersonGaveWork, sessionGivenWork } from "@/lib/terminal/session-given-work";
import { formatHandoverLine } from "@/lib/team-chat/handover-text";
import { parsePictures } from "@/lib/team-chat/pictures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// What the website shows after "Not passed on:" when the Mac app says the text can never be typed.
const REFUSED_TEXT: Record<string, string> = {
  too_long: "it is too long for the session to take",
  failed: "it could not be typed into the session",
};

const base = { sid: z.string().min(1).max(128), token: z.string().min(1).max(4096) };
const BodySchema = z.discriminatedUnion("action", [
  z
    .object({
      ...base,
      action: z.literal("check"),
      appVersion: z.string().min(1).max(32),
      machine: z.string().max(200).nullable(),
      conversationId: z.string().min(1).max(128).nullable(),
      // ready: safe to type now. busy: open and able, but not safe at this moment.
      // not_ready: cannot take messages at all (its hooks did not start).
      state: z.enum(["ready", "busy", "not_ready"]),
    })
    .strict(),
  z.object({ ...base, action: z.literal("claim") }).strict(),
  z
    .object({
      ...base,
      action: z.literal("report"),
      handoverId: z.string().uuid(),
      claimId: z.string().uuid(),
      result: z.enum(["passed", "unsure", "not_typed", "refused"]),
      reason: z.enum(["busy", "draft", "asking", "changed", "not_ready", "failed", "too_long"]).nullable().optional(),
    })
    .strict(),
  z.object({ ...base, action: z.literal("ownerSpoke") }).strict(),
]);

export async function POST(req: Request) {
  try {
    const secret = process.env.TERMINAL_SESSION_SECRET;
    if (!secret) {
      logger.error("Chat hand-over failed: TERMINAL_SESSION_SECRET not configured");
      return NextResponse.json({ error: "Terminal sessions are not configured" }, { status: 503 });
    }
    const parsed = BodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    const input = parsed.data;
    const { sid, token } = input;

    const service = createServiceRoleClient();
    const auth = await authorizeBridgeSession(service, { sid, token, secret });
    if (!auth.ok) {
      if (auth.status === 500) return NextResponse.json({ error: "Couldn't read the session registry" }, { status: 500 });
      logger.warn("Chat hand-over rejected (auth)", { reason: auth.reason });
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!auth.row || !auth.live) return NextResponse.json({ error: "session-not-live" }, { status: 409 });
    const { user_id: ownerId, idea_id: ideaId } = auth.row;

    if (input.action === "check") {
      const newEnough = helperCanTakeChatHandover(input.appVersion);
      const ready = input.state === "ready" && newEnough;
      const { error } = await service
        .from("terminal_sessions")
        .update({
          // The time and version are saved on EVERY check-in: a busy or asleep-then-awake session is
          // still known to be there. "Safe to type right now" is chat_state alone.
          chat_ready_at: new Date().toISOString(),
          chat_app_version: input.appVersion,
          chat_machine: input.machine,
          chat_conversation_id: input.conversationId,
          chat_state: !newEnough ? "not_ready" : input.state,
        })
        .eq("sid", sid)
        .eq("user_id", ownerId);
      if (error) {
        logger.error("Chat check-in failed", { error: error.message });
        return NextResponse.json({ error: "Couldn't save the check-in" }, { status: 500 });
      }
      // Busy means a turn or a background helper is running, so the cards this session is working
      // on are not stale. But a tab also says busy just for being opened, so it only counts once
      // the session has been given work. Never fails the check-in: the app's messages depend on it.
      if (input.state === "busy") {
        const { givenWork, error: readError } = await sessionGivenWork(service, sid, auth.openedAtMs);
        if (readError) logger.error("Card sign of life not checked", { error: readError });
        if (givenWork) {
          const { error: touchError } = await service.rpc("touch_cards_for_busy_session", { p_sid: sid });
          if (touchError) logger.error("Card sign of life not saved", { error: touchError.message });
        }
      }
      const { count } = await service
        .from("team_chat_handovers")
        .select("id", { count: "exact", head: true })
        .eq("state", "waiting")
        .eq("owner_id", ownerId)
        .eq("idea_id", ideaId)
        .gt("expires_at", new Date().toISOString());
      return NextResponse.json({ ok: true, ready, pending: (count ?? 0) > 0 });
    }

    if (input.action === "claim") {
      // Only a session that checked in as ready, with a new enough app, may be handed anything.
      const { data: s } = await service
        .from("terminal_sessions")
        .select("chat_state, chat_app_version")
        .eq("sid", sid)
        .maybeSingle();
      if (!s || s.chat_state !== "ready" || !helperCanTakeChatHandover(s.chat_app_version)) {
        return NextResponse.json({ ok: true, handover: null });
      }
      const { data, error } = await service.rpc("claim_team_chat_handover", { p_sid: sid });
      if (error) {
        logger.error("Chat claim failed", { error: error.message });
        return NextResponse.json({ error: "Couldn't claim a message" }, { status: 500 });
      }
      const row = data?.[0];
      if (!row) return NextResponse.json({ ok: true, handover: null });
      // How many pictures came with the message (the session opens them with view_chat_picture).
      let pictureCount = 0;
      let messageId: string | null = null;
      const { data: hv } = await service.from("team_chat_handovers").select("message_id").eq("id", row.handover_id).maybeSingle();
      if (hv?.message_id) {
        messageId = hv.message_id;
        const { data: pm } = await service.from("team_chat_messages").select("pictures").eq("id", hv.message_id).maybeSingle();
        pictureCount = parsePictures(pm?.pictures).length;
      }
      return NextResponse.json({
        ok: true,
        handover: {
          id: row.handover_id,
          claimId: row.claim_id,
          tool: row.tool,
          text: formatHandoverLine({
            authorName: row.author_name,
            projectTitle: row.project_title,
            body: row.body,
            replyBody: row.reply_body,
            replyWasMine: row.reply_was_mine ?? false,
            sentVia: row.posted_via,
            sentAt: row.sent_at,
            pictureCount,
            messageId,
          }),
        },
      });
    }

    if (input.action === "report") {
      // The claim must be one this session made: the id AND the claim id AND the session match.
      const { data: h } = await service
        .from("team_chat_handovers")
        .select("id")
        .eq("id", input.handoverId)
        .eq("claim_id", input.claimId)
        .eq("target_sid", sid)
        .eq("owner_id", ownerId)
        .maybeSingle();
      if (!h) return NextResponse.json({ error: "not-found" }, { status: 404 });
      const { data: state, error } = await service.rpc("finish_team_chat_handover", {
        p_id: input.handoverId,
        p_claim_id: input.claimId,
        p_result: input.result,
        p_reason: input.result === "refused" ? REFUSED_TEXT[input.reason ?? "failed"] ?? REFUSED_TEXT.failed : input.reason ?? undefined,
      });
      if (error) {
        logger.error("Chat report failed", { error: error.message });
        return NextResponse.json({ error: "Couldn't save the result" }, { status: 500 });
      }
      return NextResponse.json({ ok: true, state });
    }

    // ownerSpoke. Typing a prompt is giving the session work. Never fails the request: approvals depend on what follows.
    const { error: workError } = await recordPersonGaveWork(service, { sid, userId: ownerId, openedAtMs: auth.openedAtMs });
    if (workError) logger.error("Work given not recorded", { error: workError });

    // The person typed into this session, so a message handed to it, or to an earlier session
    // of the SAME conversation (this one was resumed from it), is no longer waiting for them. Same owner,
    // project and tool, and only with a real (non-empty) conversation id: never matched on empty.
    let sids = [sid];
    const { data: me } = await service
      .from("terminal_sessions")
      .select("agent, idea_id, chat_conversation_id")
      .eq("sid", sid)
      .eq("user_id", ownerId)
      .maybeSingle();
    const conv = typeof me?.chat_conversation_id === "string" ? me.chat_conversation_id.trim() : "";
    if (me && conv !== "") {
      const { data: same, error: sameError } = await service
        .from("terminal_sessions")
        .select("sid")
        .eq("user_id", ownerId)
        .eq("idea_id", me.idea_id)
        .eq("agent", me.agent)
        .eq("chat_conversation_id", conv)
        .range(0, 199);
      if (sameError) {
        logger.error("Chat owner-spoke lookup failed", { error: sameError.message });
        return NextResponse.json({ error: "Couldn't save that" }, { status: 500 });
      }
      sids = Array.from(new Set([sid, ...(same ?? []).map((r) => r.sid as string)]));
    }
    const { error } = await service
      .from("team_chat_handovers")
      .update({ owner_spoke_at: new Date().toISOString() })
      .in("target_sid", sids)
      .eq("owner_id", ownerId)
      .in("state", ["handing", "passed", "unsure"])
      .is("owner_spoke_at", null);
    if (error) {
      logger.error("Chat owner-spoke failed", { error: error.message });
      return NextResponse.json({ error: "Couldn't save that" }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    logger.error("Chat hand-over error", { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "An unexpected error occurred" }, { status: 500 });
  }
}
