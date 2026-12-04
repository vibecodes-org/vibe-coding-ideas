import { z } from "zod";
import type { McpContext } from "../context";
import { VIBECODES_USER_ID } from "../constants";
import { copyAgentSkills } from "../../../src/lib/copy-agent-skills";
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

/**
 * Core kit-application logic: clone/reuse agents, create board labels, import
 * workflow templates + auto-rules, and set `ideas.project_kit_id`. Shared by
 * `applyKitMcp` (standalone `apply_kit` tool, team-membership pre-checked by
 * the caller above) and `createIdea` (atomic create-with-kit — the caller is
 * the idea's brand-new author, so no separate team-membership check is
 * needed there).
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

  const agentRoles = (kit.agent_roles ?? []) as AgentRole[];
  const labelPresets = (kit.label_presets ?? []) as LabelPreset[];
  const result = {
    agentsCreated: 0,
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

  const ownerId = ctx.ownerUserId ?? ctx.userId;

  // 1. Clone agents (skip existing roles, reuse matching agents)
  if (agentRoles.length > 0) {
    const { data: existingBots } = await ctx.supabase
      .from("bot_profiles")
      .select("id, role")
      .eq("owner_id", ownerId);

    const existingBotsByRole = new Map(
      (existingBots ?? [])
        .filter((b) => b.role)
        .map((b) => [b.role!.toLowerCase(), b.id])
    );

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

    const botIdsToAllocate: string[] = [];

    for (const agentRole of agentRoles) {
      const roleLower = agentRole.role?.toLowerCase();
      if (roleLower && existingBotsByRole.has(roleLower)) {
        botIdsToAllocate.push(existingBotsByRole.get(roleLower)!);
        result.agentsSkipped++;
        continue;
      }

      try {
        let newBotId: string | null = null;

        const libraryAgent = roleLower ? libraryByRole.get(roleLower) : null;
        if (libraryAgent) {
          const { data: clonedId } = await ctx.supabase.rpc("create_bot_user", {
            p_owner_id: ownerId,
            p_name: libraryAgent.name,
            p_role: libraryAgent.role,
            p_system_prompt: libraryAgent.system_prompt,
            p_avatar_url: libraryAgent.avatar_url,
          });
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
          const { data: botUser } = await ctx.supabase.rpc("create_bot_user", {
            p_owner_id: ownerId,
            p_name: agentRole.name_suggestion || agentRole.role,
            p_role: agentRole.role,
          });
          if (botUser) {
            newBotId = botUser;
          }
        }

        if (newBotId) {
          botIdsToAllocate.push(newBotId);
          result.agentsCreated++;
        }
      } catch (err) {
        result.agentsFailed.push({
          role: agentRole.role,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    for (const botId of botIdsToAllocate) {
      try {
        await ctx.supabase.from("idea_agents").upsert({
          idea_id: ideaId,
          bot_id: botId,
          added_by: ownerId,
        }, { onConflict: "idea_id,bot_id", ignoreDuplicates: true });
      } catch {
        // Skip duplicates
      }
    }
  }

  // 2. Create board labels (skip existing)
  if (labelPresets.length > 0) {
    const { data: existingLabels } = await ctx.supabase
      .from("board_labels")
      .select("name")
      .eq("idea_id", ideaId);

    const existingLabelNames = new Set(
      (existingLabels ?? []).map((l) => l.name.toLowerCase())
    );

    for (const preset of labelPresets) {
      if (existingLabelNames.has(preset.name.toLowerCase())) continue;
      try {
        await ctx.supabase.from("board_labels").insert({
          idea_id: ideaId,
          name: preset.name,
          color: preset.color,
        });
        result.labelsCreated++;
      } catch {
        // Skip individual failures
      }
    }
  }

  // 3. Import workflow templates from kit_workflow_mappings
  const { data: mappings } = await ctx.supabase
    .from("kit_workflow_mappings")
    .select("label_name, is_primary, workflow_library_template_id")
    .eq("kit_id", kitId);

  // What this board already has, so applying the same kit twice does not copy
  // its workflows again: copies are matched by name, and a label that already
  // has a trigger (one per label, UNIQUE(idea_id, label_id)) is left alone.
  const { data: existingTemplates } = await ctx.supabase
    .from("workflow_templates")
    .select("id, name")
    .eq("idea_id", ideaId);
  const templateIdByName = new Map(
    (existingTemplates ?? []).map((t) => [t.name.toLowerCase(), t.id])
  );
  const { data: existingRules } = await ctx.supabase
    .from("workflow_auto_rules")
    .select("label_id")
    .eq("idea_id", ideaId);
  const labelsWithRule = new Set((existingRules ?? []).map((r) => r.label_id));

  if (mappings && mappings.length > 0) {
    // Fetch all board labels for this idea
    const { data: boardLabels } = await ctx.supabase
      .from("board_labels")
      .select("id, name")
      .eq("idea_id", ideaId);

    const labelsByName = new Map(
      (boardLabels ?? []).map((l) => [l.name.toLowerCase(), l.id])
    );

    // Deduplicate: group mappings by library template ID
    const templateToLabels = new Map<string, { labelName: string }[]>();
    for (const m of mappings) {
      const existing = templateToLabels.get(m.workflow_library_template_id) ?? [];
      existing.push({ labelName: m.label_name });
      templateToLabels.set(m.workflow_library_template_id, existing);
    }

    for (const [libTemplateId, labels] of templateToLabels) {
      try {
        const { data: libTemplate } = await ctx.supabase
          .from("workflow_library_templates")
          .select("*")
          .eq("id", libTemplateId)
          .eq("is_active", true)
          .maybeSingle();

        if (!libTemplate) continue;

        let templateId = templateIdByName.get(libTemplate.name.toLowerCase());
        if (!templateId) {
          const { data: newTemplate } = await ctx.supabase
            .from("workflow_templates")
            .insert({
              idea_id: ideaId,
              name: libTemplate.name,
              description: libTemplate.description,
              steps: libTemplate.steps,
              created_by: ownerId,
            })
            .select("id")
            .single();

          if (!newTemplate) continue;
          templateId = newTemplate.id;
          templateIdByName.set(libTemplate.name.toLowerCase(), newTemplate.id);
          result.templatesImported++;
        }

        for (const { labelName } of labels) {
          const labelId = labelsByName.get(labelName.toLowerCase());
          if (!labelId || labelsWithRule.has(labelId)) continue;

          const { data: newRule, error: ruleError } = await ctx.supabase
            .from("workflow_auto_rules")
            .insert({
              idea_id: ideaId,
              label_id: labelId,
              template_id: templateId,
            })
            .select("id")
            .single();
          // A failed insert comes back as an error, not a throw: only count rules that exist.
          if (ruleError || !newRule) continue;
          labelsWithRule.add(labelId);
          result.triggersCreated++;
          createdRuleIds.push(newRule.id);
        }
      } catch {
        // Non-fatal
      }
    }
  } else if (kit.workflow_library_template_id) {
    // Fallback: old singular template flow
    try {
      const { data: libTemplate } = await ctx.supabase
        .from("workflow_library_templates")
        .select("*")
        .eq("id", kit.workflow_library_template_id)
        .eq("is_active", true)
        .maybeSingle();

      if (libTemplate) {
        let templateId = templateIdByName.get(libTemplate.name.toLowerCase());
        if (!templateId) {
          const { data: newTemplate } = await ctx.supabase
            .from("workflow_templates")
            .insert({
              idea_id: ideaId,
              name: libTemplate.name,
              description: libTemplate.description,
              steps: libTemplate.steps,
              created_by: ownerId,
            })
            .select("id")
            .single();
          if (newTemplate) {
            templateId = newTemplate.id;
            result.templatesImported = 1;
          }
        }

        if (templateId && kit.auto_rule_label) {
          const { data: matchingLabel } = await ctx.supabase
            .from("board_labels")
            .select("id")
            .eq("idea_id", ideaId)
            .ilike("name", kit.auto_rule_label)
            .maybeSingle();

          if (matchingLabel && !labelsWithRule.has(matchingLabel.id)) {
            const { data: newRule, error: ruleError } = await ctx.supabase
              .from("workflow_auto_rules")
              .insert({
                idea_id: ideaId,
                label_id: matchingLabel.id,
                template_id: templateId,
              })
              .select("id")
              .single();
            if (!ruleError && newRule) {
              result.triggersCreated = 1;
              createdRuleIds.push(newRule.id);
            }
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // 4. Set project_kit_id on the idea
  await ctx.supabase
    .from("ideas")
    .update({ project_kit_id: kitId })
    .eq("id", ideaId);

  // 5. Attach the new workflows to cards that already carry a matching label,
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
