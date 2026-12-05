import { z } from "zod";
import type { McpContext } from "../context";
import { VIBECODES_USER_ID } from "../constants";
import { copyAgentSkills } from "../../../src/lib/copy-agent-skills";
import { logger } from "../../../src/lib/logger";
import { planKitApply, type BoardAgent, type KitSource } from "../../../src/lib/kit-plan";
import type { Database } from "../../../src/types/database";
import { applyAutoRuleRetroactively } from "./workflows";

// --- List Kits ---

export const listKitsSchema = z.object({});

type AgentRole = { role: string; name_suggestion?: string };
type LabelPreset = { name: string; color: string };

export async function listKits(ctx: McpContext) {
  const { data, error } = await ctx.supabase
    .from("project_kits")
    .select("id, name, icon, description, agent_roles, label_presets, workflow_library_template_id")
    .eq("is_active", true)
    .order("display_order", { ascending: true });

  if (error) throw new Error(`Failed to list kits: ${error.message}`);

  const kitIds = (data ?? []).map((k) => k.id);

  // Fetch workflow mappings for all kits
  const mappingsByKit = new Map<string, { label_name: string; template_name: string; step_count: number; is_primary: boolean }[]>();
  if (kitIds.length > 0) {
    const { data: mappings } = await ctx.supabase
      .from("kit_workflow_mappings")
      .select("kit_id, label_name, is_primary, template:workflow_library_templates!kit_workflow_mappings_workflow_library_template_id_fkey(name, steps)")
      .in("kit_id", kitIds);

    if (mappings) {
      for (const m of mappings as unknown[]) {
        const mapping = m as {
          kit_id: string;
          label_name: string;
          is_primary: boolean;
          template: { name: string; steps: unknown[] } | null;
        };
        if (!mapping.template) continue;
        const kitMappings = mappingsByKit.get(mapping.kit_id) ?? [];
        kitMappings.push({
          label_name: mapping.label_name,
          template_name: mapping.template.name,
          step_count: mapping.template.steps?.length ?? 0,
          is_primary: mapping.is_primary,
        });
        mappingsByKit.set(mapping.kit_id, kitMappings);
      }
    }
  }

  return (data ?? []).map((kit) => {
    const kitMappings = mappingsByKit.get(kit.id) ?? [];
    return {
      id: kit.id,
      name: kit.name,
      icon: kit.icon,
      description: kit.description,
      agent_role_count: (kit.agent_roles as AgentRole[])?.length ?? 0,
      label_count: (kit.label_presets as LabelPreset[])?.length ?? 0,
      has_workflow_template: !!kit.workflow_library_template_id || kitMappings.length > 0,
      workflow_mappings: kitMappings.length > 0 ? kitMappings : undefined,
    };
  });
}

// --- Apply Kit ---

export const applyKitSchema = z.object({
  idea_id: z.string().uuid().describe("The idea ID to apply the kit to"),
  kit_id: z.string().uuid().describe("The project kit ID to apply"),
});

export async function applyKitMcp(
  ctx: McpContext,
  params: z.infer<typeof applyKitSchema>
) {
  // Verify team membership (author, collaborator, or pooled agent)
  const { data: idea } = await ctx.supabase
    .from("ideas")
    .select("author_id")
    .eq("id", params.idea_id)
    .maybeSingle();
  if (!idea) throw new Error("Idea not found");

  const isAuthor = idea.author_id === ctx.userId;
  let isTeamMember = isAuthor;
  if (!isTeamMember) {
    const { data: collab } = await ctx.supabase
      .from("collaborators")
      .select("id")
      .eq("idea_id", params.idea_id)
      .eq("user_id", ctx.userId)
      .maybeSingle();
    isTeamMember = !!collab;
  }
  if (!isTeamMember) {
    const { data: agent } = await ctx.supabase
      .from("idea_agents")
      .select("bot_id")
      .eq("idea_id", params.idea_id)
      .eq("bot_id", ctx.userId)
      .maybeSingle();
    isTeamMember = !!agent;
  }
  if (!isTeamMember) throw new Error("You must be a team member to apply a kit");

  return applyKitToIdea(ctx, params.idea_id, params.kit_id);
}


type LibTemplate = { id: string; name: string; description: string | null; steps: unknown };

/**
 * Core kit-application logic: clone/reuse agents, create board labels, import
 * workflow templates + auto-rules, and set `ideas.project_kit_id`. Shared by
 * `applyKitMcp` (standalone `apply_kit` tool, team-membership pre-checked by
 * the caller above) and `createIdea` (atomic create-with-kit — the caller is
 * the idea's brand-new author, so no separate team-membership check is
 * needed there).
 *
 * Card #443: it follows the same plan as the web app (src/lib/kit-plan.ts),
 * so applying a kit to a board that already has some of it adds only what's
 * missing: never a second copy of a workflow, never a second trigger for a
 * label, and the counts are only of things really saved. Unlike the web app
 * it doesn't start the new workflows on existing cards (use
 * apply_auto_rule_retroactively for that).
 */
export async function applyKitToIdea(
  ctx: McpContext,
  ideaId: string,
  kitId: string
) {
  // Fetch the kit
  const { data: kit, error: kitError } = await ctx.supabase
    .from("project_kits")
    .select("*")
    .eq("id", kitId)
    .eq("is_active", true)
    .maybeSingle();

  if (kitError) throw new Error(`Failed to fetch kit: ${kitError.message}`);
  if (!kit) throw new Error("Kit not found or inactive");

  const ownerId = ctx.ownerUserId ?? ctx.userId;
  const result = {
    agentsCreated: 0,
    // Agents you already had that are on this board's team (joined, or already there).
    agentsSkipped: 0,
    // Roles whose agent couldn't be made (including a failed skills copy, which
    // discards the half-made copy): reported rather than silently one short.
    agentsFailed: [] as { role: string; reason: string }[],
    labelsCreated: 0,
    templatesImported: 0,
    triggersCreated: 0,
    // Cards that already carried a matching label and got the new workflow.
    workflowsAttachedToCards: 0,
    workflowsSuggestedOnCards: 0,
    retroactiveError: undefined as string | undefined,
  };
  const createdRuleIds: string[] = [];

  // The kit's workflows and triggers.
  const libraryTemplates = new Map<string, LibTemplate>();
  const workflows: KitSource["workflows"] = [];
  const triggers: KitSource["triggers"] = [];
  const { data: mappings, error: mappingsError } = await ctx.supabase
    .from("kit_workflow_mappings")
    .select(
      "label_name, is_primary, template:workflow_library_templates!kit_workflow_mappings_workflow_library_template_id_fkey(id, name, description, steps, is_active)"
    )
    .eq("kit_id", kitId);
  if (mappingsError) throw new Error(`Failed to read the kit's workflows: ${mappingsError.message}`);

  if (mappings && mappings.length > 0) {
    for (const row of mappings as unknown[]) {
      const m = row as { label_name: string; is_primary: boolean; template: (LibTemplate & { is_active: boolean }) | null };
      if (!m.template || !m.template.is_active) continue;
      if (!libraryTemplates.has(m.template.id)) {
        libraryTemplates.set(m.template.id, m.template);
        workflows.push({ libraryTemplateId: m.template.id, name: m.template.name });
      }
      triggers.push({ labelName: m.label_name, libraryTemplateId: m.template.id, isPrimary: m.is_primary });
    }
  } else if (kit.workflow_library_template_id) {
    // Fallback: old singular template flow
    const { data: libTemplate } = await ctx.supabase
      .from("workflow_library_templates")
      .select("id, name, description, steps")
      .eq("id", kit.workflow_library_template_id)
      .eq("is_active", true)
      .maybeSingle();
    if (libTemplate) {
      libraryTemplates.set(libTemplate.id, libTemplate as LibTemplate);
      workflows.push({ libraryTemplateId: libTemplate.id, name: libTemplate.name });
      if (kit.auto_rule_label) {
        triggers.push({ labelName: kit.auto_rule_label, libraryTemplateId: libTemplate.id, isPrimary: true });
      }
    }
  }

  // What the board has today. A failed read stops here, so nothing is added twice.
  const [team, owned, boardWorkflows, boardLabels, rules] = await Promise.all([
    ctx.supabase.from("idea_agents").select("bot_id, bot_profiles!inner(id, name, role)").eq("idea_id", ideaId),
    ctx.supabase.from("bot_profiles").select("id, name, role").eq("owner_id", ownerId),
    ctx.supabase.from("workflow_templates").select("id, name").eq("idea_id", ideaId),
    ctx.supabase.from("board_labels").select("id, name, color").eq("idea_id", ideaId),
    ctx.supabase.from("workflow_auto_rules").select("label_id, template_id").eq("idea_id", ideaId),
  ]);
  const readError = [team, owned, boardWorkflows, boardLabels, rules].find((r) => r.error)?.error;
  if (readError) throw new Error(`Failed to read the board: ${readError.message}`);

  const plan = planKitApply(
    {
      agentRoles: ((kit.agent_roles ?? []) as AgentRole[]).filter((r) => r && r.role),
      labelPresets: ((kit.label_presets ?? []) as LabelPreset[]).filter((l) => l && l.name),
      workflows,
      triggers,
    },
    {
      teamAgents: ((team.data ?? []) as unknown[]).flatMap((row) => {
        const bot = (row as { bot_profiles: BoardAgent | BoardAgent[] | null }).bot_profiles;
        const b = Array.isArray(bot) ? bot[0] : bot;
        return b ? [{ id: b.id, name: b.name, role: b.role }] : [];
      }),
      ownedAgents: (owned.data ?? []).map((b) => ({ id: b.id, name: b.name, role: b.role })),
      workflows: (boardWorkflows.data ?? []).map((w) => ({ id: w.id, name: w.name })),
      labels: (boardLabels.data ?? []).map((l) => ({ id: l.id, name: l.name, color: l.color })),
      triggers: (rules.data ?? []).map((r) => ({ labelId: r.label_id, templateId: r.template_id })),
      openLabelledCards: [],
    }
  );
  result.agentsSkipped = plan.agents.onBoard.length;

  // 1. Agents: yours join the team; missing roles are copied from the library.
  const botIdsToAllocate: string[] = plan.agents.join.map((a) => a.botId);
  let joined = plan.agents.join.length;

  if (plan.agents.create.length > 0) {
    // Fetch library agents (admin-owned, published) to clone from
    const { data: libraryAgents } = await ctx.supabase
      .from("bot_profiles")
      .select("*")
      .eq("owner_id", VIBECODES_USER_ID)
      .eq("is_active", true)
      .eq("is_published", true);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const libraryByRole = new Map<string, any>(
      (libraryAgents ?? [])
        .filter((b) => b.role)
        .map((b) => [b.role!.toLowerCase(), b])
    );

    for (const agentRole of plan.agents.create) {
      try {
        let newBotId: string | null = null;
        const libraryAgent = libraryByRole.get(agentRole.role.toLowerCase());
        if (libraryAgent) {
          const { data: clonedId, error: cloneError } = await ctx.supabase.rpc("create_bot_user", {
            p_owner_id: ownerId,
            p_name: libraryAgent.name,
            p_role: libraryAgent.role,
            p_system_prompt: libraryAgent.system_prompt,
            p_avatar_url: libraryAgent.avatar_url,
          });
          if (cloneError) throw new Error(cloneError.message);
          if (clonedId) {
            // Filed skills come with the copy; a failure discards the copy and
            // lands in the catch below, so the agent isn't counted as created.
            await copyAgentSkills(ctx.supabase, libraryAgent.id, clonedId, ownerId);
            const { error: copyError } = await ctx.supabase
              .from("bot_profiles")
              .update({
                bio: libraryAgent.bio,
                tool_access: libraryAgent.tool_access,
                helper_agents: libraryAgent.helper_agents,
                cloned_from: libraryAgent.id,
              })
              .eq("id", clonedId)
              .eq("owner_id", ownerId);
            if (copyError) throw new Error(copyError.message);
            newBotId = clonedId;
          }
        } else {
          const { data: botUser, error: botError } = await ctx.supabase.rpc("create_bot_user", {
            p_owner_id: ownerId,
            p_name: agentRole.nameSuggestion,
            p_role: agentRole.role,
          });
          if (botError) throw new Error(botError.message);
          newBotId = botUser ?? null;
        }

        if (!newBotId) throw new Error("The agent wasn't created");
        botIdsToAllocate.push(newBotId);
        result.agentsCreated++;
      } catch (err) {
        result.agentsFailed.push({
          role: agentRole.role,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  for (const botId of botIdsToAllocate) {
    const { error } = await ctx.supabase.from("idea_agents").upsert(
      { idea_id: ideaId, bot_id: botId, added_by: ownerId },
      { onConflict: "idea_id,bot_id", ignoreDuplicates: true }
    );
    if (error) {
      logger.warn("applyKitToIdea: agent not added to the board's team", { ideaId, botId, error: error.message });
      if (joined > 0 && plan.agents.join.some((a) => a.botId === botId)) joined--;
    }
  }
  result.agentsSkipped += joined;

  // 2. Labels the board doesn't have (ignoring capitals).
  const labelIdByName = new Map<string, string>();
  for (const preset of plan.labels.add) {
    const { data: label, error } = await ctx.supabase
      .from("board_labels")
      .insert({ idea_id: ideaId, name: preset.name, color: preset.color })
      .select("id")
      .single();
    if (error || !label) {
      logger.warn("applyKitToIdea: label not added", { ideaId, label: preset.name, error: error?.message });
      continue;
    }
    labelIdByName.set(preset.name.trim().toLowerCase(), label.id);
    result.labelsCreated++;
  }

  // 3. Workflows the board doesn't have by name.
  const templateIdByLibId = new Map<string, string>(
    plan.workflows.onBoard.map((w) => [w.libraryTemplateId, w.id])
  );
  for (const wf of plan.workflows.add) {
    const lib = libraryTemplates.get(wf.libraryTemplateId);
    if (!lib) continue;
    const { data: newTemplate, error } = await ctx.supabase
      .from("workflow_templates")
      .insert({
        idea_id: ideaId,
        name: lib.name,
        description: lib.description,
        steps: lib.steps as Database["public"]["Tables"]["workflow_templates"]["Insert"]["steps"],
        created_by: ownerId,
      })
      .select("id")
      .single();
    if (error || !newTemplate) {
      logger.warn("applyKitToIdea: workflow not added", { ideaId, workflow: lib.name, error: error?.message });
      continue;
    }
    templateIdByLibId.set(wf.libraryTemplateId, newTemplate.id);
    result.templatesImported++;
  }

  // 4. Triggers: one per label, counted only when saved.
  for (const t of plan.triggers.add) {
    const labelId = t.labelId ?? labelIdByName.get(t.labelName.trim().toLowerCase());
    const templateId = t.boardTemplateId ?? templateIdByLibId.get(t.libraryTemplateId);
    if (!labelId || !templateId) continue;
    const { data: newRule, error } = await ctx.supabase
      .from("workflow_auto_rules")
      .insert({ idea_id: ideaId, label_id: labelId, template_id: templateId })
      .select("id")
      .single();
    if (error || !newRule) {
      logger.warn("applyKitToIdea: trigger not added", { ideaId, label: t.labelName, error: error?.message });
      continue;
    }
    result.triggersCreated++;
    createdRuleIds.push(newRule.id);
  }

  // 5. Set project_kit_id on the idea
  const { error: kitIdError } = await ctx.supabase
    .from("ideas")
    .update({ project_kit_id: kitId })
    .eq("id", ideaId);
  if (kitIdError) {
    logger.warn("applyKitToIdea: couldn't record the kit on the idea", { ideaId, kitId, error: kitIdError.message });
  }

  // 6. Attach the new workflows to cards that already carry a matching label,
  // as the website's kit apply does. Non-fatal: the kit is already applied.
  for (const ruleId of createdRuleIds) {
    try {
      const r = await applyAutoRuleRetroactively(ctx, { rule_id: ruleId });
      result.workflowsAttachedToCards += r.applied ?? 0;
      result.workflowsSuggestedOnCards += (r as { suggested?: number }).suggested ?? 0;
    } catch (e) {
      result.retroactiveError = e instanceof Error ? e.message : String(e);
    }
  }

  return { success: true, ...result };
}
