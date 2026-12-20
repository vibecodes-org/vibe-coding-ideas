// Card 1145: what a session's approval notice should do right now. Pure, so the
// dock only acts on the answer and a table test pins every case.
//
//   send      tell the Mac app to carry on (once for this round of the step)
//   pending   sent, no answer yet: show no bar at all (a normal approval is
//             delivered within a moment, so a "busy" bar would only flash)
//   queued    the Mac app (or this page) is holding it; show the queued bar
//   done      the session has been told; mark the notice done and show nothing
//   fallback  today's bar (Dismiss and Carry on / Tell it to redo)
//   none      nothing automatic applies (not answered yet, or already dealt with)
import type { CarryOnStatus, CarryOnWhy } from "@/lib/terminal/carry-on";
import type { QueuedReason } from "@/lib/terminal/approval-copy";

export type { QueuedReason };

export type CarryOnDecision =
  | { kind: "none" }
  | { kind: "fallback" }
  | { kind: "send"; request: "carry-on" | "redo" }
  | { kind: "pending" }
  | { kind: "queued"; reason: QueuedReason }
  | { kind: "done" };

export interface CarryOnDecisionInput {
  /** The notice row's status. Only "approved" and "sent_back" ever carry on. */
  status: string;
  /** Set by the database only for the owner's own answer on the website (an approval of any step, the last one included, or a send-back). */
  autoContinue: boolean;
  /** The person clicked Carry on / Tell it to redo themselves (a manual request). */
  manual: boolean;
  /** The person pressed Cancel on the queued bar. */
  cancelledHere: boolean;
  /** The tab is connected right now. */
  connected: boolean;
  /** The Mac app on this tab understands the request (new enough, and the tab can send). */
  canCarryOn: boolean;
  /** The request for this round was already sent on this connection. */
  sent: boolean;
  /** The Mac app has not answered for too long after the request was sent. */
  noAnswer: boolean;
  /** The Mac app's last report for this step and round, if any. */
  bridge: { s: CarryOnStatus; why: CarryOnWhy | null } | null;
}

export function decideCarryOn(i: CarryOnDecisionInput): CarryOnDecision {
  if (i.status !== "approved" && i.status !== "sent_back") return { kind: "none" };
  const request = i.status === "approved" ? "carry-on" : "redo";
  // Not automatic: someone else approved, or the person
  // cancelled it. Today's bar stays until they use it. A manual click is its own request.
  if (!i.manual && (!i.autoContinue || i.cancelledHere)) return { kind: "fallback" };

  if (i.bridge) {
    switch (i.bridge.s) {
      case "delivered":
      case "unconfirmed":
        return { kind: "done" };
      case "held": {
        const why = i.bridge.why;
        return { kind: "queued", reason: why === "draft" || why === "asking" ? why : "busy" };
      }
      case "cancelled":
      case "refused":
        return { kind: "fallback" };
    }
  }
  // The Mac app is too old to be told safely, or the page cannot reach it:
  // exactly today's bar.
  if (!i.canCarryOn) return { kind: "fallback" };
  if (!i.connected) return { kind: "queued", reason: "reconnecting" };
  if (!i.sent) return { kind: "send", request };
  // Sent, and the Mac app has not answered: show nothing, wait briefly, then give up to today's bar.
  return i.noAnswer ? { kind: "fallback" } : { kind: "pending" };
}
