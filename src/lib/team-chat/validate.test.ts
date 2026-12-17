import { describe, it, expect } from "vitest";
import {
  teamChatBodySchema,
  extractMentions,
  extractToolMentions,
  mentionCandidates,
  linkifyChat,
  splitSnippet,
  type ChatRosterMember,
} from "./validate";

const roster: ChatRosterMember[] = [
  { id: "u1", full_name: "Ann Lee", is_bot: false },
  { id: "u2", full_name: "Ann", is_bot: false },
  { id: "b1", full_name: "Atlas", is_bot: true },
];

describe("teamChatBodySchema", () => {
  it("trims and accepts up to 4000 characters", () => {
    expect(teamChatBodySchema.parse("  hi  ")).toBe("hi");
    expect(teamChatBodySchema.safeParse("a".repeat(4000)).success).toBe(true);
  });
  it("refuses empty and 4001 characters with a clear message", () => {
    expect(teamChatBodySchema.safeParse("   ").success).toBe(false);
    const r = teamChatBodySchema.safeParse("a".repeat(4001));
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toContain("4000");
  });
});

describe("extractMentions", () => {
  it("finds people and agents, preferring the longest name", () => {
    expect(extractMentions("hi @Ann Lee and @atlas!", roster).sort()).toEqual(["b1", "u1"]);
  });
  it("ignores names that are not on the team and email addresses", () => {
    expect(extractMentions("@Bob and mail ann@Ann.com", roster)).toEqual([]);
  });
  it("needs a word boundary after the name", () => {
    expect(extractMentions("@Annabel", roster)).toEqual([]);
    expect(extractMentions("@Ann, hello", roster)).toEqual(["u2"]);
  });
});

describe("linkifyChat", () => {
  it("links card numbers that exist and leaves unknown numbers as text", () => {
    const segs = linkifyChat("see #12 and #99", new Set([12]));
    expect(segs).toEqual([
      { type: "text", text: "see " },
      { type: "card", number: 12, text: "#12" },
      { type: "text", text: " and #99" },
    ]);
  });
  it("links web addresses without the trailing full stop", () => {
    const segs = linkifyChat("go to https://vibecodes.co.uk/x.", new Set());
    expect(segs[1]).toEqual({ type: "link", href: "https://vibecodes.co.uk/x", text: "https://vibecodes.co.uk/x" });
    expect(segs[2]).toEqual({ type: "text", text: "." });
  });
});

describe("splitSnippet", () => {
  it("marks the matched words", () => {
    expect(splitSnippet("we <<deployed>> it")).toEqual([
      { text: "we ", hit: false },
      { text: "deployed", hit: true },
      { text: " it", hit: false },
    ]);
  });
});

describe("mentionCandidates", () => {
  const roster = [
    { id: "a", full_name: "Planner", is_bot: true },
    { id: "me", full_name: "Alex Morgan", is_bot: false },
    { id: "p", full_name: "Priya Shah", is_bot: false },
    { id: "b", full_name: "Architect", is_bot: true },
    { id: "s", full_name: "Sam Taylor", is_bot: false },
  ];
  it("lists people before agents and leaves out yourself", () => {
    expect(mentionCandidates(roster, "", "me").map((m) => m.id)).toEqual(["p", "s", "a", "b"]);
  });
  it("filters by what was typed, case-insensitively, keeping people first", () => {
    expect(mentionCandidates(roster, "A", "me").map((m) => m.id)).toEqual(["p", "s", "a", "b"]);
    expect(mentionCandidates(roster, "pl", "me").map((m) => m.id)).toEqual(["a"]);
  });
});

describe("extractToolMentions", () => {
  const roster = [
    { id: "p1", full_name: "Ann Lee", is_bot: false },
    { id: "b1", full_name: "Codex", is_bot: true },
  ];
  it("finds the three tool names, any case, once each", () => {
    expect(extractToolMentions("hey @claude and @ANTIGRAVITY, also @Claude", [])).toEqual(["claude", "antigravity"]);
  });
  it("finds nothing for a name a teammate holds", () => {
    expect(extractToolMentions("@Codex please look", roster)).toEqual([]);
    expect(extractToolMentions("@Claude Smith hi", [{ id: "p2", full_name: "Claude Smith", is_bot: false }])).toEqual([]);
  });
  it("still finds the other tools when one name is held", () => {
    expect(extractToolMentions("@Codex and @Claude", roster)).toEqual(["claude"]);
  });
  it("ignores email addresses and longer words", () => {
    expect(extractToolMentions("me@claude.com and @claudette", [])).toEqual([]);
  });
});
