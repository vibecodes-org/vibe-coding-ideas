"use server";

import { z } from "zod";
import { requireAuth } from "@/lib/auth";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { logger } from "@/lib/logger";
import { isChatTeamMember } from "@/lib/team-chat/post";
import { isTelegramEnabled } from "@/lib/chat-apps/telegram/config";
import { ensureTelegramRegistered } from "@/lib/chat-apps/telegram/register";
import { disconnectApp } from "@/lib/chat-apps/disconnect";
import { CONNECT_CODE_TTL_MS, generateConnectCode, hashConnectCode } from "@/lib/chat-apps/codes";

/*
 * Telegram connection actions. The signed-in person always comes from the session, never from an
 * argument. The tables are private to the server, so every read and write here uses the service
 * role after that check. Nothing is read or written for anyone else.
 */

export interface TelegramProject {
  id: string;
  title: string;
  on: boolean;
}

export type TelegramStatus =
  | { enabled: false }
  | {
      enabled: true;
      connected: boolean;
      blocked: boolean;
      /** Their Telegram @name, if they have one. */
      username: string | null;
      /** Their Telegram display name, shown when there is no @name. */
      displayName: string | null;
      /** The bot's own address name, for the Open Telegram button; null if not registered yet. */
      botUsername: string | null;
      connectedAt: string | null;
      /** Has connected before (even if disconnected since): their switches come back as they were. */
      connectedBefore: boolean;
      projects: TelegramProject[];
    };

async function projectsFor(userId: string) {
  const db = createServiceRoleClient();
  const [{ data: own, error: e1 }, { data: collab, error: e2 }, { data: mutes, error: e3 }] = await Promise.all([
    db.from("ideas").select("id, title").eq("author_id", userId),
    db.from("collaborators").select("idea_id, ideas(id, title)").eq("user_id", userId),
    db.from("chat_app_mutes").select("idea_id").eq("user_id", userId).eq("app", "telegram"),
  ]);
  // A failed read must not look like "no projects" (a save would then wipe the switches).
  if (e1 || e2 || e3) {
    logger.error("telegram projectsFor failed", { error: (e1 ?? e2 ?? e3)?.message });
    throw new Error("Could not load your projects");
  }
  const off = new Set((mutes ?? []).map((m) => m.idea_id));
  const map = new Map<string, string>();
  for (const i of own ?? []) map.set(i.id, i.title);
  for (const c of (collab ?? []) as unknown as { ideas: { id: string; title: string } | null }[]) {
    if (c.ideas) map.set(c.ideas.id, c.ideas.title);
  }
  const projects: TelegramProject[] = [...map]
    .map(([id, title]) => ({ id, title, on: !off.has(id) }))
    .sort((a, b) => a.title.localeCompare(b.title));
  return projects;
}

export async function getTelegramStatus(): Promise<TelegramStatus> {
  if (!isTelegramEnabled()) return { enabled: false };
  const { user } = await requireAuth();
  const db = createServiceRoleClient();
  const { data: link, error } = await db
    .from("chat_app_links")
    .select("username, display_name, connected_at, blocked_at")
    .eq("user_id", user.id)
    .eq("app", "telegram")
    .maybeSingle();
  if (error) {
    logger.error("getTelegramStatus failed", { error: error.message });
    throw new Error("Could not load Telegram status");
  }
  const [{ data: state }, { data: setup, error: setupError }] = await Promise.all([
    db.from("chat_app_state").select("bot_username").eq("app", "telegram").maybeSingle(),
    db.from("chat_app_setups").select("user_id").eq("user_id", user.id).eq("app", "telegram").maybeSingle(),
  ]);
  if (setupError) {
    logger.error("getTelegramStatus setup read failed", { error: setupError.message });
    throw new Error("Could not load Telegram status");
  }
  return {
    enabled: true,
    botUsername: state?.bot_username ?? null,
    connected: !!link,
    blocked: !!link?.blocked_at,
    username: link?.username ?? null,
    displayName: link?.display_name ?? null,
    connectedAt: link?.connected_at ?? null,
    connectedBefore: !!setup || !!link,
    projects: link ? await projectsFor(user.id) : [],
  };
}

export type StartResult =
  | { ok: true; url: string; expiresAt: string }
  | { ok: false; error: string };

/**
 * Makes a one-time personal link (10 minutes, one use). A new one replaces any older one.
 * `ideaId` is the board the person started from (their chat panel); it is checked here and again
 * when they press Start. Always written, null when there is none, so an older link's board can't linger.
 */
export async function startTelegramConnect(ideaId?: string): Promise<StartResult> {
  if (!isTelegramEnabled()) return { ok: false, error: "Telegram is not available yet." };
  const parsedIdea = z.string().uuid().optional().safeParse(ideaId);
  if (!parsedIdea.success) return { ok: false, error: "Something went wrong. Please try again." };
  const { user } = await requireAuth();
  const db = createServiceRoleClient();
  let board: string | null = null;
  if (parsedIdea.data) {
    if (!(await isChatTeamMember(db, parsedIdea.data, user.id))) {
      return { ok: false, error: "You are not on that project's team." };
    }
    board = parsedIdea.data;
  }
  const username = await ensureTelegramRegistered(db);
  if (!username) return { ok: false, error: "We couldn't reach Telegram just now. Your team chat still works as normal." };
  const code = generateConnectCode();
  const expiresAt = new Date(Date.now() + CONNECT_CODE_TTL_MS).toISOString();
  const { error } = await db.from("chat_app_connect_codes").upsert(
    { user_id: user.id, app: "telegram", code_hash: hashConnectCode(code), expires_at: expiresAt, used_at: null, result: null, idea_id: board, created_at: new Date().toISOString() },
    { onConflict: "user_id,app" }
  );
  if (error) {
    logger.error("startTelegramConnect failed", { error: error.message });
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true, url: `https://t.me/${username}?start=${code}`, expiresAt };
}

export type ConnectResult = {
  status: "waiting" | "connected" | "expired" | "already_linked" | "other_connected";
};

/** Polled by the connect box until the person presses Start in Telegram. */
export async function getTelegramConnectResult(): Promise<ConnectResult> {
  if (!isTelegramEnabled()) return { status: "expired" };
  const { user } = await requireAuth();
  const db = createServiceRoleClient();
  const [{ data: link }, { data: code }] = await Promise.all([
    db.from("chat_app_links").select("user_id").eq("user_id", user.id).eq("app", "telegram").maybeSingle(),
    db.from("chat_app_connect_codes").select("expires_at, used_at, result").eq("user_id", user.id).eq("app", "telegram").maybeSingle(),
  ]);
  if (link) return { status: "connected" };
  if (code?.result === "already_linked" || code?.result === "other_connected") return { status: code.result };
  if (!code || code.used_at || new Date(code.expires_at).getTime() <= Date.now()) return { status: "expired" };
  return { status: "waiting" };
}

export async function disconnectTelegram(): Promise<{ ok: boolean; error?: string }> {
  const { user } = await requireAuth();
  const db = createServiceRoleClient();
  // The same function /stop and "Not you? Disconnect" use: it removes everything held for this person.
  const res = await disconnectApp(db, user.id, "telegram");
  if (!res.ok) return { ok: false, error: "Could not disconnect. Please try again." };
  return { ok: true };
}

const changesSchema = z.array(z.object({ ideaId: z.string().uuid(), on: z.boolean() })).max(500);
const DELETE_GROUP = 50;

/**
 * Saves only the switches that changed (`on: false` adds a mute, `on: true` removes it). Anything not
 * sent is left alone, so a project created while the box was open stays as it started (off).
 * Only projects the person is on count.
 */
export async function saveTelegramProjects(
  changes: { ideaId: string; on: boolean }[]
): Promise<{ ok: boolean; error?: string }> {
  const parsed = changesSchema.safeParse(changes);
  if (!parsed.success) return { ok: false, error: "Something went wrong. Please try again." };
  const { user } = await requireAuth();
  const mine = new Set((await projectsFor(user.id)).map((p) => p.id));
  const last = new Map<string, boolean>();
  for (const c of parsed.data) if (mine.has(c.ideaId)) last.set(c.ideaId, c.on);
  const off = [...last].filter(([, on]) => !on).map(([id]) => id);
  const on = [...last].filter(([, isOn]) => isOn).map(([id]) => id);
  const db = createServiceRoleClient();
  // Add the new mutes first, then remove, so a failure part-way never leaves a project on by mistake.
  if (off.length > 0) {
    const { error } = await db
      .from("chat_app_mutes")
      .upsert(off.map((idea_id) => ({ user_id: user.id, app: "telegram" as const, idea_id })), { onConflict: "user_id,app,idea_id", ignoreDuplicates: true });
    if (error) {
      logger.error("saveTelegramProjects insert failed", { error: error.message });
      return { ok: false, error: "Could not save. Please try again." };
    }
  }
  for (let i = 0; i < on.length; i += DELETE_GROUP) {
    const { error: delError } = await db
      .from("chat_app_mutes")
      .delete()
      .eq("user_id", user.id)
      .eq("app", "telegram")
      .in("idea_id", on.slice(i, i + DELETE_GROUP));
    if (delError) {
      logger.error("saveTelegramProjects delete failed", { error: delError.message });
      return { ok: false, error: "Could not save. Please try again." };
    }
  }
  return { ok: true };
}

/** How many people on this project's team get its chat on Telegram. A count only, for team members only. */
export async function getTelegramTeamCount(ideaId: string): Promise<number> {
  z.string().uuid().parse(ideaId);
  if (!isTelegramEnabled()) return 0;
  const { user } = await requireAuth();
  const db = createServiceRoleClient();
  if (!(await isChatTeamMember(db, ideaId, user.id))) return 0;
  const [{ data: idea }, { data: collabs }] = await Promise.all([
    db.from("ideas").select("author_id").eq("id", ideaId).maybeSingle(),
    db.from("collaborators").select("user_id").eq("idea_id", ideaId),
  ]);
  const ids = [...new Set([idea?.author_id, ...(collabs ?? []).map((c) => c.user_id)].filter((x): x is string => !!x))];
  if (ids.length === 0) return 0;
  const [{ data: links }, { data: mutes }] = await Promise.all([
    db.from("chat_app_links").select("user_id").eq("app", "telegram").is("blocked_at", null).in("user_id", ids),
    db.from("chat_app_mutes").select("user_id").eq("app", "telegram").eq("idea_id", ideaId),
  ]);
  const muted = new Set((mutes ?? []).map((m) => m.user_id));
  return (links ?? []).filter((l) => !muted.has(l.user_id)).length;
}
