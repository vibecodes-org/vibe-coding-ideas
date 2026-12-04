import { z } from "zod";
import type { McpContext } from "../context";
import { copyAgentSkills } from "../../../src/lib/copy-agent-skills";
import { fetchAgentSkills } from "../../../src/lib/fetch-agent-skills";
import { composePersonaPrompt } from "../lib/persona-prompt";

// --- Schemas ---

export const listBotsSchema = z.object({
  owner_id: z
    .string()
    .uuid()
    .optional()
    .describe("Filter by owner user ID. Defaults to current user."),
});

export const getBotPromptSchema = z.object({
  agent_id: z
    .string()
    .uuid()
    .optional()
    .describe("Agent ID to get the prompt for. Omit to resolve against ctx.userId (a stdio install's configured identity; back-compatible)."),
  as_persona: z
    .boolean()
    .optional()
    .describe(
      "true: return the agent's persona exactly as claim_next_step would have sent it as persona_prompt — the system prompt, the read-only Tools note when it applies, and the agent's skills in full — as `persona_prompt`. Never use it to swap in for a native vc- helper claim_next_step named: that agent is never optional. If it can't be loaded, try the same agent under another tier/effort name, otherwise tell the user and stop; use this only after they explicitly say yes. Omit for the raw profile."
    ),
  agent: z
    .enum(["claude", "codex", "antigravity"])
    .optional()
    .describe(
      "With as_persona: which agent will run the persona. Defaults to claude. Claude's persona ends with a short note about checking back during slow work; codex's and antigravity's do not.",
    ),
});

export const setBotIdentitySchema = z.object({
  agent_id: z
    .string()
    .uuid()
    .optional()
    .describe("Agent ID to switch to. Omit both agent_id and agent_name to reset to default."),
  agent_name: z
    .string()
    .optional()
    .describe(
      "Agent name to search for (if agent_id not provided). Resolved against the idea's team when idea_id is given, then your own agents; ambiguous names error with the candidate list — prefer agent_id."
    ),
  idea_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Scope agent_name resolution to this idea's agent team first. Ignored when agent_id is provided."
    ),
});

export const createBotSchema = z.object({
  name: z.string().min(1).max(100).describe("Agent display name"),
  role: z.string().max(50).optional().describe("Agent role (e.g. Developer, QA Tester)"),
  system_prompt: z
    .string()
    .max(10000)
    .optional()
    .describe("System prompt for the agent persona"),
  avatar_url: z.string().url().optional().describe("Avatar URL for the agent"),
  bio: z.string().max(500).optional().describe("Short tagline/bio for the agent"),
  tool_access: z
    .enum(["full", "read_only"])
    .optional()
    .describe(
      "What the agent can do. full (default): can read and change files. read_only: told not to create, edit or delete files, and in the in-app Claude Code terminal its file-editing tools are switched off. For reviewers and checkers."
    ),
  helper_agents: z
    .enum(["allowed", "blocked"])
    .optional()
    .describe(
      "Whether the agent can start its own helper agents. allowed (default): it can. blocked (shown as Works alone): in Claude Code its helper-starting tool is switched off and it is told to do the work itself. Codex is not affected."
    ),
});

export const toggleAgentVoteSchema = z.object({
  bot_id: z.string().uuid().describe("The bot profile ID to vote on"),
});

export const cloneAgentSchema = z.object({
  bot_id: z.string().uuid().describe("The published bot profile ID to clone"),
});

export const publishAgentSchema = z.object({
  bot_id: z.string().uuid().describe("The bot profile ID to publish/unpublish"),
  is_published: z.boolean().describe("Whether to publish or unpublish"),
});

export const listCommunityAgentsSchema = z.object({
  search: z.string().optional().describe("Search in name, bio, and role"),
  role: z.string().optional().describe("Filter by role"),
  sort: z
    .enum(["popular", "newest", "most_cloned"])
    .optional()
    .default("popular")
    .describe("Sort order"),
  limit: z.number().min(1).max(50).optional().default(20).describe("Max results"),
});

export const listFeaturedTeamsSchema = z.object({
  include_inactive: z
    .boolean()
    .optional()
    .default(false)
    .describe("Include inactive teams (admin only). Defaults to false."),
});

// --- Handlers ---

export async function listBots(
  ctx: McpContext,
  args: z.infer<typeof listBotsSchema>
) {
  const ownerId = args.owner_id ?? ctx.ownerUserId ?? ctx.userId;

  const { data, error } = await ctx.supabase
    .from("bot_profiles")
    .select("*, user:users!bot_profiles_id_fkey(avatar_url, full_name)")
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: true });

  if (error) throw new Error(error.message);

  return (data ?? []).map((bot) => {
    // The joined `user` relation may be inferred as an object or single-element array.
    const joinedUser = bot.user as
      | { avatar_url: string | null }
      | { avatar_url: string | null }[]
      | null;
    const userRow = Array.isArray(joinedUser) ? joinedUser[0] : joinedUser;
    return {
      id: bot.id,
      name: bot.name,
      role: bot.role,
      system_prompt: bot.system_prompt,
      is_active: bot.is_active,
      bio: bot.bio,
      tool_access: bot.tool_access,
      helper_agents: bot.helper_agents,
      is_published: bot.is_published,
      community_upvotes: bot.community_upvotes,
      times_cloned: bot.times_cloned,
      avatar_url: bot.avatar_url ?? userRow?.avatar_url ?? null,
      created_at: bot.created_at,
    };
  });
}

export async function getBotPrompt(
  ctx: McpContext,
  args: z.infer<typeof getBotPromptSchema>
) {
  const botId = args.agent_id ?? ctx.userId;

  const { data, error } = await ctx.supabase
    .from("bot_profiles")
    .select("id, name, role, system_prompt, tool_access, helper_agents")
    .eq("id", botId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("Agent profile not found");

  if (args.as_persona) {
    // Same function and inputs as the claim's persona_prompt (card 5e654dd1).
    const skillRows = (await fetchAgentSkills(ctx.supabase, [data.id])).get(data.id) ?? [];
    const { prompt } = composePersonaPrompt(data.id, data, skillRows, args.agent ?? "claude");
    return { id: data.id, name: data.name, role: data.role, persona_prompt: prompt };
  }

  return data;
}

/**
 * Phase A deprecation stub (docs/agent-voice-comments-design.html §4.1, §4.3).
 *
 * set_agent_identity used to persist an ambient "active bot" onto the
 * connection (`mcp_agent_sessions`) that every subsequent tool call read back
 * as ctx.userId. That's the exact mechanism this feature retires: attribution
 * now comes from verifiable claim state (claim_token for completion,
 * work_token for comment voice, an explicit agent_id for discussion replies)
 * instead of session-scoped identity that could drift under concurrency.
 *
 * The tool stays REGISTERED through Phase A — a client running on stale
 * cached instructions that still calls it gets this instructive error
 * instead of a mystery "unknown tool" failure — and its args are accepted
 * but ignored: this call changes nothing. onIdentityChange is intentionally
 * never invoked. Phase B removes the registration entirely.
 */
export async function setBotIdentity(
  _ctx: McpContext,
  _args: z.infer<typeof setBotIdentitySchema>,
  _onIdentityChange: (botId: string | null) => void
): Promise<never> {
  throw new Error(
    "set_agent_identity is retired. Attribution now flows from claim_next_step: completion via the " +
    "claim_token, comment voice via the work_token, discussion replies via add_discussion_reply's " +
    "agent_id. This call changed nothing."
  );
}

export async function createBot(
  ctx: McpContext,
  args: z.infer<typeof createBotSchema>
) {
  const ownerId = ctx.ownerUserId ?? ctx.userId;

  const { data, error } = await ctx.supabase.rpc("create_bot_user", {
    p_name: args.name,
    p_owner_id: ownerId,
    p_role: args.role ?? null,
    p_system_prompt: args.system_prompt ?? null,
    p_avatar_url: args.avatar_url ?? null,
  });

  if (error) throw new Error(error.message);

  // Set extended fields via follow-up UPDATE
  const extras: Record<string, unknown> = {};
  if (args.bio) extras.bio = args.bio.trim();
  if (args.tool_access && args.tool_access !== "full") extras.tool_access = args.tool_access;
  if (args.helper_agents === "blocked") extras.helper_agents = "blocked";
  if (Object.keys(extras).length > 0) {
    const { error: extrasErr } = await ctx.supabase
      .from("bot_profiles")
      .update(extras)
      .eq("id", data)
      .eq("owner_id", ownerId);
    if (extrasErr) throw new Error(extrasErr.message);
  }

  // Fetch the created profile
  const { data: profile } = await ctx.supabase
    .from("bot_profiles")
    .select("id, name, role, system_prompt, is_active, avatar_url, bio, is_published, tool_access, helper_agents")
    .eq("id", data)
    .single();

  return profile;
}

export async function toggleAgentVote(
  ctx: McpContext,
  args: z.infer<typeof toggleAgentVoteSchema>
) {
  const userId = ctx.ownerUserId ?? ctx.userId;

  const { data: existing } = await ctx.supabase
    .from("agent_votes")
    .select("id")
    .eq("bot_id", args.bot_id)
    .eq("user_id", userId)
    .maybeSingle();

  if (existing) {
    const { error } = await ctx.supabase
      .from("agent_votes")
      .delete()
      .eq("bot_id", args.bot_id)
      .eq("user_id", userId);
    if (error) throw new Error(error.message);
    return { voted: false };
  } else {
    const { error } = await ctx.supabase.from("agent_votes").insert({
      bot_id: args.bot_id,
      user_id: userId,
    });
    if (error) throw new Error(error.message);
    return { voted: true };
  }
}

export async function cloneAgent(
  ctx: McpContext,
  args: z.infer<typeof cloneAgentSchema>
) {
  const ownerId = ctx.ownerUserId ?? ctx.userId;

  // Fetch published source bot
  const { data: source, error: fetchErr } = await ctx.supabase
    .from("bot_profiles")
    .select("*")
    .eq("id", args.bot_id)
    .eq("is_published", true)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!source) throw new Error("Agent not found or not published");

  // Create clone
  const { data: newId, error: createErr } = await ctx.supabase.rpc("create_bot_user", {
    p_name: source.name,
    p_owner_id: ownerId,
    p_role: source.role,
    p_system_prompt: source.system_prompt,
    p_avatar_url: source.avatar_url,
  });

  if (createErr) throw new Error(createErr.message);

  // Filed skills come with the copy (and a failure discards it).
  await copyAgentSkills(ctx.supabase, source.id, newId as string, ownerId);

  // Set extended fields + provenance, and atomically increment source counter
  const [updateResult, rpcResult] = await Promise.all([
    ctx.supabase
      .from("bot_profiles")
      .update({
        bio: source.bio,
        tool_access: source.tool_access,
        helper_agents: source.helper_agents,
        cloned_from: args.bot_id,
      })
      .eq("id", newId)
      .eq("owner_id", ownerId),
    ctx.supabase.rpc("increment_times_cloned", { p_bot_id: args.bot_id }),
  ]);

  if (updateResult.error) throw new Error(updateResult.error.message);
  if (rpcResult.error) throw new Error(rpcResult.error.message);

  return { cloned_bot_id: newId, source_name: source.name };
}

export async function publishAgent(
  ctx: McpContext,
  args: z.infer<typeof publishAgentSchema>
) {
  const ownerId = ctx.ownerUserId ?? ctx.userId;

  const updates: Record<string, unknown> = {
    is_published: args.is_published,
  };

  const { error } = await ctx.supabase
    .from("bot_profiles")
    .update(updates)
    .eq("id", args.bot_id)
    .eq("owner_id", ownerId);

  if (error) throw new Error(error.message);
  return { success: true, is_published: args.is_published };
}

export async function listCommunityAgents(
  ctx: McpContext,
  args: z.infer<typeof listCommunityAgentsSchema>
) {
  let query = ctx.supabase
    .from("bot_profiles")
    .select("id, name, role, bio, community_upvotes, times_cloned, avatar_url, created_at, owner:users!bot_profiles_owner_id_fkey(id, full_name)")
    .eq("is_published", true);

  if (args.search) {
    // Escape PostgREST special characters to prevent filter injection
    const s = args.search.replace(/[%_\\]/g, "\\$&").replace(/[.,()]/g, "");
    query = query.or(
      `name.ilike.%${s}%,bio.ilike.%${s}%,role.ilike.%${s}%`
    );
  }
  if (args.role) {
    query = query.ilike("role", args.role);
  }

  switch (args.sort) {
    case "newest":
      query = query.order("created_at", { ascending: false });
      break;
    case "most_cloned":
      query = query.order("times_cloned", { ascending: false });
      break;
    default:
      query = query.order("community_upvotes", { ascending: false });
  }

  const { data, error } = await query.limit(args.limit ?? 20);
  if (error) throw new Error(error.message);

  return data ?? [];
}

export async function listFeaturedTeams(
  ctx: McpContext,
  args: z.infer<typeof listFeaturedTeamsSchema>
) {
  let query = ctx.supabase
    .from("featured_teams")
    .select(
      "id, name, icon, description, display_order, is_active, created_at, agents:featured_team_agents(id, display_description, display_order, bot:bot_profiles(id, name, role, avatar_url, bio))"
    )
    .order("display_order", { ascending: true });

  if (!args.include_inactive) {
    query = query.eq("is_active", true);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  return (data ?? []).map((team) => ({
    ...team,
    agents: ((team.agents as unknown[]) ?? []).sort(
      (a: unknown, b: unknown) =>
        ((a as { display_order?: number }).display_order ?? 0) -
        ((b as { display_order?: number }).display_order ?? 0)
    ),
  }));
}
