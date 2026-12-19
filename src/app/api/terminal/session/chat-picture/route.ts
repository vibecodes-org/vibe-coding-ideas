// Terminal session PICTURE post (card 1162, stage 3): the Mac app's `picture` command sends a
// picture file from an AI session into the project's team chat.
//
// `POST { action, sid, token, ... }`, strict. Actions:
//   link   make a one-time upload link inside this session's own picture folder.
//   post   post the uploaded picture (with an optional caption) as the session.
//
// AUTH: the bridge's own session token (authorizeBridgeSession), same as session/chat. The project,
// the owner and the tool come from the session record, NEVER from the request. The request has no
// project or author field, and the body is strict so an extra one is refused. The caption, file path
// and upload link are never logged.

import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { logger } from "@/lib/logger";
import { authorizeBridgeSession } from "@/lib/terminal/bridge-session-auth";
import { PICTURE_BUCKET, PICTURE_TYPES, MAX_PICTURE_BYTES, extFor, pictureFolder } from "@/lib/team-chat/pictures";
import { verifyAndSniffChatPictures } from "@/lib/team-chat/pictures-server";
import { postTeamChatMessage, isChatTeamMember, aiPostsInWindow, AI_POST_LIMIT, AI_RATE_LIMIT_MESSAGE } from "@/lib/team-chat/post";
import { sessionLabel, parseSessionTool } from "@/lib/team-chat/session-label";
import { TEAM_CHAT_MAX_LENGTH } from "@/lib/team-chat/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOT_TEAM = "Only the project team can use this chat";
// Messages from the shared helpers that are fit to show as they are.
const SHOWABLE = [
  NOT_TEAM,
  AI_RATE_LIMIT_MESSAGE,
  "One of the pictures is not from this project",
  "A picture did not finish uploading",
  "One of the files is not the kind of picture",
  "One of the pictures is not a PNG",
  "Messages can be at most",
];

const base = { sid: z.string().min(1).max(128), token: z.string().min(1).max(4096) };
const BodySchema = z.discriminatedUnion("action", [
  z
    .object({
      ...base,
      action: z.literal("link"),
      contentType: z.enum(PICTURE_TYPES),
      name: z.string().max(100),
      size: z.number().int().min(1).max(MAX_PICTURE_BYTES),
    })
    .strict(),
  z
    .object({
      ...base,
      action: z.literal("post"),
      path: z.string().min(1).max(300),
      name: z.string().max(100),
      caption: z.string().max(TEAM_CHAT_MAX_LENGTH).default(""),
    })
    .strict(),
]);

export async function POST(req: Request) {
  try {
    const secret = process.env.TERMINAL_SESSION_SECRET;
    if (!secret) {
      logger.error("Chat picture failed: TERMINAL_SESSION_SECRET not configured");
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
      logger.warn("Chat picture rejected (auth)", { reason: auth.reason });
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!auth.row || !auth.live) return NextResponse.json({ error: "session-not-live" }, { status: 409 });
    const { user_id: ownerId, idea_id: ideaId } = auth.row;

    if (!(await isChatTeamMember(service, ideaId, ownerId))) {
      return NextResponse.json({ error: NOT_TEAM }, { status: 403 });
    }

    if (input.action === "link") {
      // Checked now so nothing is uploaded that the post would then refuse.
      if ((await aiPostsInWindow(service, ideaId, ownerId)) >= AI_POST_LIMIT) {
        return NextResponse.json({ error: AI_RATE_LIMIT_MESSAGE }, { status: 429 });
      }
      const path = `${pictureFolder(ideaId, ownerId)}${randomUUID()}.${extFor(input.contentType)}`;
      const { data, error } = await service.storage.from(PICTURE_BUCKET).createSignedUploadUrl(path);
      if (error || !data) {
        logger.warn("Chat picture: could not make an upload link", { error: error?.message });
        return NextResponse.json({ error: "Could not make an upload link just now. Try again." }, { status: 500 });
      }
      return NextResponse.json({ ok: true, path, uploadUrl: data.signedUrl });
    }

    // post
    const { data: sess, error: sessError } = await service.from("terminal_sessions").select("agent").eq("sid", sid).maybeSingle();
    if (sessError) {
      logger.error("Chat picture: could not read the session", { error: sessError.message });
      return NextResponse.json({ error: "Could not post the picture. Try again." }, { status: 500 });
    }
    const tool = parseSessionTool(sess?.agent);
    const pictures = await verifyAndSniffChatPictures(service, ideaId, ownerId, [{ path: input.path, name: input.name || "picture" }]);
    const result = await postTeamChatMessage(service, {
      ideaId,
      authorId: ownerId,
      callerId: ownerId,
      body: input.caption,
      pictures,
      postedVia: "ai_session",
      ...(tool ? { session: { tool, sid, userId: ownerId } } : {}),
      serverClient: service,
    });
    const { data: owner } = await service.from("users").select("full_name").eq("id", ownerId).maybeSingle();
    const named = !!tool && !!result.message.session_tool;
    return NextResponse.json({
      ok: true,
      messageId: result.message.id,
      postedAs: named ? sessionLabel({ tool, ownerName: owner?.full_name }) : "AI session",
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (SHOWABLE.some((s) => message.startsWith(s))) {
      const status = message === NOT_TEAM ? 403 : message === AI_RATE_LIMIT_MESSAGE ? 429 : 400;
      return NextResponse.json({ error: message }, { status });
    }
    logger.error("Chat picture failed", { error: message || "unknown" });
    return NextResponse.json({ error: "Could not post the picture. Try again." }, { status: 500 });
  }
}
