import { describe, expect, it } from "vitest";
import { cleanFreezeReport } from "./report";

const ok = { id: "abc12345", kind: "dead_click", path: "/ideas/62e57071-3645-422f-96c0-b2042e39e6dd/board", at: 1_700_000_000_000 };

describe("cleanFreezeReport", () => {
  it("keeps allowed fields", () => {
    const r = { ...ok, clickedTag: "button", clickedRole: "menuitem", clickedPlace: "dialog", pagesWaiting: 2, terminalOpen: true, focusTrail: ["dialog:typing", "terminal"], script: "/_next/static/chunks/a1-b2.js", focusNow: "dialog:typing", secondsSinceWake: 5, wakeUncertain: true, hiddenSeconds: 3600, longestGapSeconds: 3602 };
    expect(cleanFreezeReport(r)).toEqual(r);
  });

  it("drops anything that could hold text a person wrote", () => {
    const secret = "My secret card title";
    const cleaned = cleanFreezeReport({
      ...ok, text: secret, label: secret, clickedTag: secret, clickedRole: secret, clickedSlot: secret, clickedPlace: secret,
      focusBefore: secret, focusNow: secret, wakeUncertain: secret, hiddenSeconds: secret, longestGapSeconds: secret, focusTrail: [secret, "board"], script: `/_next/${secret}`, scriptFunction: secret, trigger: secret,
      pagesWaiting: secret, terminalOpen: secret,
    });
    expect(JSON.stringify(cleaned)).not.toMatch(/secret/i);
    expect(cleaned?.focusTrail).toEqual(["board"]);
  });

  it("refuses a board address that carries a card or anything else", () => {
    expect(cleanFreezeReport({ ...ok, path: `${ok.path}?taskId=1` })).toBeNull();
    expect(cleanFreezeReport({ ...ok, path: "/dashboard" })).toBeNull();
  });

  it("refuses things that are not reports", () => {
    for (const bad of [null, "x", 3, [], {}, { ...ok, kind: "nope" }, { ...ok, at: "now" }]) expect(cleanFreezeReport(bad)).toBeNull();
  });
});
