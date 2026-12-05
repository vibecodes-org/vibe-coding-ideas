// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  checkEntryWording,
  formatEntryDate,
  groupByDay,
  loadChangelog,
  parseEntryFile,
  sortEntries,
} from "./changelog";

const good = JSON.stringify({ title: "A title", items: [{ type: "feature", description: "Something new." }] });

describe("parseEntryFile", () => {
  it("parses a good file", () => {
    const e = parseEntryFile("2026-12-04-example-entry.json", good);
    expect(e.isoDate).toBe("2026-12-04");
    expect(e.date).toBe("4 December 2026");
    expect(e.slug).toBe("example-entry");
    expect(e.id).toBe("2026-12-04-example-entry");
  });

  it.each([
    ["bad file name", "example.json", good],
    ["bad slug characters", "2026-12-04-Bad_Slug.json", good],
    ["slug too short", "2026-12-04-ab.json", good],
    ["impossible date", "2026-02-30-example-entry.json", good],
    ["bad JSON", "2026-12-04-example-entry.json", "{nope"],
    ["unknown type", "2026-12-04-example-entry.json", JSON.stringify({ title: "T", items: [{ type: "oops", description: "x" }] })],
    ["empty text", "2026-12-04-example-entry.json", JSON.stringify({ title: "T", items: [{ type: "fix", description: "  " }] })],
    ["no items", "2026-12-04-example-entry.json", JSON.stringify({ title: "T", items: [] })],
    ["empty title", "2026-12-04-example-entry.json", JSON.stringify({ title: "", items: [{ type: "fix", description: "x" }] })],
  ])("rejects %s and names the file", (_n, file, text) => {
    expect(() => parseEntryFile(file, text)).toThrow(`changelog/${file}`);
  });

  it("accepts 29 February in a leap year only", () => {
    expect(() => parseEntryFile("2028-02-29-leap-day-entry.json", good)).not.toThrow();
    expect(() => parseEntryFile("2027-02-29-leap-day-entry.json", good)).toThrow();
  });
});

describe("formatEntryDate", () => {
  it("does not shift edge dates", () => {
    expect(formatEntryDate("2026-01-01")).toBe("1 January 2026");
    expect(formatEntryDate("2026-12-31")).toBe("31 December 2026");
  });
});

describe("sorting and grouping", () => {
  const mk = (iso: string, slug: string) => parseEntryFile(`${iso}-${slug}.json`, good);
  it("sorts newest first then slug A to Z, and groups by day", () => {
    const sorted = sortEntries([mk("2026-11-10", "bbb"), mk("2026-12-04", "zzz"), mk("2026-12-04", "aaa")]);
    expect(sorted.map((e) => e.id)).toEqual(["2026-12-04-aaa", "2026-12-04-zzz", "2026-11-10-bbb"]);
    const days = groupByDay(sorted);
    expect(days).toHaveLength(2);
    expect(days[0].entries).toHaveLength(2);
    expect(days[1].date).toBe("10 November 2026");
  });
});

describe("checkEntryWording", () => {
  const bad = (description: string) => checkEntryWording({ title: "Fine", items: [{ type: "fix", description }] });
  it.each([
    ["card id", "Fixed in 71f71404 today"],
    ["card word", "See card 84ded0b5"],
    ["email", "Mail nick@example.com"],
    ["absolute path", "Lives in /Users/someone/thing"],
    ["src path", "Changed src/lib/thing"],
    ["file name ts", "Edited board.ts"],
    ["file name sql", "Ran 0042.sql"],
    ["outside link", "See https://example.com/x"],
    ["PR number", "Merged PR #523"],
    ["stage", "This is stage 2 of it"],
    ["worktree", "Fixed a worktree bug"],
  ])("flags %s", (_n, text) => {
    expect(bad(text).length).toBeGreaterThan(0);
  });

  it("allows plain wording and links to our own site", () => {
    expect(bad("Cards show a short number. More at https://vibecodes.co.uk/guide")).toEqual([]);
    expect(bad("The feedback button works again")).toEqual([]);
  });

  it("also checks the title", () => {
    expect(checkEntryWording({ title: "Card 71f71404", items: [{ type: "fix", description: "ok" }] }).length).toBeGreaterThan(0);
  });
});

describe("real entry files", () => {
  const entries = loadChangelog();
  it("has at least one valid entry", () => {
    expect(entries.length).toBeGreaterThan(0);
  });
  it("has unique ids", () => {
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });
  it("has no wording problems", () => {
    for (const e of entries) expect(checkEntryWording(e), e.id).toEqual([]);
  });
});
