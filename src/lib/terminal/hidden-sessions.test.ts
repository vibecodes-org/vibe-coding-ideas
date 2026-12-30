import { describe, expect, it } from "vitest";
import type { ChooserRegistryRow } from "./chooser-data";
import {
  capNotOpenHereLine,
  groupActiveSessionsByBoard,
  hiddenHereLong,
  hiddenHereShort,
  hiddenSessionLabel,
} from "./hidden-sessions";

function row(p: Partial<ChooserRegistryRow> & { sid: string }): ChooserRegistryRow {
  return {
    ideaId: "b1",
    ideaTitle: "Board 1",
    taskId: null,
    taskTitle: null,
    machineLabel: null,
    cwd: null,
    claudeSessionId: null,
    createdAt: "2026-12-10T08:00:00Z",
    status: "active",
    endedAt: null,
    displayName: null,
    ...p,
  };
}

describe("groupActiveSessionsByBoard", () => {
  const rows = [
    row({ sid: "a", ideaId: "b2", ideaTitle: "Two", createdAt: "2026-12-10T09:00:00Z" }),
    row({ sid: "b", ideaId: "b1", createdAt: "2026-12-10T07:00:00Z" }),
    row({ sid: "c", ideaId: "b3", ideaTitle: "Three", createdAt: "2026-12-10T08:00:00Z" }),
    row({ sid: "d", ideaId: "b1", createdAt: "2026-12-10T08:30:00Z" }),
    row({ sid: "e", ideaId: "b1", status: "ended", endedAt: "2026-12-10T08:31:00Z" }),
  ];
  const out = groupActiveSessionsByBoard(rows, { currentIdeaId: "b1", openSids: new Set(["d"]) });

  it("puts this board first then others by newest session", () => {
    expect(out.groups.map((g) => g.ideaId)).toEqual(["b1", "b2", "b3"]);
    expect(out.groups[0].isCurrent).toBe(true);
  });
  it("orders rows newest first and marks open-here", () => {
    expect(out.groups[0].rows.map((r) => [r.sid, r.openHere])).toEqual([
      ["d", true],
      ["b", false],
    ]);
  });
  it("excludes ended rows and counts not-open-here", () => {
    expect(out.activeCount).toBe(4);
    expect(out.notOpenHereCount).toBe(3);
  });
});

describe("copy and labels", () => {
  it("labels: own name, then automatic name, then card title, then when it started", () => {
    const createdAt = new Date().toISOString();
    const time = new Date(createdAt).toLocaleTimeString(undefined, { timeStyle: "short" });
    const base = { displayName: null, autoName: null, taskTitle: null, createdAt };
    expect(hiddenSessionLabel({ ...base, displayName: " Mine ", autoName: "Auto", taskTitle: "Card" })).toBe("Mine");
    expect(hiddenSessionLabel({ ...base, autoName: "Auto", taskTitle: "Card" })).toBe("Auto");
    expect(hiddenSessionLabel({ ...base, taskTitle: "Card" })).toBe("Card");
    expect(hiddenSessionLabel({ ...base, displayName: " " })).toBe(`Session · ${time}`);
  });
  it("singular and plural", () => {
    expect(capNotOpenHereLine(1)).toBe("1 of them isn't open in this window.");
    expect(capNotOpenHereLine(7)).toBe("7 of them aren't open in this window.");
    expect(hiddenHereLong(2)).toBe("2 more running here, not in this window");
    expect(hiddenHereShort(1)).toBe("1 more here");
  });
});
