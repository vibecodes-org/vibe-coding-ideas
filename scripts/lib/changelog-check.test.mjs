// @vitest-environment node
import { describe, it, expect } from "vitest";
import { evaluateChangelogCheck, parseNameStatus, staleEntryDates } from "./changelog-check.mjs";

const f = (path, status = "M") => ({ status, path });
const ENTRY = "src/data/changelog/2026-12-04-example-entry.json";

describe("evaluateChangelogCheck", () => {
  it("passes when only non-shipping files changed", () => {
    const r = evaluateChangelogCheck({
      changedFiles: [f("docs/x.html"), f("README.md"), f("e2e/a.spec.ts"), f("src/lib/a.test.ts"), f(".github/workflows/ci.yml")],
      prBody: "",
    });
    expect(r.ok).toBe(true);
  });
  it("fails when a shipping file changed with no entry", () => {
    const r = evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx")], prBody: "" });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("src/data/changelog/");
  });
  it("passes with an added entry", () => {
    expect(evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx"), f(ENTRY, "A")], prBody: "" }).ok).toBe(true);
  });
  it("passes with an edited entry", () => {
    expect(evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx"), f(ENTRY, "M")], prBody: "" }).ok).toBe(true);
  });
  it("does not count a deleted entry", () => {
    expect(evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx"), f(ENTRY, "D")], prBody: "" }).ok).toBe(false);
  });
  it("fails for an entry with a wrong file name", () => {
    const r = evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx"), f("src/data/changelog/oops.json", "A")], prBody: "" });
    expect(r.ok).toBe(false);
  });
  it("fails for a bare 'Changelog: none'", () => {
    expect(evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx")], prBody: "Changelog: none" }).ok).toBe(false);
    expect(evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx")], prBody: "Changelog: none -" }).ok).toBe(false);
  });
  it("passes for 'Changelog: none - reason'", () => {
    const body = "## Summary\n\nChangelog: none - internal tidy-up\n";
    expect(evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx")], prBody: body }).ok).toBe(true);
  });
  it("ignores the instruction comment in the pull request template", () => {
    const body = "<!-- Add an entry, or write: Changelog: none - <reason> -->";
    expect(evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx")], prBody: body }).ok).toBe(false);
  });
  it("handles a missing description", () => {
    expect(evaluateChangelogCheck({ changedFiles: [f("src/app/page.tsx")], prBody: undefined }).ok).toBe(false);
  });
});

describe("parseNameStatus", () => {
  it("reads adds, modifies and renames", () => {
    expect(parseNameStatus("A\ta.ts\nM\tb.ts\nR100\told.ts\tnew.ts\n")).toEqual([
      { status: "A", path: "a.ts" },
      { status: "M", path: "b.ts" },
      { status: "D", path: "old.ts" },
      { status: "A", path: "new.ts" },
    ]);
  });
});

describe("staleEntryDates", () => {
  it("flags an entry dated more than 2 days from today", () => {
    expect(staleEntryDates([f(ENTRY, "A")], "2026-12-10")).toHaveLength(1);
    expect(staleEntryDates([f(ENTRY, "A")], "2026-12-05")).toHaveLength(0);
  });
});
