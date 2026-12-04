import { describe, it, expect } from "vitest";
import { buildRecentBoards } from "./recent-boards";

describe("buildRecentBoards", () => {
  const ideas = [
    { id: "a", title: "A", updated_at: "2026-01-01T00:00:00Z" },
    { id: "b", title: "B", updated_at: "2026-01-02T00:00:00Z" },
    { id: "c", title: "C", updated_at: "2026-01-03T00:00:00Z" },
  ];

  it("lists only ideas that have a board, newest card activity first", () => {
    const out = buildRecentBoards(ideas, new Set(["a", "b"]), new Map([["a", "2026-02-01T00:00:00Z"]]));
    expect(out.map((b) => b.ideaId)).toEqual(["a", "b"]);
    expect(out[0].lastActivity).toBe("2026-02-01T00:00:00Z");
  });

  it("falls back to the idea's own updated_at when it has no cards", () => {
    const out = buildRecentBoards(ideas, new Set(["b"]), new Map());
    expect(out).toEqual([{ ideaId: "b", title: "B", lastActivity: "2026-01-02T00:00:00Z" }]);
  });
});
