import { describe, expect, it } from "vitest";
import { approvalStripCopy, carryOnLine, redoLine, RECONNECT_FIRST } from "./approval-copy";

const base = { stepTitle: "Plan", taskNumber: 688, cardTitle: "Talk back", connected: true };

describe("fixed lines", () => {
  it("carry-on line holds only the card number", () => {
    expect(carryOnLine(688)).toBe("I approved the waiting step on card #688 on the board. Carry on.");
  });
  it("redo line holds only the card number", () => {
    expect(redoLine(688)).toBe(
      "I sent the waiting step on card #688 back on the board with a note. Read my note there and redo it."
    );
  });
  it.each([0, -3, 1.5, Number.NaN, null, undefined, "7; rm -rf /" as unknown as number])("refuses %s", (n) => {
    expect(carryOnLine(n as number | null)).toBeNull();
    expect(redoLine(n as number | null)).toBeNull();
  });
});

describe("approvalStripCopy", () => {
  it("waiting: Dismiss and Open to review", () => {
    const c = approvalStripCopy({ ...base, status: "waiting" });
    expect(c.title).toBe("Waiting for your approval:");
    expect(c.cardText).toBe("#688 Talk back");
    expect(c.actions.map((a) => a.action)).toEqual(["dismiss", "open"]);
    expect(c.actions[1].label).toBe("Open to review");
  });
  it("approved: Carry on", () => {
    const c = approvalStripCopy({ ...base, status: "approved" });
    expect(c.title).toBe("Approved:");
    expect(c.detail).toContain("Tell it to carry on");
    expect(c.actions.map((a) => a.action)).toEqual(["dismiss", "carryOn"]);
  });
  it("sent back: Tell it to redo", () => {
    const c = approvalStripCopy({ ...base, status: "sent_back" });
    expect(c.title).toBe("Sent back:");
    expect(c.actions.map((a) => a.label)).toEqual(["Dismiss", "Tell it to redo"]);
  });
  it("greys out the typing buttons when not connected, but not Open to review", () => {
    const approved = approvalStripCopy({ ...base, status: "approved", connected: false });
    expect(approved.actions[1].disabledReason).toBe(RECONNECT_FIRST);
    const waiting = approvalStripCopy({ ...base, status: "waiting", connected: false });
    expect(waiting.actions.every((a) => !a.disabledReason)).toBe(true);
  });
  it("hides the typing button when the card number is unusable", () => {
    const c = approvalStripCopy({ ...base, status: "approved", taskNumber: null });
    expect(c.actions.map((a) => a.action)).toEqual(["dismiss"]);
    expect(c.cardText).toBe("Talk back");
  });
  it("says how many more are waiting", () => {
    expect(approvalStripCopy({ ...base, status: "waiting", moreCount: 2 }).detail).toContain("and 2 more waiting.");
  });
});
