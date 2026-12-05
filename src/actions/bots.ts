"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { validateBio } from "@/lib/validation";
import {
  helperAgentsFromFrontmatter,
  normalizeHelperAgents,
  normalizeToolAccess,
  statesToolAccess,
  toolAccessFromFrontmatter,
  type HelperAgents,
  type ToolAccess,
} from "@/lib/agent-tool-access";
import { fetchSkillNamesByBot } from "@/lib/fetch-skill-names";
import { copyAgentSkills } from "@/lib/copy-agent-skills";
import { parseSkillMd, inferRole, slugifyName } from "@/lib/skill-md";
import type { ParsedSkill } from "@/lib/skill-md";
import { fetchSkillsFromGitHub, withCurated } from "@/lib/skills-directory";
import type { SkillDirectoryEntry } from "@/lib/skills-directory";
import {
  buildImportFromDirectory,
  fetchAgentDirectory as loadAgentDirectory,
  isValidDirectoryKey,
  toIndexEntry,
} from "@/lib/agent-directory";
import type { AgentDirectoryIndexEntry } from "@/lib/agent-directory";
import type { BotProfile, FeaturedTeamWithAgents, AgentSkill } from "@/types";

export async function createBot(
  name: string,
  role: string | null,
  systemPrompt: string | null,
  avatarUrl: string | null,
  bio?: string | null,
  toolAccess?: ToolAccess,
  helperAgents?: HelperAgents
): Promise<string> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  if (!name.trim()) throw new Error("Agent name is required");
  if (name.length > 100) throw new Error("Agent name must be 100 characters or less");

  const validatedBio = validateBio(bio ?? null);
  const validatedToolAccess = normalizeToolAccess(toolAccess);
  const validatedHelperAgents = normalizeHelperAgents(helperAgents);

  const { data, error } = await supabase.rpc("create_bot_user", {
    p_name: name.trim(),
    p_owner_id: user.id,
    p_role: role?.trim() || null,
    p_system_prompt: systemPrompt?.trim() || null,
    p_avatar_url: avatarUrl?.trim() || null,
  });

  if (error) throw new Error(error.message);

  const botId = data as string;

  // Set bio/tool access via follow-up UPDATE (RPC doesn't know about new columns)
  if (validatedBio || validatedToolAccess !== "full" || validatedHelperAgents !== "allowed") {
    const extras: Record<string, unknown> = {};
    if (validatedBio) extras.bio = validatedBio;
    if (validatedToolAccess !== "full") extras.tool_access = validatedToolAccess;
    if (validatedHelperAgents !== "allowed") extras.helper_agents = validatedHelperAgents;

    const { error: extrasErr } = await supabase
      .from("bot_profiles")
      .update(extras)
      .eq("id", botId)
      .eq("owner_id", user.id);
    if (extrasErr) throw new Error(extrasErr.message);
  }

  revalidatePath(`/profile/${user.id}`);
  revalidatePath("/agents");
  return botId;
}

export async function updateBot(
  botId: string,
  updates: {
    name?: string;
    role?: string | null;
    system_prompt?: string | null;
    avatar_url?: string | null;
    is_active?: boolean;
    bio?: string | null;
    is_published?: boolean;
    tool_access?: ToolAccess;
    helper_agents?: HelperAgents;
  }
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  if (updates.name !== undefined) {
    if (!updates.name.trim()) throw new Error("Agent name is required");
    if (updates.name.length > 100)
      throw new Error("Agent name must be 100 characters or less");
  }

  // Update bot_profiles
  const profileUpdates: Record<string, unknown> = {};
  if (updates.name !== undefined) profileUpdates.name = updates.name.trim();
  if (updates.role !== undefined) profileUpdates.role = updates.role?.trim() || null;
  if (updates.system_prompt !== undefined)
    profileUpdates.system_prompt = updates.system_prompt?.trim() || null;
  if (updates.avatar_url !== undefined)
    profileUpdates.avatar_url = updates.avatar_url?.trim() || null;
  if (updates.is_active !== undefined) profileUpdates.is_active = updates.is_active;
  if (updates.bio !== undefined) profileUpdates.bio = validateBio(updates.bio ?? null);
  if (updates.is_published !== undefined) profileUpdates.is_published = updates.is_published;
  if (updates.tool_access !== undefined) profileUpdates.tool_access = normalizeToolAccess(updates.tool_access);
  if (updates.helper_agents !== undefined)
    profileUpdates.helper_agents = normalizeHelperAgents(updates.helper_agents);

  if (Object.keys(profileUpdates).length > 0) {
    const { error } = await supabase
      .from("bot_profiles")
      .update(profileUpdates)
      .eq("id", botId)
      .eq("owner_id", user.id);

    if (error) throw new Error(error.message);
  }

  // Sync users.full_name / avatar_url via SECURITY DEFINER RPC
  // (RLS on users only allows auth.uid() = id, so direct updates silently fail)
  if (updates.name !== undefined || updates.avatar_url !== undefined) {
    const { error: syncError } = await supabase.rpc("update_bot_user", {
      p_bot_id: botId,
      p_owner_id: user.id,
      p_name: updates.name !== undefined ? updates.name.trim() : null,
      p_avatar_url: updates.avatar_url !== undefined ? (updates.avatar_url?.trim() || null) : null,
    });

    if (syncError) throw new Error(syncError.message);
  }

  revalidatePath(`/profile/${user.id}`);
  revalidatePath("/agents");
  revalidatePath(`/agents/${botId}`);
  revalidatePath("/ideas");
}

export async function deleteBot(botId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { error } = await supabase.rpc("delete_bot_user", {
    p_bot_id: botId,
    p_owner_id: user.id,
  });

  if (error) throw new Error(error.message);

  revalidatePath(`/profile/${user.id}`);
  revalidatePath("/agents");
}

export async function listMyBots(): Promise<BotProfile[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("bot_profiles")
    .select("*")
    .eq("owner_id", user.id)
    .order("created_at", { ascending: true });

  if (error) throw new Error(error.message);

  return (data ?? []) as BotProfile[];
}

export async function toggleAgentVote(botId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data: existingVote } = await supabase
    .from("agent_votes")
    .select()
    .eq("bot_id", botId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (existingVote) {
    const { error } = await supabase
      .from("agent_votes")
      .delete()
      .eq("bot_id", botId)
      .eq("user_id", user.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await supabase.from("agent_votes").insert({
      bot_id: botId,
      user_id: user.id,
    });
    if (error) throw new Error(error.message);
  }

  revalidatePath("/agents");
  revalidatePath(`/agents/${botId}`);
}

/**
 * Clone a bot profile: create via RPC, copy extended fields, set provenance,
 * and atomically increment the source's times_cloned counter.
 * Returns the new bot's ID.
 */
export async function cloneBotProfile(
  supabase: Awaited<ReturnType<typeof createClient>>,
  source: BotProfile,
  ownerId: string
): Promise<string> {
  const { data: newBotId, error: createError } = await supabase.rpc("create_bot_user", {
    p_name: source.name,
    p_owner_id: ownerId,
    p_role: source.role,
    p_system_prompt: source.system_prompt,
    p_avatar_url: source.avatar_url,
  });

  if (createError) throw new Error(createError.message);

  // Filed skills come with the copy (and a failure discards it), before the
  // source's times_cloned counter moves.
  await copyAgentSkills(supabase, source.id, newBotId as string, ownerId);

  // Set extended fields + provenance, and atomically increment source counter
  const [updateResult, rpcResult] = await Promise.all([
    supabase
      .from("bot_profiles")
      .update({
        bio: source.bio,
        tool_access: source.tool_access,
        helper_agents: source.helper_agents,
        cloned_from: source.id,
      })
      .eq("id", newBotId)
      .eq("owner_id", ownerId),
    supabase.rpc("increment_times_cloned", { p_bot_id: source.id }),
  ]);

  if (updateResult.error) throw new Error(updateResult.error.message);
  if (rpcResult.error) throw new Error(rpcResult.error.message);

  return newBotId as string;
}

export async function cloneAgent(botId: string): Promise<string> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data: source, error: fetchError } = await supabase
    .from("bot_profiles")
    .select("*")
    .eq("id", botId)
    .eq("is_published", true)
    .maybeSingle();

  if (fetchError) throw new Error(fetchError.message);
  if (!source) throw new Error("Agent not found or not published");

  const newBotId = await cloneBotProfile(supabase, source as BotProfile, user.id);

  revalidatePath("/agents");
  return newBotId;
}

export async function addFeaturedTeam(
  teamId: string
): Promise<{
  created: string[];
  skipped: string[];
  createdBotIds: string[];
  failed: { role: string; reason: string }[];
}> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Not authenticated");

  const { data: team, error: teamError } = await supabase
    .from("featured_teams")
    .select("*, agents:featured_team_agents(*, bot:bot_profiles(*))")
    .eq("id", teamId)
    .eq("is_active", true)
    .maybeSingle();

  if (teamError) throw new Error(teamError.message);
  if (!team) throw new Error("Team not found");

  const typedTeam = team as unknown as FeaturedTeamWithAgents;

  const { data: existingBots } = await supabase
    .from("bot_profiles")
    .select("role")
    .eq("owner_id", user.id);

  const existingRoles = new Set(
    (existingBots ?? []).map((b) => b.role?.toLowerCase())
  );

  const created: string[] = [];
  const skipped: string[] = [];
  const createdBotIds: string[] = [];
  const failed: { role: string; reason: string }[] = [];

  for (const entry of typedTeam.agents) {
    const bot = entry.bot;
    const role = bot.role ?? "";

    if (role && existingRoles.has(role.toLowerCase())) {
      skipped.push(role);
      continue;
    }

    try {
      const newBotId = await cloneBotProfile(supabase, bot as unknown as BotProfile, user.id);
      created.push(role || bot.name);
      if (newBotId) createdBotIds.push(newBotId);
    } catch (err) {
      // One failed copy (including a failed skills copy, which discards the
      // half-made agent) doesn't stop the rest of the team; it's reported.
      failed.push({ role: role || bot.name, reason: err instanceof Error ? err.message : String(err) });
    }
  }

  revalidatePath("/agents");
  return { created, skipped, createdBotIds, failed };
}

export type AgentProfileData = {
  bot: BotProfile & {
    owner: { id: string; full_name: string | null; avatar_url: string | null };
  };
  isOwner: boolean;
  hasVoted: boolean;
  tasks: Array<{
    id: string;
    title: string;
    archived: boolean;
    board_columns: { title: string; is_done_column: boolean; idea_id: string };
  }>;
  completedTaskCount: number;
  contributingIdeas: Array<{ id: string; title: string; assignedCount: number }>;
  recentActivity: Array<{
    id: string;
    action: string;
    details: Record<string, string> | null;
    created_at: string;
    taskTitle: string;
  }>;
  clonedFromBot: { id: string; name: string } | null;
  /** Names of the agent's real skills, oldest first. */
  skillNames: string[];
};

export async function getAgentProfile(
  botId: string
): Promise<AgentProfileData | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  // Fetch bot profile with owner
  const { data: bot, error } = await supabase
    .from("bot_profiles")
    .select("*, owner:users!bot_profiles_owner_id_fkey(id, full_name, avatar_url)")
    .eq("id", botId)
    .maybeSingle();

  if (error || !bot) return null;

  const isOwner = bot.owner_id === user.id;
  if (!bot.is_published && !isOwner) return null;

  const typedBot = bot as BotProfile & {
    owner: { id: string; full_name: string | null; avatar_url: string | null };
  };

  // Run all independent queries in parallel
  const [
    { data: voteData },
    { data: activeTasks },
    { count: completedCount },
    { data: ideaAgentData },
    { data: recentActivity },
    clonedFromBot,
    skillNamesByBot,
  ] = await Promise.all([
    // Check if current user has voted
    supabase
      .from("agent_votes")
      .select("id")
      .eq("bot_id", botId)
      .eq("user_id", user.id)
      .maybeSingle(),
    // Fetch active (non-done, non-archived) tasks
    supabase
      .from("board_tasks")
      .select("id, title, archived, board_columns!inner(title, is_done_column, idea_id)")
      .eq("assignee_id", botId)
      .eq("archived", false)
      .limit(20),
    // Count completed tasks (using inner join so the filter works)
    supabase
      .from("board_tasks")
      .select("id, board_columns!inner(is_done_column)", { count: "exact", head: true })
      .eq("assignee_id", botId)
      .eq("board_columns.is_done_column", true),
    // Fetch ideas this agent is allocated to
    supabase
      .from("idea_agents")
      .select("idea_id, ideas!inner(id, title)")
      .eq("bot_id", botId)
      .limit(10),
    // Fetch recent activity
    supabase
      .from("board_task_activity")
      .select("id, action, details, created_at, board_tasks!inner(title, board_columns!inner(idea_id))")
      .eq("user_id", botId)
      .order("created_at", { ascending: false })
      .limit(5),
    // Cloned from info
    typedBot.cloned_from
      ? supabase
          .from("bot_profiles")
          .select("id, name")
          .eq("id", typedBot.cloned_from)
          .maybeSingle()
          .then(({ data }) => data)
      : Promise.resolve(null),
    fetchSkillNamesByBot(supabase, [botId]),
  ]);

  const tasks = (activeTasks ?? []) as Array<{
    id: string;
    title: string;
    archived: boolean;
    board_columns: { title: string; is_done_column: boolean; idea_id: string };
  }>;

  const currentlyAssigned = tasks.filter((t) => !t.board_columns.is_done_column);

  const contributingIdeas = (ideaAgentData ?? []).map((ia) => ({
    id: (ia.ideas as { id: string; title: string }).id,
    title: (ia.ideas as { id: string; title: string }).title,
  }));

  const ideaTaskCounts: Record<string, number> = {};
  for (const task of currentlyAssigned) {
    const ideaId = task.board_columns.idea_id;
    ideaTaskCounts[ideaId] = (ideaTaskCounts[ideaId] ?? 0) + 1;
  }

  const contributingIdeasWithAssignment = contributingIdeas.map((idea) => ({
    ...idea,
    assignedCount: ideaTaskCounts[idea.id] ?? 0,
  }));

  return {
    bot: typedBot,
    isOwner,
    hasVoted: !!voteData,
    tasks: currentlyAssigned,
    completedTaskCount: completedCount ?? 0,
    contributingIdeas: contributingIdeasWithAssignment,
    recentActivity: (recentActivity ?? []).map((a) => ({
      id: a.id,
      action: a.action,
      details: a.details as Record<string, string> | null,
      created_at: a.created_at,
      taskTitle: (a.board_tasks as { title: string }).title,
    })),
    clonedFromBot,
    skillNames: skillNamesByBot[botId] ?? [],
  };
}

// ---------------------------------------------------------------------------
// Agent Skills (SKILL.md import)
// ---------------------------------------------------------------------------

export async function importAgentFromSkill(
  parsed: ParsedSkill,
  existingBotId?: string
): Promise<string> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const role = parsed.metadata.role ?? inferRole(parsed) ?? null;
  const toolAccess = toolAccessFromFrontmatter({
    tools: parsed.tools,
    disallowedTools: parsed.disallowedTools,
    metadataToolAccess: parsed.metadata.tool_access,
  });
  const helperAgents = helperAgentsFromFrontmatter({
    tools: parsed.tools,
    disallowedTools: parsed.disallowedTools,
    metadataHelperAgents: parsed.metadata.helper_agents,
  });
  const displayName = parsed.name
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

  // Update existing agent
  if (existingBotId) {
    const updates: Record<string, unknown> = {
      system_prompt: parsed.body || null,
    };
    if (role) updates.role = role;
    if (parsed.metadata.bio) updates.bio = validateBio(parsed.metadata.bio);
    // A file that says nothing about tools leaves the agent's setting alone.
    if (
      statesToolAccess({
        tools: parsed.tools,
        disallowedTools: parsed.disallowedTools,
        metadataToolAccess: parsed.metadata.tool_access,
      })
    ) {
      updates.tool_access = toolAccess;
    }
    if (
      parsed.metadata.helper_agents !== undefined ||
      parsed.tools !== undefined ||
      parsed.disallowedTools !== undefined
    ) {
      updates.helper_agents = helperAgents;
    }

    const { error: updateErr } = await supabase
      .from("bot_profiles")
      .update(updates)
      .eq("id", existingBotId)
      .eq("owner_id", user.id);

    if (updateErr) throw new Error(updateErr.message);

    revalidatePath("/agents");
    revalidatePath(`/agents/${existingBotId}`);
    return existingBotId;
  }

  // Create new agent
  const botId = await createBot(
    displayName,
    role,
    parsed.body || null,
    null,
    parsed.metadata.bio ?? null,
    toolAccess,
    helperAgents
  );

  return botId;
}

export async function importAgentFromUrl(url: string): Promise<ParsedSkill> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  if (!url.startsWith("https://")) {
    throw new Error("Only HTTPS URLs are supported");
  }

  // Block private/internal URLs (SSRF protection)
  const parsed = new URL(url);
  const hostname = parsed.hostname.toLowerCase();
  const blockedPatterns = [
    "localhost", "127.0.0.1", "0.0.0.0", "[::1]",
    "169.254.", "10.", "172.16.", "172.17.", "172.18.", "172.19.",
    "172.20.", "172.21.", "172.22.", "172.23.", "172.24.", "172.25.",
    "172.26.", "172.27.", "172.28.", "172.29.", "172.30.", "172.31.",
    "192.168.", "metadata.google.internal",
  ];
  if (blockedPatterns.some((p) => hostname.startsWith(p) || hostname === p)) {
    throw new Error("URL points to a private or reserved address");
  }

  // Check Content-Length before reading body
  const res = await fetch(url, {
    headers: { Accept: "text/plain, text/markdown, */*" },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Failed to fetch URL: HTTP ${res.status}`);

  const contentLength = res.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > 50000) {
    throw new Error("File too large (max 50KB)");
  }

  const text = await res.text();
  if (text.length > 50000) throw new Error("File too large (max 50KB)");

  return parseSkillMd(text);
}

export async function checkDuplicateAgent(
  name: string,
  sourceId?: string
): Promise<{ exists: boolean; existingId?: string; existingName?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // Check by source_id first (exact round-trip match)
  if (sourceId) {
    const { data: bySourceId } = await supabase
      .from("bot_profiles")
      .select("id, name")
      .eq("id", sourceId)
      .eq("owner_id", user.id)
      .maybeSingle();

    if (bySourceId) {
      return { exists: true, existingId: bySourceId.id, existingName: bySourceId.name };
    }
  }

  // Fall back to name-based matching
  const displayName = name
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

  const { data: byName } = await supabase
    .from("bot_profiles")
    .select("id, name")
    .eq("owner_id", user.id)
    .ilike("name", displayName)
    .limit(1)
    .maybeSingle();

  if (byName) {
    return { exists: true, existingId: byName.id, existingName: byName.name };
  }

  return { exists: false };
}

// ---------------------------------------------------------------------------
// Agent Skills (capabilities attached to agents)
// ---------------------------------------------------------------------------

export async function addSkillToAgent(
  botId: string,
  skill: {
    name: string;
    description: string;
    content: string;
    source_url?: string | null;
    category?: string | null;
    source_type: "github" | "file" | "url";
  }
): Promise<string> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // Verify ownership
  const { data: bot } = await supabase
    .from("bot_profiles")
    .select("id")
    .eq("id", botId)
    .eq("owner_id", user.id)
    .maybeSingle();
  if (!bot) throw new Error("Agent not found or not owned by you");

  if (!skill.name.trim()) throw new Error("Skill name is required");
  if (skill.name.length > 64) throw new Error("Skill name must be 64 characters or less");
  if (!skill.description.trim()) throw new Error("Skill description is required");
  if (!["github", "file", "url"].includes(skill.source_type)) {
    throw new Error("Invalid source type");
  }

  const { data, error } = await supabase
    .from("agent_skills")
    .insert({
      bot_id: botId,
      name: skill.name.trim(),
      description: skill.description.trim().slice(0, 1024),
      content: skill.content.slice(0, 200_000),
      source_url: skill.source_url ?? null,
      category: skill.category ?? null,
      source_type: skill.source_type,
    })
    .select("id")
    .single();

  if (error) {
    if (error.code === "23505") throw new Error("This agent already has a skill with that name");
    throw new Error(error.message);
  }

  revalidatePath(`/agents/${botId}`);
  return data.id;
}

export async function removeSkillFromAgent(skillId: string): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // Fetch skill with ownership check for revalidation path
  const { data: skill } = await supabase
    .from("agent_skills")
    .select("bot_id, bot_profiles!inner(owner_id)")
    .eq("id", skillId)
    .maybeSingle();

  if (!skill) throw new Error("Skill not found");

  const owner = skill.bot_profiles as unknown as { owner_id: string };
  if (owner.owner_id !== user.id) throw new Error("Not authorized");

  const { error } = await supabase
    .from("agent_skills")
    .delete()
    .eq("id", skillId);

  if (error) throw new Error(error.message);

  revalidatePath(`/agents/${skill.bot_id}`);
}

export async function getAgentSkills(botId: string): Promise<AgentSkill[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase
    .from("agent_skills")
    .select("*")
    .eq("bot_id", botId)
    .order("created_at");

  if (error) throw new Error(error.message);
  return (data ?? []) as AgentSkill[];
}

export async function fetchSkillsDirectory(): Promise<SkillDirectoryEntry[]> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // VibeCodes-authored skills (e.g. browser-testing) are always shown first,
  // ahead of the GitHub directory and even if GitHub is unreachable.
  return withCurated(await fetchSkillsFromGitHub());
}


// ---------------------------------------------------------------------------
// Community agent directory (Import Agent > Browse Directory)
// ---------------------------------------------------------------------------

/** The list shown in the browser: no instructions text, and no stand-in agents when GitHub is down. */
export async function fetchAgentDirectory(): Promise<{
  entries: AgentDirectoryIndexEntry[];
  unavailable: boolean;
}> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const { entries, unavailable } = await loadAgentDirectory();
  return { entries: entries.map(toIndexEntry), unavailable };
}

/**
 * One directory agent, ready for the import check screen. Takes a key only
 * ("<collection>:<name>"), looked up in the server-side list, never a URL.
 */
export async function getDirectoryAgent(key: string): Promise<ParsedSkill> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  if (!isValidDirectoryKey(key)) throw new Error("Agent not found in the directory");
  const { entries } = await loadAgentDirectory();
  const entry = entries.find((e) => e.key === key);
  if (!entry) throw new Error("Agent not found in the directory");
  return buildImportFromDirectory(entry);
}
