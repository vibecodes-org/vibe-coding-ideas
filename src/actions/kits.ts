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
import {
  planKitApply,
  type BoardAgent,
  type BoardSnapshot,
  type KitPlan,
  type KitSource,
} from "@/lib/kit-plan";
import type { KitSummary } from "@/lib/kit-summary";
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
  /** Agents you already had that are on this board's team now (joined, or already there). */
  agentsSkipped: number;
  /** Roles whose agent couldn't be made (a failed skills copy discards the half-made copy). */
  agentsFailed: { role: string; reason: string }[];
  labelsCreated: number;
  templatesImported: number;
  triggersCreated: number;
  // Backwards compat
  templateImported: boolean;
  autoRuleCreated: boolean;
  /** Card #443: what happened, for the summary strip under the board tabs. */
  summary: KitSummary;
}

type Client = Awaited<ReturnType<typeof createClient>>;
type LibraryTemplate = { id: string; name: string; description: string | null; steps: unknown };

/** The kit's workflows and triggers, from its mappings (or the old single-template fields). */
async function loadKitSource(
  supabase: Client,
  kit: ProjectKit
): Promise<{ source: KitSource; libraryTemplates: Map<string, LibraryTemplate> }> {
  const agentRoles = ((kit.agent_roles ?? []) as AgentRole[]).filter((r) => r && r.role);
  const labelPresets = ((kit.label_presets ?? []) as LabelPreset[]).filter((l) => l && l.name);
  const libraryTemplates = new Map<string, LibraryTemplate>();
  const workflows: KitSource["workflows"] = [];
  const triggers: KitSource["triggers"] = [];

  const { data: mappings, error: mappingsError } = await supabase
    .from("kit_workflow_mappings")
    .select(
      "label_name, is_primary, workflow_library_template_id, template:workflow_library_templates!kit_workflow_mappings_workflow_library_template_id_fkey(id, name, description, steps, is_active)"
    )
    .eq("kit_id", kit.id);
  if (mappingsError) throw new Error(mappingsError.message);

  if (mappings && mappings.length > 0) {
    for (const row of mappings as unknown[]) {
      const m = row as {
        label_name: string;
        is_primary: boolean;
        template: (LibraryTemplate & { is_active: boolean }) | null;
      };
      if (!m.template || !m.template.is_active) continue;
      if (!libraryTemplates.has(m.template.id)) {
        libraryTemplates.set(m.template.id, m.template);
        workflows.push({ libraryTemplateId: m.template.id, name: m.template.name });
      }
      triggers.push({ labelName: m.label_name, libraryTemplateId: m.template.id, isPrimary: m.is_primary });
    }
  } else if (kit.workflow_library_template_id) {
    // Old kits without mappings: one workflow, maybe one trigger.
    const { data: libTemplate, error } = await supabase
      .from("workflow_library_templates")
      .select("id, name, description, steps")
      .eq("id", kit.workflow_library_template_id)
      .eq("is_active", true)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (libTemplate) {
      libraryTemplates.set(libTemplate.id, libTemplate as LibraryTemplate);
      workflows.push({ libraryTemplateId: libTemplate.id, name: libTemplate.name });
      if (kit.auto_rule_label) {
        triggers.push({ labelName: kit.auto_rule_label, libraryTemplateId: libTemplate.id, isPrimary: true });
      }
    }
  }

  return { source: { agentRoles, labelPresets, workflows, triggers }, libraryTemplates };
}

/** What the board has today. Any failed read throws, so nothing is added twice. */
async function loadBoardSnapshot(
  supabase: Client,
  ideaId: string,
  userId: string
): Promise<Omit<BoardSnapshot, "openLabelledCards">> {
  const [team, owned, workflows, labels, rules] = await Promise.all([
    supabase.from("idea_agents").select("bot_id, bot_profiles!inner(id, name, role)").eq("idea_id", ideaId),
    supabase.from("bot_profiles").select("id, name, role").eq("owner_id", userId),
    supabase.from("workflow_templates").select("id, name").eq("idea_id", ideaId),
    supabase.from("board_labels").select("id, name, color").eq("idea_id", ideaId),
    supabase.from("workflow_auto_rules").select("label_id, template_id").eq("idea_id", ideaId),
  ]);
  const firstError = [team, owned, workflows, labels, rules].find((r) => r.error)?.error;
  if (firstError) throw new Error(firstError.message);

  return {
    teamAgents: ((team.data ?? []) as unknown[]).flatMap((row) => {
      const bot = (row as { bot_profiles: BoardAgent | BoardAgent[] | null }).bot_profiles;
      const b = Array.isArray(bot) ? bot[0] : bot;
      return b ? [{ id: b.id, name: b.name, role: b.role }] : [];
    }),
    ownedAgents: (owned.data ?? []).map((b) => ({ id: b.id, name: b.name, role: b.role })),
    workflows: (workflows.data ?? []).map((w) => ({ id: w.id, name: w.name })),
    labels: (labels.data ?? []).map((l) => ({ id: l.id, name: l.name, color: l.color })),
    triggers: (rules.data ?? []).map((r) => ({ labelId: r.label_id, templateId: r.template_id })),
  };
}

/** Open cards carrying any of these labels, and whether each already has a workflow. */
async function loadOpenLabelledCards(
  supabase: Client,
  labelIds: string[]
): Promise<BoardSnapshot["openLabelledCards"]> {
  if (labelIds.length === 0) return [];
  // Filtered by label id (not a board_tasks join on idea_id) and chunked: see
  // the note on fetchTaskLabelsByLabelIds in src/lib/board-refetch.ts.
  const results = await Promise.all(
    chunkIds(labelIds).map((chunk) =>
      supabase
        .from("board_task_labels")
        .select("task_id, label_id, board_tasks!inner(archived, workflow_step_total)")
        .in("label_id", chunk)
        .eq("board_tasks.archived", false)
    )
  );
  const firstError = results.find((r) => r.error)?.error;
  if (firstError) throw new Error(firstError.message);
  return results.flatMap((r) =>
    ((r.data ?? []) as unknown[]).map((row) => {
      const tl = row as {
        task_id: string;
        label_id: string;
        board_tasks: { workflow_step_total: number | null } | { workflow_step_total: number | null }[] | null;
      };
      const task = Array.isArray(tl.board_tasks) ? tl.board_tasks[0] : tl.board_tasks;
      return { taskId: tl.task_id, labelId: tl.label_id, hasWorkflow: (task?.workflow_step_total ?? 0) > 0 };
    })
  );
}

async function buildPlan(supabase: Client, ideaId: string, userId: string, source: KitSource): Promise<KitPlan> {
  const board = await loadBoardSnapshot(supabase, ideaId, userId);
  const first = planKitApply(source, { ...board, openLabelledCards: [] });
  // Only labels already on the board that get a new trigger can affect cards.
  const labelIds = first.triggers.add.flatMap((t) => (t.labelId ? [t.labelId] : []));
  if (labelIds.length === 0) return first;
  const openLabelledCards = await loadOpenLabelledCards(supabase, labelIds);
  return planKitApply(source, { ...board, openLabelledCards });
}

async function loadKit(supabase: Client, kitId: string): Promise<ProjectKit> {
  const { data: kit, error } = await supabase
    .from("project_kits")
    .select("*")
    .eq("id", kitId)
    .eq("is_active", true)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!kit) throw new Error("Kit not found or inactive");
  return kit as ProjectKit;
}

/** What a kit preview sends to the kit window. */
export interface KitPreviewResult {
  agents: { add: { role: string; joins: boolean }[]; onBoard: string[] };
  workflows: { add: string[]; onBoard: string[] };
  labels: { add: LabelPreset[]; onBoard: LabelPreset[] };
  triggers: {
    add: { labelName: string; workflowName: string }[];
    kept: { labelName: string; workflowName: string }[];
  };
  cards: { count: number; labelNames: string[]; workflowNames: string[] };
  hasExisting: boolean;
  nothingToAdd: boolean;
}

/**
 * Card #443: a dry run. Works out what applying `kitId` would add to this
 * board, what is already there and which open cards would get a workflow.
 * Changes nothing. applyKit follows the same plan.
 */
export async function previewKit(ideaId: string, kitId: string): Promise<KitPreviewResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const kit = await loadKit(supabase, kitId);
  const { source } = await loadKitSource(supabase, kit);
  const plan = await buildPlan(supabase, ideaId, user.id, source);

  return {
    agents: {
      add: [
        ...plan.agents.create.map((a) => ({ role: a.role, joins: false })),
        ...plan.agents.join.map((a) => ({ role: a.role, joins: true })),
      ],
      onBoard: plan.agents.onBoard.map((a) => a.role),
    },
    workflows: { add: plan.workflows.add.map((w) => w.name), onBoard: plan.workflows.onBoard.map((w) => w.name) },
    labels: plan.labels,
    triggers: {
      add: plan.triggers.add.map((t) => ({ labelName: t.labelName, workflowName: t.workflowName })),
      kept: plan.triggers.kept.map((t) => ({ labelName: t.labelName, workflowName: t.workflowName })),
    },
    cards: {
      count: plan.cards.taskIds.length,
      labelNames: plan.cards.labels.map((l) => l.name),
      workflowNames: plan.cards.workflowNames,
    },
    hasExisting: plan.hasExisting,
    nothingToAdd: plan.nothingToAdd,
  };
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

  const kit = await loadKit(supabase, kitId);
  const { source, libraryTemplates } = await loadKitSource(supabase, kit);
  // Same plan the preview showed: nothing already on the board is added twice.
  const plan = await buildPlan(supabase, ideaId, user.id, source);

  const summary: KitSummary = {
    ideaId,
    kitId,
    kitName: kit.name,
    kitIcon: kit.icon ?? "",
    mode: plan.hasExisting ? "topup" : "fresh",
    agents: { created: [], joined: [], onBoard: plan.agents.onBoard.map((a) => a.role) },
    workflows: { added: [], onBoard: plan.workflows.onBoard.map((w) => w.name) },
    labels: { added: [], onBoard: plan.labels.onBoard },
    triggers: { added: [], kept: plan.triggers.kept.length },
    cards: { count: 0, labels: [] },
    problems: [],
  };
  const result: ApplyKitResult = {
    agentsCreated: 0,
    agentsSkipped: plan.agents.onBoard.length,
    agentsFailed: [],
    labelsCreated: 0,
    templatesImported: 0,
    triggersCreated: 0,
    templateImported: false,
    autoRuleCreated: false,
    summary,
  };

  // 1. Agents: yours join the team; missing roles are made from the library
  //    agent (or the role's starting template).
  const botIdsToAllocate: string[] = plan.agents.join.map((a) => a.botId);
  const joinedRoles = plan.agents.join.map((a) => a.role);
  const createdRoles: string[] = [];

  if (plan.agents.create.length > 0) {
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

    for (const agentRole of plan.agents.create) {
      const roleLower = agentRole.role.toLowerCase();
      try {
        const libraryAgent = libraryByRole.get(roleLower);
        let newBotId: string | null = null;

        if (libraryAgent) {
          newBotId = await cloneBotProfile(supabase, libraryAgent, user.id);
        } else {
          const template = BOT_ROLE_TEMPLATES.find((t) => t.role.toLowerCase() === roleLower);
          const systemPrompt = template ? generateInstructions(template.fields) : null;

          const { data: botUser, error: botError } = await supabase.rpc("create_bot_user", {
            p_owner_id: user.id,
            p_name: agentRole.nameSuggestion,
            p_role: agentRole.role,
            p_system_prompt: systemPrompt,
          });
          if (botError) throw new Error(botError.message);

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

        if (!newBotId) throw new Error("The agent wasn't created");
        botIdsToAllocate.push(newBotId);
        createdRoles.push(agentRole.role);
        result.agentsCreated++;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        result.agentsFailed.push({ role: agentRole.role, reason });
        summary.problems.push({ what: `the ${agentRole.role} agent`, reason });
      }
    }
  }

  if (botIdsToAllocate.length > 0) {
    try {
      await allocateAllAgents(ideaId, botIdsToAllocate);
      result.agentsSkipped += joinedRoles.length;
      summary.agents.created = createdRoles;
      summary.agents.joined = joinedRoles;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.error("applyKit: adding agents to the board's team failed", { ideaId, kitId, error: reason });
      summary.problems.push({ what: "the agents to this board's team", reason });
    }
  }

  // 2. Labels (only the ones the board doesn't have, ignoring capitals).
  const labelIdByName = new Map<string, string>();
  for (const preset of plan.labels.add) {
    const { data: label, error } = await supabase
      .from("board_labels")
      .insert({ idea_id: ideaId, name: preset.name, color: preset.color })
      .select("id")
      .single();
    if (error || !label) {
      logger.warn("applyKit: label not added", { ideaId, kitId, label: preset.name, error: error?.message });
      summary.problems.push({ what: `the ${preset.name} label`, reason: error?.message ?? "not saved" });
      continue;
    }
    labelIdByName.set(preset.name.trim().toLowerCase(), label.id);
    result.labelsCreated++;
    summary.labels.added.push(preset);
  }

  // 3. Workflows (never one the board already has by name).
  const templateIdByLibId = new Map<string, string>(
    plan.workflows.onBoard.map((w) => [w.libraryTemplateId, w.id])
  );
  for (const wf of plan.workflows.add) {
    const lib = libraryTemplates.get(wf.libraryTemplateId);
    if (!lib) continue;
    const { data: newTemplate, error } = await supabase
      .from("workflow_templates")
      .insert({
        idea_id: ideaId,
        name: lib.name,
        description: lib.description,
        steps: lib.steps as Database["public"]["Tables"]["workflow_templates"]["Insert"]["steps"],
        created_by: user.id,
      })
      .select("id")
      .single();
    if (error || !newTemplate) {
      logger.warn("applyKit: workflow not added", { ideaId, kitId, workflow: lib.name, error: error?.message });
      summary.problems.push({ what: `the ${lib.name} workflow`, reason: error?.message ?? "not saved" });
      continue;
    }
    templateIdByLibId.set(wf.libraryTemplateId, newTemplate.id);
    result.templatesImported++;
    summary.workflows.added.push(lib.name);
  }
  if (result.templatesImported > 0) result.templateImported = true;

  // 4. Triggers. One per label; only ones really saved are counted.
  const createdTriggerLabelIds = new Set<string>();
  for (const t of plan.triggers.add) {
    const labelId = t.labelId ?? labelIdByName.get(t.labelName.trim().toLowerCase());
    const templateId = t.boardTemplateId ?? templateIdByLibId.get(t.libraryTemplateId);
    // Its label or workflow failed above, and that is already reported.
    if (!labelId || !templateId) continue;
    const { error } = await supabase
      .from("workflow_auto_rules")
      .insert({ idea_id: ideaId, label_id: labelId, template_id: templateId })
      .select("id")
      .single();
    if (error) {
      logger.warn("applyKit: trigger not added", { ideaId, kitId, label: t.labelName, error: error.message });
      // 23505: the label got a trigger meanwhile, and it keeps that one.
      if (error.code !== "23505") {
        summary.problems.push({ what: `the trigger for the ${t.labelName} label`, reason: error.message });
      }
      continue;
    }
    createdTriggerLabelIds.add(labelId);
    result.triggersCreated++;
    result.autoRuleCreated = true;
    summary.triggers.added.push({ labelName: t.labelName, labelColor: t.labelColor, workflowName: t.workflowName });
  }

  // 5. Remember the kit on the board (the purple tag shows the newest one).
  const { error: kitIdError } = await supabase
    .from("ideas")
    .update({ project_kit_id: kitId })
    .eq("id", ideaId);
  if (kitIdError) {
    logger.warn("applyKit: couldn't record the kit on the idea", { ideaId, kitId, error: kitIdError.message });
  }

  // 6. Open cards with no workflow, labelled with a label that just got a
  //    trigger, get that workflow now. Cards that have one keep it.
  const pairs = plan.cards.pairs
    .map((p) => ({ taskId: p.taskId, labelIds: p.labelIds.filter((id) => createdTriggerLabelIds.has(id)) }))
    .filter((p) => p.labelIds.length > 0);
  if (pairs.length > 0) {
    try {
      await triggerAutoRulesForTasks(pairs, ideaId);
      const usedLabelIds = new Set(pairs.flatMap((p) => p.labelIds));
      summary.cards = {
        count: pairs.length,
        labels: plan.triggers.add
          .filter((t) => t.labelId && usedLabelIds.has(t.labelId))
          .map((t) => ({ name: t.labelName, color: t.labelColor })),
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.error("applyKit: starting workflows on existing cards failed", { ideaId, kitId, error: reason });
      summary.problems.push({ what: "workflows to the existing cards", reason });
    }
  }

  revalidatePath(`/ideas/${ideaId}`);
  revalidatePath(`/ideas/${ideaId}/board`);

  return result;
}
