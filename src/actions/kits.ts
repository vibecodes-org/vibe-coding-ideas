"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { allocateAllAgents } from "./idea-agents";
import { cloneBotProfile } from "./bots";
import { triggerAutoRulesForTasks } from "./board";
import { BOT_ROLE_TEMPLATES, VIBECODES_USER_ID } from "@/lib/constants";
import { generateInstructions } from "@/lib/agent-instructions";
import { chunkIds } from "@/lib/db-helpers";
import { logger } from "@/lib/logger";
import type { Database } from "@/types/database";
import type { BotProfile } from "@/types";

type ProjectKit = Database["public"]["Tables"]["project_kits"]["Row"];
type AgentRole = {
  role: string;
  name_suggestion: string;
  system_prompt_template?: string;
};
type LabelPreset = { name: string; color: string };

export async function getActiveKits(): Promise<ProjectKit[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_kits")
    .select("*")
    .eq("is_active", true)
    .order("display_order", { ascending: true });

  if (error) throw new Error(error.message);
  return (data ?? []) as ProjectKit[];
}

export type WorkflowMapping = {
  label_name: string;
  template_name: string;
  template_step_count: number;
  template_steps: { title: string; requires_approval?: boolean }[];
  is_primary: boolean;
};

export type KitWithSteps = ProjectKit & {
  workflow_steps: { title: string; requires_approval?: boolean }[];
  workflow_mappings: WorkflowMapping[];
};

export async function getActiveKitsWithSteps(): Promise<KitWithSteps[]> {
  const supabase = await createClient();

  // Fetch kits with their old singular template (backwards compat)
  const { data, error } = await supabase
    .from("project_kits")
    .select("*, workflow_library_template:workflow_library_templates!project_kits_workflow_library_template_id_fkey(steps)")
    .eq("is_active", true)
    .order("display_order", { ascending: true });

  if (error) throw new Error(error.message);

  const kits = ((data ?? []) as unknown[]).map((row) => {
    const kit = row as ProjectKit & {
      workflow_library_template: { steps: { title: string; requires_approval?: boolean }[] } | null;
    };
    return {
      ...kit,
      workflow_steps: kit.workflow_library_template?.steps ?? [],
      workflow_mappings: [] as WorkflowMapping[],
    };
  }) as KitWithSteps[];

  // Fetch all kit_workflow_mappings with template details
  const kitIds = kits.map((k) => k.id);
  if (kitIds.length > 0) {
    const { data: mappings } = await supabase
      .from("kit_workflow_mappings")
      .select("kit_id, label_name, is_primary, workflow_library_template_id, template:workflow_library_templates!kit_workflow_mappings_workflow_library_template_id_fkey(name, steps)")
      .in("kit_id", kitIds);

    if (mappings && mappings.length > 0) {
      const mappingsByKit = new Map<string, WorkflowMapping[]>();
      for (const m of mappings as unknown[]) {
        const mapping = m as {
          kit_id: string;
          label_name: string;
          is_primary: boolean;
          template: { name: string; steps: { title: string; requires_approval?: boolean }[] } | null;
        };
        if (!mapping.template) continue;

        const kitMappings = mappingsByKit.get(mapping.kit_id) ?? [];
        kitMappings.push({
          label_name: mapping.label_name,
          template_name: mapping.template.name,
          template_step_count: mapping.template.steps?.length ?? 0,
          template_steps: mapping.template.steps ?? [],
          is_primary: mapping.is_primary,
        });
        mappingsByKit.set(mapping.kit_id, kitMappings);
      }

      for (const kit of kits) {
        const kitMappings = mappingsByKit.get(kit.id);
        if (kitMappings && kitMappings.length > 0) {
          kit.workflow_mappings = kitMappings;
          // Use the primary template's steps as the main workflow_steps (backwards compat)
          const primary = kitMappings.find((m) => m.is_primary);
          if (primary) {
            kit.workflow_steps = primary.template_steps;
          }
        }
      }
    }
  }

  return kits;
}

export interface ApplyKitResult {
  agentsCreated: number;
  agentsSkipped: number;
  /** Roles whose agent couldn't be made (a failed skills copy discards the half-made copy). */
  agentsFailed: { role: string; reason: string }[];
  labelsCreated: number;
  templatesImported: number;
  triggersCreated: number;
  // Backwards compat
  templateImported: boolean;
  autoRuleCreated: boolean;
}

export async function applyKit(
  ideaId: string,
  kitId: string
): Promise<ApplyKitResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // Fetch the kit
  const { data: kit, error: kitError } = await supabase
    .from("project_kits")
    .select("*")
    .eq("id", kitId)
    .eq("is_active", true)
    .maybeSingle();

  if (kitError) throw new Error(kitError.message);
  if (!kit) throw new Error("Kit not found or inactive");

  const agentRoles = (kit.agent_roles ?? []) as AgentRole[];
  const labelPresets = (kit.label_presets ?? []) as LabelPreset[];
  const result: ApplyKitResult = {
    agentsCreated: 0,
    agentsSkipped: 0,
    agentsFailed: [],
    labelsCreated: 0,
    templatesImported: 0,
    triggersCreated: 0,
    templateImported: false,
    autoRuleCreated: false,
  };

  // 1. Clone agents from kit roles (skip existing roles, reuse matching agents)
  if (agentRoles.length > 0) {
    const { data: existingBots } = await supabase
      .from("bot_profiles")
      .select("id, role")
      .eq("owner_id", user.id);

    const existingBotsByRole = new Map(
      (existingBots ?? [])
        .filter((b) => b.role)
        .map((b) => [b.role!.toLowerCase(), b.id])
    );

    // Fetch library agents (admin-owned, published) to clone from
    const { data: libraryAgents } = await supabase
      .from("bot_profiles")
      .select("*")
      .eq("owner_id", VIBECODES_USER_ID)
      .eq("is_active", true)
      .eq("is_published", true);

    const libraryByRole = new Map(
      (libraryAgents ?? [])
        .filter((b) => b.role)
        .map((b) => [b.role!.toLowerCase(), b as unknown as BotProfile])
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
        const libraryAgent = roleLower ? libraryByRole.get(roleLower) : null;
        let newBotId: string | null = null;

        if (libraryAgent) {
          newBotId = await cloneBotProfile(supabase, libraryAgent, user.id);
        } else {
          const template = BOT_ROLE_TEMPLATES.find(
            (t) => t.role.toLowerCase() === roleLower
          );
          const systemPrompt = template ? generateInstructions(template.fields) : null;

          const { data: botUser } = await supabase.rpc("create_bot_user", {
            p_owner_id: user.id,
            p_name: agentRole.name_suggestion || agentRole.role,
            p_role: agentRole.role,
            p_system_prompt: systemPrompt,
          });

          if (botUser) {
            newBotId = botUser;
            const extras: { tool_access?: "read_only"; helper_agents?: "blocked" } = {};
            if (template?.toolAccess === "read_only") extras.tool_access = "read_only";
            if (template?.helperAgents === "blocked") extras.helper_agents = "blocked";
            if (Object.keys(extras).length > 0) {
              const { error: extrasError } = await supabase
                .from("bot_profiles")
                .update(extras)
                .eq("id", botUser)
                .eq("owner_id", user.id);
              if (extrasError) throw new Error(extrasError.message);
            }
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

    if (botIdsToAllocate.length > 0) {
      try {
        await allocateAllAgents(ideaId, botIdsToAllocate);
      } catch {
        // Non-fatal
      }
    }
  }

  // 2. Create board labels (skip existing)
  if (labelPresets.length > 0) {
    const { data: existingLabels } = await supabase
      .from("board_labels")
      .select("name")
      .eq("idea_id", ideaId);

    const existingLabelNames = new Set(
      (existingLabels ?? []).map((l) => l.name.toLowerCase())
    );

    for (const preset of labelPresets) {
      if (existingLabelNames.has(preset.name.toLowerCase())) continue;

      try {
        await supabase.from("board_labels").insert({
          idea_id: ideaId,
          name: preset.name,
          color: preset.color,
        });
        result.labelsCreated++;
      } catch {
        // Skip individual label creation failures
      }
    }
  }

  // 3. Import workflow templates from kit_workflow_mappings
  const createdRuleIds: string[] = [];
  const { data: mappings } = await supabase
    .from("kit_workflow_mappings")
    .select("label_name, is_primary, workflow_library_template_id")
    .eq("kit_id", kitId);

  // What this board already has, so applying the same kit twice does not copy
  // its workflows again: copies are matched by name, and a label that already
  // has a trigger (one per label, UNIQUE(idea_id, label_id)) is left alone.
  const { data: existingTemplates } = await supabase
    .from("workflow_templates")
    .select("id, name")
    .eq("idea_id", ideaId);
  const templateIdByName = new Map(
    (existingTemplates ?? []).map((t) => [t.name.toLowerCase(), t.id])
  );
  const { data: existingRules } = await supabase
    .from("workflow_auto_rules")
    .select("label_id")
    .eq("idea_id", ideaId);
  const labelsWithRule = new Set((existingRules ?? []).map((r) => r.label_id));

  if (mappings && mappings.length > 0) {
    // Fetch all board labels for this idea (needed for auto-rule creation)
    const { data: boardLabels } = await supabase
      .from("board_labels")
      .select("id, name")
      .eq("idea_id", ideaId);

    const labelsByName = new Map(
      (boardLabels ?? []).map((l) => [l.name.toLowerCase(), l.id])
    );

    // Deduplicate: group mappings by library template ID
    const templateToLabels = new Map<string, { labelName: string; isPrimary: boolean }[]>();
    for (const m of mappings) {
      const existing = templateToLabels.get(m.workflow_library_template_id) ?? [];
      existing.push({ labelName: m.label_name, isPrimary: m.is_primary });
      templateToLabels.set(m.workflow_library_template_id, existing);
    }

    // Import each unique library template once, create auto-rules for all its labels
    for (const [libTemplateId, labels] of templateToLabels) {
      try {
        const { data: libTemplate } = await supabase
          .from("workflow_library_templates")
          .select("*")
          .eq("id", libTemplateId)
          .eq("is_active", true)
          .maybeSingle();

        if (!libTemplate) continue;

        let templateId = templateIdByName.get(libTemplate.name.toLowerCase());
        if (!templateId) {
          const { data: newTemplate } = await supabase
            .from("workflow_templates")
            .insert({
              idea_id: ideaId,
              name: libTemplate.name,
              description: libTemplate.description,
              steps: libTemplate.steps,
              created_by: user.id,
            })
            .select("id")
            .single();

          if (!newTemplate) continue;
          templateId = newTemplate.id;
          templateIdByName.set(libTemplate.name.toLowerCase(), newTemplate.id);
          result.templatesImported++;
        }

        // Create auto-rules for each label that maps to this template
        for (const { labelName, isPrimary } of labels) {
          const labelId = labelsByName.get(labelName.toLowerCase());
          if (!labelId || labelsWithRule.has(labelId)) continue;

          const { data: newRule, error: ruleError } = await supabase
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
          // Backwards compat: mark first trigger
          if (isPrimary) {
            result.templateImported = true;
            result.autoRuleCreated = true;
          }
        }
      } catch {
        // Non-fatal
      }
    }
  } else if (kit.workflow_library_template_id) {
    // Fallback: old singular template flow for kits without mappings
    try {
      const { data: libTemplate } = await supabase
        .from("workflow_library_templates")
        .select("*")
        .eq("id", kit.workflow_library_template_id)
        .eq("is_active", true)
        .maybeSingle();

      if (libTemplate) {
        let templateId = templateIdByName.get(libTemplate.name.toLowerCase());
        if (!templateId) {
          const { data: newTemplate } = await supabase
            .from("workflow_templates")
            .insert({
              idea_id: ideaId,
              name: libTemplate.name,
              description: libTemplate.description,
              steps: libTemplate.steps,
              created_by: user.id,
            })
            .select("id")
            .single();
          if (newTemplate) {
            templateId = newTemplate.id;
            result.templateImported = true;
            result.templatesImported = 1;
          }
        }

        if (templateId && kit.auto_rule_label) {
          const { data: matchingLabel } = await supabase
            .from("board_labels")
            .select("id")
            .eq("idea_id", ideaId)
            .ilike("name", kit.auto_rule_label)
            .maybeSingle();

          if (matchingLabel && !labelsWithRule.has(matchingLabel.id)) {
            const { data: newRule, error: ruleError } = await supabase
              .from("workflow_auto_rules")
              .insert({
                idea_id: ideaId,
                label_id: matchingLabel.id,
                template_id: templateId,
              })
              .select("id")
              .single();
            if (!ruleError && newRule) {
              result.autoRuleCreated = true;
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
  await supabase
    .from("ideas")
    .update({ project_kit_id: kitId })
    .eq("id", ideaId);

  // 5. Retroactively apply auto-rules to existing labeled tasks (uses batched, cached path)
  if (createdRuleIds.length > 0) {
    // Filter by label_id (this idea's label ids, fetched fresh here since the
    // "2." block's board labels are out of scope and the "3." block's are
    // conditional on `mappings`) rather than joining through board_tasks by
    // idea_id. The old board_tasks!inner(idea_id) + .eq("board_tasks.idea_id",
    // …) join forced Postgres RLS to run its per-row EXISTS check against the
    // ENTIRE platform-wide board_task_labels table before narrowing — this was
    // the undocumented 4th query variant found eating prod DB time alongside
    // the board page's. label_id is a safe filter because every board_labels
    // row belongs to exactly one idea.
    const { data: ideaLabels } = await supabase
      .from("board_labels")
      .select("id")
      .eq("idea_id", ideaId);
    const ideaLabelIds = (ideaLabels ?? []).map((l) => l.id);

    // Chunked the same way fetchTaskLabelsByLabelIds (src/lib/board-refetch.ts)
    // chunks its label_id filter — this call site needs a different column
    // set (task_id, label_id, no label embed) and the archived filter that
    // helper doesn't have, so it isn't reused directly, but filtering
    // board_task_labels by every one of this idea's label ids in one
    // unchunked call would carry the exact same silently-drops-rows-at-scale
    // risk chunkIds exists to close off (src/lib/db-helpers.ts). Prod's
    // largest idea has 67 labels today — under IN_FILTER_CHUNK_SIZE, but not
    // a bound we should rely on staying true.
    const taskLabelsResults = await Promise.all(
      chunkIds(ideaLabelIds).map((chunk) =>
        supabase
          .from("board_task_labels")
          .select("task_id, label_id, board_tasks!inner(archived)")
          .in("label_id", chunk)
          .eq("board_tasks.archived", false)
      )
    );

    // A failed chunk must not silently become "no rows" — that would apply
    // auto-rules to only the labels whose chunk happened to succeed, with no
    // signal the coverage was partial. Same non-fatal-to-the-whole-kit-apply
    // convention every other step in this function follows (see the try/catch
    // blocks above): log and skip only this step — NOT `return result` here,
    // which would also skip the revalidatePath calls below for the
    // agents/labels/templates/rules that steps 1-4 already created
    // successfully.
    const firstTaskLabelsError = taskLabelsResults.find((r) => r.error)?.error;
    if (firstTaskLabelsError) {
      logger.error("applyKit: retroactive auto-rule label lookup failed", {
        ideaId,
        kitId,
        error: firstTaskLabelsError.message,
      });
    } else {
      const taskLabels = taskLabelsResults.flatMap((r) => r.data ?? []);

      if (taskLabels.length > 0) {
        const pairMap = new Map<string, string[]>();
        for (const tl of taskLabels) {
          const arr = pairMap.get(tl.task_id) ?? [];
          arr.push(tl.label_id);
          pairMap.set(tl.task_id, arr);
        }
        const pairs = [...pairMap.entries()].map(([taskId, labelIds]) => ({ taskId, labelIds }));
        await triggerAutoRulesForTasks(pairs, ideaId);
      }
    }
  }

  revalidatePath(`/ideas/${ideaId}`);
  revalidatePath(`/ideas/${ideaId}/board`);

  return result;
}
