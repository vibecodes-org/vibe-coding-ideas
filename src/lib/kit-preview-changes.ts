// Card #443: the kit window's "What this changes on this board" lists, worked
// out from the dry run (previewKit). Pure wording, so it's tested on its own.

import { countOf, countsLine, keptTriggerSentence, shortList, triggerSentence, type KitLabelPreset } from "./kit-plan";
import type { Seg } from "./kit-summary";

/** The dry run's shape (KitPreviewResult in src/actions/kits.ts). */
export interface KitPreviewData {
  agents: { add: { role: string; joins: boolean }[]; onBoard: string[] };
  workflows: { add: string[]; onBoard: string[] };
  labels: { add: KitLabelPreset[]; onBoard: KitLabelPreset[] };
  triggers: {
    add: { labelName: string; workflowName: string }[];
    kept: { labelName: string; workflowName: string }[];
  };
  cards: { count: number; labelNames: string[]; workflowNames: string[] };
  hasExisting: boolean;
  nothingToAdd: boolean;
}

export interface KitChanges {
  /** Each item is one row under "Will be added" (badge "New"). */
  added: Seg[][];
  /** Each item is one row under "Already on this board" (badge "Already on board"). */
  kept: Seg[][];
}

function bold(text: string): Seg {
  return { text, bold: true };
}

/**
 * Computer: one row per kind, with names ("1 workflow: AI / ML Feature").
 * Phone: one row of counts per group ("1 workflow, 3 labels, 4 triggers"),
 * with the names behind "Show the full list".
 */
export function kitChanges(p: KitPreviewData, compact: boolean): KitChanges {
  const created = p.agents.add.filter((a) => !a.joins).map((a) => a.role);
  const joining = p.agents.add.filter((a) => a.joins).length;

  if (compact) {
    const addedLine = countsLine({
      agents: p.agents.add.length,
      workflows: p.workflows.add.length,
      labels: p.labels.add.length,
      triggers: p.triggers.add.length,
    });
    const keptLine = countsLine({
      agents: p.agents.onBoard.length,
      workflows: p.workflows.onBoard.length,
      labels: p.labels.onBoard.length,
      triggers: p.triggers.kept.length,
    });
    return {
      added: addedLine ? [[{ text: addedLine }]] : [],
      kept: keptLine ? [[{ text: keptLine }]] : [],
    };
  }

  const added: Seg[][] = [];
  if (created.length > 0) added.push([bold(`${countOf(created.length, "agent")}:`), { text: ` ${shortList(created)}` }]);
  if (joining > 0) {
    added.push([bold(`${joining} of your agents`), { text: joining === 1 ? " joins this team" : " join this team" }]);
  }
  if (p.workflows.add.length > 0) {
    added.push([bold(`${countOf(p.workflows.add.length, "workflow")}:`), { text: ` ${shortList(p.workflows.add)}` }]);
  }
  if (p.labels.add.length > 0) {
    const segs: Seg[] = [bold(`${countOf(p.labels.add.length, "label")}:`)];
    p.labels.add.forEach((l) => {
      segs.push({ text: " " });
      segs.push({ chip: l });
    });
    added.push(segs);
  }
  if (p.triggers.add.length > 0) {
    added.push([bold(`${countOf(p.triggers.add.length, "trigger")}:`), { text: ` ${triggerSentence(p.triggers.add)}` }]);
  }

  const kept: Seg[][] = [];
  const agentsOn = p.agents.onBoard.length;
  if (agentsOn > 0) {
    const head = p.agents.add.length === 0 && agentsOn > 1 ? `All ${agentsOn} agents` : countOf(agentsOn, "agent");
    kept.push([{ text: `${head}: ${shortList(p.agents.onBoard)}` }]);
  }
  if (p.workflows.onBoard.length > 0) {
    kept.push([{ text: `${countOf(p.workflows.onBoard.length, "workflow")}: ${shortList(p.workflows.onBoard)}` }]);
  }
  if (p.labels.onBoard.length > 0) {
    kept.push([
      { text: `${countOf(p.labels.onBoard.length, "label")}: ${shortList(p.labels.onBoard.map((l) => l.name))}` },
    ]);
  }
  if (p.triggers.kept.length > 0) {
    kept.push([{ text: `${countOf(p.triggers.kept.length, "trigger")}: ${keptTriggerSentence(p.triggers.kept)}` }]);
  }
  return { added, kept };
}
