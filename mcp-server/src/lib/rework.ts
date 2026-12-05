// Rework feedback for a claim reply (card 5e654dd1, stage 3).
//
// When work is sent back, the board stores the same feedback twice: as a
// 'failure' comment on the step that complained and as a 'changes_requested'
// comment on the step it went back to. The old claim reply sent both copies
// (plus every older round) and told even a step that was never sent back that
// "this step failed before". This builds one item instead: the newest round of
// feedback in full, and a count of the older rounds (they stay on the board).
//
// Stale-feedback fix (card 5b35e0f5): a step's OWN failure comment is the
// complaint it raised, not feedback sent to it, so it comes back as
// own_last_list ("check these were fixed"), never as rework. Only a
// changes_requested comment on the step is rework for it, and only while no
// newer feedback exists elsewhere in the run (then that is background).
//
// Only failure / changes_requested COMMENTS are a source. A step's own
// `output` never is: a re-claimed step can now hold a helper's saved write-up.

import { priorStepsLookup } from "./claim-instruction";

export interface ReworkComment {
  content: string;
  created_at: string;
  /** The step the comment sits on. */
  step_id: string;
  type: "failure" | "changes_requested";
}

/** Feedback pasted in full. */
export interface ReworkText {
  content: string;
  created_at: string;
}

/** Where the helper reads a comment that is not pasted into the claim reply. */
export interface ReworkPointer {
  step_id: string;
  created_at: string;
  chars: number;
  /** A ready-to-run get_task call; it returns the step's newest sent-back / failure comment uncut. */
  read_with: string;
}

export interface ReworkInstructions {
  /** this_step: the feedback is for the step being claimed. earlier_step: it was
   *  raised elsewhere in the run and is background for this one. null: nothing
   *  to rework, only own_last_list. */
  scope: "this_step" | "earlier_step" | null;
  feedback: ({ from_step: string | null } & (ReworkText | ReworkPointer)) | null;
  /** How many older, different rounds of feedback exist (they stay on the board). */
  earlier_rounds: number;
  /** The complaint this step raised itself last time: check it was fixed. Not rework. */
  own_last_list?: ReworkText | ReworkPointer;
}

const newestFirst = (list: ReworkComment[]) =>
  [...list].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));

/**
 * `own` are the failure / changes_requested comments on the claimed step;
 * `run` the same across the whole run (may repeat own). `stepTitles` names the
 * step each comment sits on.
 */
export function buildReworkInstructions(
  own: ReworkComment[],
  run: ReworkComment[],
  stepTitles: Map<string, string>,
  stepId?: string,
  /** Claude claims pass the card and board ids and get pointers for background
   *  feedback and the step's own last list. Without them (Codex, Antigravity)
   *  everything is pasted in full, as before. */
  ids?: { taskId: string; ideaId: string }
): ReworkInstructions | null {
  const pointer = (c: ReworkComment): ReworkText | ReworkPointer =>
    ids
      ? {
          step_id: c.step_id,
          created_at: c.created_at,
          chars: c.content.length,
          read_with: priorStepsLookup(ids.taskId, ids.ideaId, [c.step_id]),
        }
      : { content: c.content, created_at: c.created_at };
  const ownLast = newestFirst(own.filter((c) => c.type === "failure"))[0];
  const ownRework = own.filter((c) => c.type === "changes_requested");
  // Everything that can count as feedback for this step: its own
  // changes_requested plus anything raised elsewhere. Its own failures never.
  const ownStepId = stepId ?? own[0]?.step_id;
  const seenRow = new Set<string>();
  const pool: ReworkComment[] = [];
  for (const c of [...ownRework, ...run]) {
    const isOwnFailure = c.type === "failure" && c.step_id === ownStepId;
    if (isOwnFailure) continue;
    const key = `${c.step_id}|${c.created_at}|${c.type}|${c.content}`;
    if (seenRow.has(key)) continue;
    seenRow.add(key);
    pool.push(c);
  }
  // The step's own last list is a pointer, not pasted text.
  const ownLastList = ownLast ? pointer(ownLast) : undefined;

  const sorted = newestFirst(pool);
  const seen = new Set<string>();
  const unique: ReworkComment[] = [];
  for (const c of sorted) {
    const key = c.content.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(c);
  }
  if (unique.length === 0) {
    return ownLastList ? { scope: null, feedback: null, earlier_rounds: 0, own_last_list: ownLastList } : null;
  }
  const newest = unique[0];
  // Sent back to this step only if the newest feedback in the run is a
  // changes_requested on this step (its failure twin elsewhere has the same text).
  const isOwn = (c: ReworkComment) => c.type === "changes_requested" && c.step_id === ownStepId;
  const scope = isOwn(newest) || ownRework.some((c) => c.content.trim() === newest.content.trim()) ? "this_step" : "earlier_step";
  const out: ReworkInstructions = {
    scope,
    // Sent back to this step: the feedback in full. Background from an earlier
    // step: a pointer, so it is not pasted again into every later step.
    feedback:
      scope === "this_step"
        ? { from_step: stepTitles.get(newest.step_id) ?? null, content: newest.content, created_at: newest.created_at }
        : { from_step: stepTitles.get(newest.step_id) ?? null, ...pointer(newest) } as NonNullable<ReworkInstructions["feedback"]>,
    earlier_rounds: unique.length - 1,
  };
  if (ownLastList) out.own_last_list = ownLastList;
  return out;
}
