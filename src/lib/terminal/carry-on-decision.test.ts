import { describe, expect, it } from "vitest";
import { decideCarryOn, type CarryOnDecisionInput } from "@/lib/terminal/carry-on-decision";

const base: CarryOnDecisionInput = {
  status: "approved",
  autoContinue: true,
  manual: false,
  cancelledHere: false,
  connected: true,
  canCarryOn: true,
  sent: false,
  noAnswer: false,
  bridge: null,
};
const d = (over: Partial<CarryOnDecisionInput>) => decideCarryOn({ ...base, ...over });

describe("decideCarryOn", () => {
  it("does nothing for a notice that is not answered yet or already dealt with", () => {
    for (const status of ["waiting", "done", "dismissed", "gone"]) expect(d({ status })).toEqual({ kind: "none" });
  });

  it("sends once the owner's own approval is in and the tab can take it", () => {
    expect(d({})).toEqual({ kind: "send", request: "carry-on" });
    expect(d({ status: "sent_back" })).toEqual({ kind: "send", request: "redo" });
  });

  it("shows today's bar when it is not automatic (someone else, last step) or was cancelled", () => {
    expect(d({ autoContinue: false })).toEqual({ kind: "fallback" });
    expect(d({ cancelledHere: true })).toEqual({ kind: "fallback" });
    expect(d({ autoContinue: false, bridge: { s: "delivered", why: null } })).toEqual({ kind: "fallback" });
  });

  it("shows today's bar when the Mac app is too old or cannot be reached", () => {
    expect(d({ canCarryOn: false })).toEqual({ kind: "fallback" });
    expect(d({ canCarryOn: false, connected: false })).toEqual({ kind: "fallback" });
  });

  it("queues as 'reconnecting' while the tab is down, and sends after it is back", () => {
    expect(d({ connected: false })).toEqual({ kind: "queued", reason: "reconnecting" });
    expect(d({ connected: true })).toEqual({ kind: "send", request: "carry-on" });
  });

  it("after sending, waits as queued, then falls back if the Mac app never answers", () => {
    expect(d({ sent: true })).toEqual({ kind: "queued", reason: "busy" });
    expect(d({ sent: true, noAnswer: true })).toEqual({ kind: "fallback" });
  });

  it("follows the Mac app's report", () => {
    expect(d({ bridge: { s: "held", why: "draft" } })).toEqual({ kind: "queued", reason: "draft" });
    expect(d({ bridge: { s: "held", why: "asking" } })).toEqual({ kind: "queued", reason: "asking" });
    expect(d({ bridge: { s: "held", why: "busy" } })).toEqual({ kind: "queued", reason: "busy" });
    expect(d({ bridge: { s: "held", why: "unknown" } })).toEqual({ kind: "queued", reason: "busy" });
    expect(d({ bridge: { s: "held", why: null } })).toEqual({ kind: "queued", reason: "busy" });
    expect(d({ bridge: { s: "delivered", why: null } })).toEqual({ kind: "done" });
    expect(d({ bridge: { s: "unconfirmed", why: null } })).toEqual({ kind: "done" });
    expect(d({ bridge: { s: "cancelled", why: null } })).toEqual({ kind: "fallback" });
    expect(d({ bridge: { s: "refused", why: null } })).toEqual({ kind: "fallback" });
  });

  it("a manual click is its own request, even after a cancel or on someone else's approval", () => {
    expect(d({ manual: true, autoContinue: false, cancelledHere: true, sent: true })).toEqual({ kind: "queued", reason: "busy" });
    expect(d({ manual: true, autoContinue: false, bridge: { s: "delivered", why: null } })).toEqual({ kind: "done" });
    expect(d({ manual: true, autoContinue: false, bridge: { s: "held", why: "draft" } })).toEqual({ kind: "queued", reason: "draft" });
  });
});
