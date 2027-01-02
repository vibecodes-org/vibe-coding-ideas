"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import type { NotificationPreferences } from "@/types";

export async function markNotificationsRead(notificationIds: string[]) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error("Not authenticated");
  }

  const { error } = await supabase
    .from("notifications")
    .update({ read: true })
    .in("id", notificationIds)
    .eq("user_id", user.id);

  if (error) {
    throw new Error(error.message);
  }
}

/** Returns the newest notification this covered: later ones are still unread. */
export async function markAllNotificationsRead() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error("Not authenticated");
  }

  // Read before saving, so one that arrives in between is never counted as covered.
  const { data: newest, error: newestError } = await supabase
    .from("notifications")
    .select("user_id, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (newestError) {
    throw new Error(newestError.message);
  }

  const { error } = await supabase
    .from("notifications")
    .update({ read: true })
    .eq("user_id", user.id)
    .eq("read", false);

  if (error) {
    throw new Error(error.message);
  }

  return newest;
}

export async function markAllAgentNotificationsRead() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error("Not authenticated");
  }

  // Get all bot IDs owned by this user
  const { data: bots, error: botsError } = await supabase
    .from("bot_profiles")
    .select("id")
    .eq("owner_id", user.id);

  if (botsError) {
    throw new Error(botsError.message);
  }

  const botIds = (bots ?? []).map((b) => b.id);
  if (botIds.length === 0) return;

  const { error } = await supabase
    .from("notifications")
    .update({ read: true })
    .in("user_id", botIds)
    .eq("read", false);

  if (error) {
    throw new Error(error.message);
  }
}

export async function updateNotificationPreferences(
  preferences: NotificationPreferences
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error("Not authenticated");
  }

  const { error } = await supabase
    .from("users")
    .update({ notification_preferences: preferences })
    .eq("id", user.id);

  if (error) {
    throw new Error(error.message);
  }

  revalidatePath(`/profile/${user.id}`);
}
