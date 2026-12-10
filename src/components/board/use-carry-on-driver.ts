"use client";

// Card 1145: drives "approving a step carries the waiting session on by itself"
// for one or more session notices (the dock passes every tab, a popped-out
// window passes its one). For each notice it asks the pure decision table what
// to do, sends the request to the Mac app once per round of the step and per
// connection, marks the notice done once the session has been told, and
// exposes Cancel and a manual retry. All wording, safety and timing rules live
// in carry-on-decision.ts and the Mac app; this only wires them to the page.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CarryOnRequest, CarryOnStatusMessage } from "@/lib/terminal/carry-on";
import { carryOnRound } from "@/lib/terminal/carry-on";
import { decideCarryOn, type CarryOnDecision } from "@/lib/terminal/carry-on-decision";
import type { TerminalStatus } from "@/lib/terminal/connection";
import type { SessionApproval } from "./use-session-approvals";

/** Only a recent approval is carried on by itself: an old one is left to the person (the notices list itself stops at 48 hours too). */
export const CARRY_ON_MAX_AGE_MS = 48 * 60 * 60 * 1000;
/** How long to wait for the Mac app to answer before showing today's bar instead. */
export const CARRY_ON_NO_ANSWER_MS = 8_000;

/** The parts of a session the driver needs (the hook's result, or a tab's summary). */
export interface CarryOnHandle {
  status: TerminalStatus;
  peerDegraded?: boolean;
  canCarryOn: boolean;
  carryOnStatus: Record<string, CarryOnStatusMessage>;
  carryOnEpoch: number;
  sendCarryOn: (req: CarryOnRequest) => boolean;
}

export interface CarryOnItem {
  /** Tab key (or any id unique among the items). */
  key: string;
  approval: SessionApproval | undefined;
  handle: CarryOnHandle | null;
}

const wholeCard = (n: number | null): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;
const roundKey = (a: SessionApproval) => `${a.step_id}@${carryOnRound(a.updated_at)}`;

export function useCarryOnDriver(
  items: CarryOnItem[],
  markDone: (stepId: string) => void,
): {
  decisions: Map<string, CarryOnDecision>;
  /** Cancel a queued request; today's bar shows at once. */
  cancel: (key: string) => void;
  /** The person clicked Carry on / Tell it to redo. True when the Mac app was asked; false → type the line as before. */
  manual: (key: string) => boolean;
} {
  // Sets are kept in state so a change redraws the bar.
  const [sent, setSent] = useState<Set<string>>(() => new Set());
  const [noAnswer, setNoAnswer] = useState<Set<string>>(() => new Set());
  const [cancelled, setCancelled] = useState<Set<string>>(() => new Set());
  const [manualRounds, setManualRounds] = useState<Set<string>>(() => new Set());
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const markedDone = useRef<Set<string>>(new Set());
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  });
  useEffect(() => {
    const t = timers.current;
    return () => {
      for (const id of t) clearTimeout(id);
      t.clear();
    };
  }, []);

  const add = (set: Set<string>, k: string) => (set.has(k) ? set : new Set(set).add(k));
  const drop = (set: Set<string>, k: string) => {
    if (!set.has(k)) return set;
    const n = new Set(set);
    n.delete(k);
    return n;
  };

  const sentKeyOf = (a: SessionApproval, epoch: number) => `${roundKey(a)}|${epoch}`;

  const startNoAnswerTimer = useCallback((k: string) => {
    const id = setTimeout(() => {
      timers.current.delete(id);
      setNoAnswer((s) => add(s, k));
    }, CARRY_ON_NO_ANSWER_MS);
    timers.current.add(id);
  }, []);

  const inputs = items.map((it) => {
    const a = it.approval;
    const h = it.handle;
    if (!a || !h) return { item: it, decision: { kind: "none" } as CarryOnDecision, request: null };
    const status = h.status;
    const alive = status === "connected" && !h.peerDegraded;
    const coming = status === "connecting" || status === "disconnected" || (status === "connected" && !!h.peerDegraded);
    const round = roundKey(a);
    const fresh = Date.now() - Date.parse(a.updated_at) < CARRY_ON_MAX_AGE_MS;
    const sentKey = sentKeyOf(a, h.carryOnEpoch);
    const usable = wholeCard(a.task_number) && h.canCarryOn && (alive || coming) && !failed.has(round);
    const decision = decideCarryOn({
      status: a.status,
      autoContinue: a.auto_continue && fresh,
      manual: manualRounds.has(round),
      cancelledHere: cancelled.has(round),
      connected: alive,
      canCarryOn: usable,
      sent: sent.has(sentKey),
      noAnswer: noAnswer.has(sentKey),
      bridge: h.carryOnStatus[round] ? { s: h.carryOnStatus[round].s, why: h.carryOnStatus[round].why } : null,
    });
    return { item: it, decision, request: decision.kind === "send" ? decision.request : null };
  });

  const decisions = useMemo(
    () => new Map(inputs.map((i) => [i.item.key, i.decision] as const)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(inputs.map((i) => [i.item.key, i.decision]))],
  );

  // Act on the answers: send once, and mark done once the session has been told.
  useEffect(() => {
    for (const i of inputs) {
      const a = i.item.approval;
      const h = i.item.handle;
      if (!a || !h) continue;
      if (i.decision.kind === "done" && !markedDone.current.has(roundKey(a))) {
        markedDone.current.add(roundKey(a));
        markDone(a.step_id);
      }
      if (i.decision.kind === "send" && i.request && wholeCard(a.task_number)) {
        const round = roundKey(a);
        const sentKey = sentKeyOf(a, h.carryOnEpoch);
        const ok = h.sendCarryOn({
          kind: i.request,
          taskNumber: a.task_number,
          stepId: a.step_id,
          mode: manualRounds.has(round) ? "manual" : "auto",
          at: carryOnRound(a.updated_at),
        });
        if (ok) {
          setSent((s) => add(s, sentKey));
          startNoAnswerTimer(sentKey);
        } else {
          setFailed((s) => add(s, round));
        }
      }
    }
    // The decisions string is the real trigger; `inputs` is rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decisions]);

  const cancel = useCallback((key: string) => {
    const it = itemsRef.current.find((x) => x.key === key);
    const a = it?.approval;
    if (!a || !it?.handle) return;
    const round = roundKey(a);
    // Tell the Mac app to drop it (best effort), and show today's bar at once.
    it.handle.sendCarryOn({ kind: "cancel", taskNumber: 0, stepId: a.step_id, mode: "auto", at: carryOnRound(a.updated_at) });
    setManualRounds((s) => drop(s, round));
    setCancelled((s) => add(s, round));
  }, []);

  const manual = useCallback((key: string): boolean => {
    const it = itemsRef.current.find((x) => x.key === key);
    const a = it?.approval;
    const h = it?.handle;
    if (!a || !h || !h.canCarryOn || !wholeCard(a.task_number)) return false;
    if (a.status !== "approved" && a.status !== "sent_back") return false;
    const round = roundKey(a);
    const ok = h.sendCarryOn({
      kind: a.status === "approved" ? "carry-on" : "redo",
      taskNumber: a.task_number,
      stepId: a.step_id,
      mode: "manual",
      at: carryOnRound(a.updated_at),
    });
    if (!ok) return false;
    const sentKey = sentKeyOf(a, h.carryOnEpoch);
    setCancelled((s) => drop(s, round));
    setFailed((s) => drop(s, round));
    setManualRounds((s) => add(s, round));
    setNoAnswer((s) => drop(s, sentKey));
    setSent((s) => add(s, sentKey));
    startNoAnswerTimer(sentKey);
    return true;
  }, [startNoAnswerTimer]);

  return { decisions, cancel, manual };
}
