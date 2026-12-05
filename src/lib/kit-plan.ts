// Card #443: works out what a Project Kit would add to a board and what is
// already there, without changing anything. The kit window's "What this
// changes on this board" preview and both apply routines (the website's and
// the coding tools') use the same plan, so the preview, what gets saved and
// the summary afterwards always agree.
//
// Rules (from the approved design):
// - Agents: a kit role is "already on board" when an agent with that role is
//   on this board's team. An agent you own with that role that isn't on the
//   team joins it. Otherwise a new agent is made.
// - Workflows: matched by name (ignoring capitals and outer spaces) and never
//   added twice.
// - Labels: matched by name, ignoring capitals.
// - Triggers: one per label. A trigger the board already has wins; the kit's
//   is skipped. New triggers for a workflow already on the board point at the
//   board's copy.
// - Cards: only open cards with a label that gets a NEW trigger and no
//   workflow yet are counted.

export type KitAgentRole = { role: string; name_suggestion?: string | null };
export type KitLabelPreset = { name: string; color: string };

export interface KitWorkflowSource {
  /** Library template id. */
  libraryTemplateId: string;
  name: string;
}

export interface KitTriggerSource {
  labelName: string;
  libraryTemplateId: string;
  isPrimary: boolean;
}

export interface KitSource {
  agentRoles: KitAgentRole[];
  labelPresets: KitLabelPreset[];
  /** Unique workflows the kit brings, in kit order. */
  workflows: KitWorkflowSource[];
  /** One entry per label → workflow mapping, in kit order. */
  triggers: KitTriggerSource[];
}

export interface BoardAgent {
  id: string;
  name: string;
  role: string | null;
}

export interface BoardSnapshot {
  /** Agents on this board's team (idea_agents). */
  teamAgents: BoardAgent[];
  /** Agents the person applying the kit owns (any board). */
  ownedAgents: BoardAgent[];
  workflows: { id: string; name: string }[];
  labels: { id: string; name: string; color: string }[];
  triggers: { labelId: string; templateId: string }[];
  /** Open (not archived) cards and the labels they carry. */
  openLabelledCards: { taskId: string; labelId: string; hasWorkflow: boolean }[];
}

export interface PlanTrigger {
  labelName: string;
  labelColor: string;
  /** Set when the label is already on the board. */
  labelId: string | null;
  workflowName: string;
  libraryTemplateId: string;
  /** Set when the workflow is already on the board (the trigger points at it). */
  boardTemplateId: string | null;
  isPrimary: boolean;
}

export interface KeptTrigger {
  labelName: string;
  labelColor: string;
  /** The board workflow this label starts today. */
  workflowName: string;
}

export interface KitPlan {
  agents: {
    onBoard: { role: string; botId: string; name: string }[];
    join: { role: string; botId: string; name: string }[];
    create: { role: string; nameSuggestion: string }[];
  };
  workflows: {
    add: KitWorkflowSource[];
    onBoard: { id: string; name: string; libraryTemplateId: string }[];
  };
  labels: { add: KitLabelPreset[]; onBoard: KitLabelPreset[] };
  triggers: { add: PlanTrigger[]; kept: KeptTrigger[] };
  cards: {
    taskIds: string[];
    /** Card + the new-trigger labels it carries, for re-running triggers. */
    pairs: { taskId: string; labelIds: string[] }[];
    labels: KitLabelPreset[];
    workflowNames: string[];
  };
  /** Something in the kit is already on the board (show the preview section). */
  hasExisting: boolean;
  /** Everything in the kit is already on the board. */
  nothingToAdd: boolean;
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

export function planKitApply(kit: KitSource, board: BoardSnapshot): KitPlan {
  // ── Agents ──
  const teamByRole = new Map<string, BoardAgent>();
  for (const a of board.teamAgents) {
    const r = norm(a.role);
    if (r && !teamByRole.has(r)) teamByRole.set(r, a);
  }
  const ownedByRole = new Map<string, BoardAgent>();
  for (const a of board.ownedAgents) {
    const r = norm(a.role);
    if (r && !ownedByRole.has(r)) ownedByRole.set(r, a);
  }
  const agents: KitPlan["agents"] = { onBoard: [], join: [], create: [] };
  const seenRoles = new Set<string>();
  for (const ar of kit.agentRoles) {
    const r = norm(ar.role);
    if (!r || seenRoles.has(r)) continue;
    seenRoles.add(r);
    const onTeam = teamByRole.get(r);
    if (onTeam) {
      agents.onBoard.push({ role: ar.role, botId: onTeam.id, name: onTeam.name });
      continue;
    }
    const owned = ownedByRole.get(r);
    if (owned) {
      agents.join.push({ role: ar.role, botId: owned.id, name: owned.name });
      continue;
    }
    agents.create.push({ role: ar.role, nameSuggestion: ar.name_suggestion || ar.role });
  }

  // ── Workflows ──
  const boardWorkflowByName = new Map<string, { id: string; name: string }>();
  for (const w of board.workflows) {
    const n = norm(w.name);
    if (n && !boardWorkflowByName.has(n)) boardWorkflowByName.set(n, w);
  }
  const workflows: KitPlan["workflows"] = { add: [], onBoard: [] };
  const workflowByLibId = new Map<string, KitWorkflowSource>();
  const seenWorkflowNames = new Set<string>();
  for (const w of kit.workflows) {
    if (workflowByLibId.has(w.libraryTemplateId)) continue;
    workflowByLibId.set(w.libraryTemplateId, w);
    const n = norm(w.name);
    if (seenWorkflowNames.has(n)) continue;
    seenWorkflowNames.add(n);
    const existing = boardWorkflowByName.get(n);
    if (existing) workflows.onBoard.push({ id: existing.id, name: existing.name, libraryTemplateId: w.libraryTemplateId });
    else workflows.add.push(w);
  }

  // ── Labels ──
  const boardLabelByName = new Map<string, { id: string; name: string; color: string }>();
  for (const l of board.labels) {
    const n = norm(l.name);
    if (n && !boardLabelByName.has(n)) boardLabelByName.set(n, l);
  }
  const labels: KitPlan["labels"] = { add: [], onBoard: [] };
  const presetByName = new Map<string, KitLabelPreset>();
  for (const p of kit.labelPresets) {
    const n = norm(p.name);
    if (!n || presetByName.has(n)) continue;
    presetByName.set(n, p);
    const existing = boardLabelByName.get(n);
    if (existing) labels.onBoard.push({ name: existing.name, color: existing.color });
    else labels.add.push(p);
  }

  // ── Triggers ──
  const triggerByLabelId = new Map(board.triggers.map((t) => [t.labelId, t.templateId]));
  const boardWorkflowById = new Map(board.workflows.map((w) => [w.id, w]));
  const triggers: KitPlan["triggers"] = { add: [], kept: [] };
  const seenTriggerLabels = new Set<string>();
  for (const t of kit.triggers) {
    const n = norm(t.labelName);
    if (!n || seenTriggerLabels.has(n)) continue;
    const workflow = workflowByLibId.get(t.libraryTemplateId);
    if (!workflow) continue;
    const boardLabel = boardLabelByName.get(n);
    const preset = presetByName.get(n);
    // A label that is neither on the board nor made by the kit can't carry a trigger.
    if (!boardLabel && !preset) continue;
    seenTriggerLabels.add(n);

    if (boardLabel && triggerByLabelId.has(boardLabel.id)) {
      const current = boardWorkflowById.get(triggerByLabelId.get(boardLabel.id)!);
      triggers.kept.push({
        labelName: boardLabel.name,
        labelColor: boardLabel.color,
        workflowName: current?.name ?? workflow.name,
      });
      continue;
    }
    const boardTemplate = boardWorkflowByName.get(norm(workflow.name));
    triggers.add.push({
      labelName: boardLabel?.name ?? preset!.name,
      labelColor: boardLabel?.color ?? preset!.color,
      labelId: boardLabel?.id ?? null,
      workflowName: boardTemplate?.name ?? workflow.name,
      libraryTemplateId: workflow.libraryTemplateId,
      boardTemplateId: boardTemplate?.id ?? null,
      isPrimary: t.isPrimary,
    });
  }

  // ── Cards that will pick up a workflow ──
  const newTriggerByLabelId = new Map(
    triggers.add.filter((t) => t.labelId).map((t) => [t.labelId!, t])
  );
  const pairMap = new Map<string, string[]>();
  const affectedLabelIds = new Set<string>();
  const cardsWithWorkflow = new Set(
    board.openLabelledCards.filter((c) => c.hasWorkflow).map((c) => c.taskId)
  );
  for (const c of board.openLabelledCards) {
    if (cardsWithWorkflow.has(c.taskId)) continue;
    if (!newTriggerByLabelId.has(c.labelId)) continue;
    const arr = pairMap.get(c.taskId) ?? [];
    if (!arr.includes(c.labelId)) arr.push(c.labelId);
    pairMap.set(c.taskId, arr);
    affectedLabelIds.add(c.labelId);
  }
  const affectedTriggers = triggers.add.filter((t) => t.labelId && affectedLabelIds.has(t.labelId));
  const cards: KitPlan["cards"] = {
    taskIds: [...pairMap.keys()],
    pairs: [...pairMap.entries()].map(([taskId, labelIds]) => ({ taskId, labelIds })),
    labels: affectedTriggers.map((t) => ({ name: t.labelName, color: t.labelColor })),
    workflowNames: uniq(affectedTriggers.map((t) => t.workflowName)),
  };

  const hasExisting =
    agents.onBoard.length > 0 ||
    workflows.onBoard.length > 0 ||
    labels.onBoard.length > 0 ||
    triggers.kept.length > 0;
  const nothingToAdd =
    agents.join.length === 0 &&
    agents.create.length === 0 &&
    workflows.add.length === 0 &&
    labels.add.length === 0 &&
    triggers.add.length === 0;

  return { agents, workflows, labels, triggers, cards, hasExisting, nothingToAdd };
}

function uniq<T>(arr: T[]): T[] {
  return [...new Set(arr)];
}

// ────────────────────────────────────────────
// Wording helpers shared by the summary strip and the preview
// ────────────────────────────────────────────

/** "1 workflow" / "4 workflows". */
export function countOf(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** "A", "A and B", "A, B and C". */
export function joinAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Comma list kept short: more than 6 names shows the first 5 and
 * "and N more".
 */
export function shortList(items: string[], max = 6): string {
  if (items.length <= max) return items.join(", ");
  return `${items.slice(0, 5).join(", ")} and ${items.length - 5} more`;
}

/** Splits a list the same way shortList does: the names to show and how many are left. */
export function shortListParts<T>(items: T[], max = 6): { shown: T[]; more: number } {
  if (items.length <= max) return { shown: items, more: 0 };
  return { shown: items.slice(0, 5), more: items.length - 5 };
}

/**
 * "Integration and Prompt start AI / ML Feature; Dataset and Eval start
 * Technical Spike" — new triggers grouped by the workflow they start.
 */
export function triggerSentence(triggers: { labelName: string; workflowName: string }[]): string {
  const byWorkflow = new Map<string, string[]>();
  for (const t of triggers) {
    const arr = byWorkflow.get(t.workflowName) ?? [];
    arr.push(t.labelName);
    byWorkflow.set(t.workflowName, arr);
  }
  return [...byWorkflow.entries()]
    .map(([wf, labels]) => `${joinAnd(labels)} ${labels.length === 1 ? "starts" : "start"} ${wf}`)
    .join("; ");
}

/** "Bug and Feature keep the workflows they start today". */
export function keptTriggerSentence(kept: { labelName: string }[]): string {
  const names = joinAnd(kept.map((k) => k.labelName));
  return kept.length === 1
    ? `${names} keeps the workflow it starts today`
    : `${names} keep the workflows they start today`;
}

/** "4 agents, 2 workflows, 3 labels, 2 triggers" (zeros left out). */
export function countsLine(c: { agents?: number; workflows?: number; labels?: number; triggers?: number }): string {
  const parts: string[] = [];
  if (c.agents) parts.push(countOf(c.agents, "agent"));
  if (c.workflows) parts.push(countOf(c.workflows, "workflow"));
  if (c.labels) parts.push(countOf(c.labels, "label"));
  if (c.triggers) parts.push(countOf(c.triggers, "trigger"));
  return parts.join(", ");
}

/**
 * The kit note's sentence about existing cards, or null when none are
 * affected. Desktop: "2 existing cards labelled Integration will get the
 * AI / ML Feature workflow, because of the new trigger." Phone: "2 cards
 * labelled Integration will get a workflow."
 */
export function cardsNoteSentence(
  cards: { count: number; labelNames: string[]; workflowNames: string[] },
  compact = false
): string | null {
  if (cards.count === 0) return null;
  const labelled = `labelled ${joinOr(cards.labelNames)}`;
  if (compact) {
    return `${countOf(cards.count, "card")} ${labelled} will get a workflow.`;
  }
  const what =
    cards.workflowNames.length === 1
      ? `the ${cards.workflowNames[0]} workflow`
      : `the ${joinAnd(cards.workflowNames)} workflows`;
  const because = cards.labelNames.length === 1 ? "because of the new trigger" : "because of the new triggers";
  return `${countOf(cards.count, "existing card")} ${labelled} will get ${what}, ${because}.`;
}

/** "A", "A or B", "A, B or C". */
export function joinOr(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/** Plain-English reason for a part of the kit that couldn't be added. */
export function friendlyProblemReason(reason: string): string {
  if (/skill/i.test(reason)) return "The agent's skills couldn't be copied.";
  return "Something went wrong while adding it.";
}
