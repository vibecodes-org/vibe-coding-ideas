// Card #443: what a kit apply did, in a shape small enough to keep in the
// browser for the rest of the session (the summary strip under the board tabs
// reads it until it is closed). Built on the server by applyKit; read by the
// strip. Plain data only, so it survives JSON.

import { countOf, countsLine, friendlyProblemReason, shortList, type KitLabelPreset } from "./kit-plan";

export interface KitSummary {
  ideaId: string;
  kitId: string;
  kitName: string;
  kitIcon: string;
  /** "topup" when the board already had some of the kit before it was applied. */
  mode: "fresh" | "topup";
  agents: {
    /** Roles of agents made for this kit. */
    created: string[];
    /** Roles of agents you already owned that joined this board's team. */
    joined: string[];
    /** Roles already on this board's team, left alone. */
    onBoard: string[];
  };
  workflows: { added: string[]; onBoard: string[] };
  labels: { added: KitLabelPreset[]; onBoard: KitLabelPreset[] };
  triggers: {
    added: { labelName: string; labelColor: string; workflowName: string }[];
    kept: number;
  };
  /** Existing open cards that picked up a workflow because of a new trigger. */
  cards: { count: number; labels: KitLabelPreset[] };
  /** Parts of the kit that couldn't be added. `what` reads after "Couldn't add". */
  problems: { what: string; reason: string }[];
}

/** A piece of a summary line: text (bold or not), a label chip, or a line break. */
export type Seg = { text: string; bold?: boolean } | { chip: KitLabelPreset } | { br: true };

export type SummaryLineKind = "agents" | "workflows" | "triggers" | "labels" | "cards" | "kept";

export interface SummaryLine {
  kind: SummaryLineKind;
  segs: Seg[];
  /** Which tab the line's link opens (no link when absent). */
  link?: { label: string; tab: "agents" | "workflows" };
}

const AI_TEAM_LINK = { label: "Open AI Team", tab: "agents" } as const;
const WORKFLOWS_LINK = { label: "Open Workflows", tab: "workflows" } as const;
const TRIGGERS_LINK = { label: "See triggers", tab: "workflows" } as const;

/** Heading of the strip. */
export function summaryTitle(s: KitSummary): string {
  const name = `${s.kitIcon ? `${s.kitIcon} ` : ""}${s.kitName} kit applied`;
  const n = s.problems.length;
  if (n === 0) return name;
  return `${name}, with ${n === 1 ? "one problem" : `${n} problems`}`;
}

export function summarySubtitle(s: KitSummary, compact: boolean): string {
  if (s.problems.length > 0) return "Everything else below was added.";
  if (s.mode === "topup") return "It added only what this board didn't already have.";
  return compact
    ? "What it set up and where to find it. No cards were added."
    : "Here's what it set up on this board and where to find it. No cards were added.";
}

/** "Couldn't add the QA Engineer agent." + the reason in plain words. */
export function problemText(p: { what: string; reason: string }): { bold: string; rest: string } {
  return {
    bold: `Couldn't add ${p.what}.`,
    rest: `${friendlyProblemReason(p.reason)} Trying again only adds what's missing.`,
  };
}

function agentsRest(s: KitSummary, compact: boolean): string {
  const { created, joined } = s.agents;
  const total = created.length + joined.length;
  if (joined.length === 0) {
    if (total === 1) return compact ? "It's new." : `It's new (${created[0]}).`;
    return `All ${total} are new.`;
  }
  if (created.length === 0) {
    if (total === 1) return compact ? "You already had it." : `It's an agent you already had (${joined[0]}).`;
    return compact ? `All ${total} you already had.` : `All ${total} are agents you already had.`;
  }
  if (compact) return `${created.length} new, ${joined.length} you already had.`;
  const existing = joined.length === 1 ? "1 of your existing agents" : `${joined.length} of your existing agents`;
  return `${created.length} new (${shortList(created)}) and ${existing} (${shortList(joined)}).`;
}

/** The trigger used as the "for example": a "Bug" label when the kit has one. */
function exampleTrigger(s: KitSummary) {
  const t = s.triggers.added.find((x) => x.labelName.toLowerCase() === "bug") ?? s.triggers.added[0];
  return t ? { chip: { name: t.labelName, color: t.labelColor }, workflowName: t.workflowName } : null;
}

function chipList(chips: KitLabelPreset[]): Seg[] {
  const shown = chips.length > 6 ? chips.slice(0, 5) : chips;
  const segs: Seg[] = [];
  shown.forEach((c, i) => {
    if (i > 0) segs.push({ text: " " });
    segs.push({ chip: c });
  });
  if (shown.length < chips.length) segs.push({ text: ` and ${chips.length - shown.length} more` });
  return segs;
}

/** Chips joined with " or " ("labelled [A] or [B]"). */
function chipsOr(chips: KitLabelPreset[]): Seg[] {
  const segs: Seg[] = [];
  chips.forEach((c, i) => {
    if (i > 0) segs.push({ text: i === chips.length - 1 ? " or " : ", " });
    segs.push({ chip: c });
  });
  return segs;
}

/**
 * The strip's lines (the problem lines are built separately and go first).
 * `compact` is the phone wording; the failure state always uses it.
 */
export function summaryLines(s: KitSummary, compact: boolean): SummaryLine[] {
  const lines: SummaryLine[] = [];
  const agentCount = s.agents.created.length + s.agents.joined.length;
  const wf = s.workflows.added;
  const tr = s.triggers.added;
  const lb = s.labels.added;
  const failed = s.problems.length > 0;
  const short = compact || failed;

  if (agentCount > 0) {
    lines.push({
      kind: "agents",
      segs: [
        { text: `${countOf(agentCount, "agent")} ${s.mode === "topup" ? "added to" : "on"} your AI team.`, bold: true },
        { text: ` ${agentsRest(s, short)}` },
      ],
      link: AI_TEAM_LINK,
    });
  }

  const wfAndTriggers = (names: boolean): Seg[] => {
    if (wf.length > 0 && tr.length > 0) {
      return [
        { text: countOf(wf.length, "workflow"), bold: true },
        { text: names ? ` (${shortList(wf)}) and ` : " and " },
        { text: `${countOf(tr.length, "trigger")}.`, bold: true },
      ];
    }
    if (wf.length > 0) {
      return names
        ? [{ text: `${countOf(wf.length, "workflow")}:`, bold: true }, { text: ` ${shortList(wf)}.` }]
        : [{ text: `${countOf(wf.length, "workflow")}.`, bold: true }];
    }
    return [{ text: `${countOf(tr.length, "trigger")}.`, bold: true }];
  };

  if (s.mode === "topup") {
    if (wf.length > 0 || tr.length > 0) {
      lines.push({ kind: "workflows", segs: wfAndTriggers(!short), link: WORKFLOWS_LINK });
    }
    if (lb.length > 0) {
      lines.push({ kind: "labels", segs: [{ text: `${countOf(lb.length, "label")}:`, bold: true }, { text: " " }, ...chipList(lb)] });
    }
    if (s.cards.count > 0) {
      lines.push({
        kind: "cards",
        segs: [
          { text: `${countOf(s.cards.count, "existing card")} got a workflow`, bold: true },
          { text: ` because ${s.cards.count === 1 ? "it's" : "they're"} labelled ` },
          ...chipsOr(s.cards.labels),
          { text: "." },
        ],
      });
    }
    const kept = countsLine({
      agents: s.agents.onBoard.length,
      workflows: s.workflows.onBoard.length,
      labels: s.labels.onBoard.length,
      triggers: s.triggers.kept,
    });
    if (kept) lines.push({ kind: "kept", segs: [{ text: `Already here, left as they were: ${kept}.` }] });
    return lines;
  }

  // A board that had none of the kit before.
  if (short) {
    if (wf.length > 0 || tr.length > 0) {
      const segs = wfAndTriggers(false);
      const ex = failed ? null : exampleTrigger(s);
      if (ex) segs.push({ text: " Tag a card " }, { chip: ex.chip }, { text: ` and it gets ${ex.workflowName}.` });
      lines.push({ kind: "workflows", segs, link: WORKFLOWS_LINK });
    }
    if (lb.length > 0) {
      lines.push({
        kind: "labels",
        segs: [{ text: `${countOf(lb.length, "label")}.`, bold: true }, { text: " Add them from a card's Labels menu." }],
      });
    }
    return lines;
  }

  if (wf.length > 0) {
    lines.push({
      kind: "workflows",
      segs: [{ text: `${countOf(wf.length, "workflow")}:`, bold: true }, { text: ` ${shortList(wf)}.` }],
      link: WORKFLOWS_LINK,
    });
  }
  if (tr.length > 0) {
    const ex = exampleTrigger(s)!;
    lines.push({
      kind: "triggers",
      segs: [
        { text: `${countOf(tr.length, "trigger")}.`, bold: true },
        { text: " For example, tag a card " },
        { chip: ex.chip },
        { text: ` and it gets the ${ex.workflowName} workflow.` },
      ],
      link: TRIGGERS_LINK,
    });
  }
  if (lb.length > 0) {
    lines.push({
      kind: "labels",
      segs: [
        { text: `${countOf(lb.length, "label")}:`, bold: true },
        { text: " " },
        ...chipList(lb),
        { br: true },
        { text: "Add them to a card from its Labels menu." },
      ],
    });
  }
  return lines;
}

/** A line as plain text (chips become their names), for tests and logs. */
export function lineText(line: SummaryLine): string {
  return line.segs
    .map((seg) => ("text" in seg ? seg.text : "chip" in seg ? seg.chip.name : "\n"))
    .join("");
}

