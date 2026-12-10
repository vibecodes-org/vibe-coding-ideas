// Card 1145: the bridge builds and reads the carry-on frames with the JS module
// in terminal/shared; the page uses its own copy. This runs both over one table
// so they cannot drift apart, and pins that the two typed sentences match.
import { describe, expect, it } from "vitest";
import {
  carryOnRound,
  encodeCarryOnRequest,
  isCarryOnStatusFrame,
  parseCarryOnStatusFrame,
} from "@/lib/terminal/carry-on";
import { carryOnLine, redoLine } from "@/lib/terminal/approval-copy";
import { CARRY_ON_MIN_HELPER_VERSION, helperCanCarryOn } from "@/lib/terminal/helper-version";
import * as js from "../../../terminal/shared/carry-on-frames.mjs";

const ID = "0f3a1b2c-1111-4222-8333-444455556666";
const ok = { kind: "carry-on", taskNumber: 1145, stepId: ID, mode: "auto", at: 1765000000 } as const;

describe("carry-on frames: page copy matches the bridge copy", () => {
  const requests = [
    ok,
    { ...ok, kind: "redo", mode: "manual" },
    { ...ok, kind: "cancel", taskNumber: 0 },
    { ...ok, kind: "type" },
    { ...ok, mode: "x" },
    { ...ok, taskNumber: 0 },
    { ...ok, taskNumber: -1 },
    { ...ok, taskNumber: 1.5 },
    { ...ok, taskNumber: 1_000_000_000 },
    { ...ok, stepId: "nope" },
    { ...ok, stepId: ID.toUpperCase() },
    { ...ok, at: -1 },
    { ...ok, at: 1.5 },
  ];
  it.each(requests.map((r) => [JSON.stringify(r), r] as const))("request %s", (_n, r) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const a = encodeCarryOnRequest(r as any);
    expect(a).toBe(js.encodeCarryOnRequest(r));
    if (a !== null) expect(js.parseCarryOnRequest(a)).toEqual(r);
  });

  const statuses = [
    { stepId: ID, at: 7, s: "held", why: "draft" },
    { stepId: ID, at: 7, s: "delivered" },
    { stepId: ID, at: 7, s: "nope" },
    { stepId: "x", at: 7, s: "held" },
    { stepId: ID, at: 7, s: "held", why: "zzz" },
    { stepId: ID, at: -2, s: "held" },
  ];
  it.each(statuses.map((r) => [JSON.stringify(r), r] as const))("status %s", (_n, r) => {
    const frame = js.encodeCarryOnStatusFrame(r);
    expect(frame).not.toContain("peer-message");
    expect(isCarryOnStatusFrame(frame)).toBe(js.isCarryOnStatusFrame(frame));
    expect(parseCarryOnStatusFrame(frame)).toEqual(js.parseCarryOnStatusFrame(frame));
  });

  it("anything else is not a status frame", () => {
    for (const t of ["", "hello", '{"t":"msg-count","n":1}', "{" + "x".repeat(300)]) {
      expect(parseCarryOnStatusFrame(t)).toBeNull();
      expect(js.parseCarryOnStatusFrame(t)).toBeNull();
    }
  });

  it("the sentences the page used to type are exactly what the Mac app now types", () => {
    for (const n of [1, 7, 1145, 999_999_999]) {
      expect(carryOnLine(n)).toBe(js.carryOnSentence("carry-on", n));
      expect(redoLine(n)).toBe(js.carryOnSentence("redo", n));
    }
    for (const n of [0, -1, 1.5, null]) {
      expect(carryOnLine(n)).toBeNull();
      expect(js.carryOnSentence("carry-on", n as number)).toBeNull();
    }
  });
});

describe("carryOnRound", () => {
  it("is whole seconds of the row's change time, and 0 when unreadable", () => {
    expect(carryOnRound("2026-12-10T10:00:00.900Z")).toBe(Date.parse("2026-12-10T10:00:00Z") / 1000);
    expect(carryOnRound(null)).toBe(0);
    expect(carryOnRound("garbage")).toBe(0);
  });
});

describe("helperCanCarryOn", () => {
  it("needs the carry-on release or newer, and a readable version", () => {
    expect(CARRY_ON_MIN_HELPER_VERSION).toBe("0.4.15");
    expect(helperCanCarryOn("0.4.15")).toBe(true);
    expect(helperCanCarryOn("0.5.0")).toBe(true);
    expect(helperCanCarryOn("0.4.14")).toBe(false);
    expect(helperCanCarryOn(null)).toBe(false);
    expect(helperCanCarryOn("junk")).toBe(false);
  });
});
