// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// Pins migration 00236 (leaner platform workflows, board card 1177): at most one
// independent check per workflow, and no wording left that points at the steps
// and the hand-back route it removed.

interface Step {
  role: string;
  title: string;
  model_tier: string;
  effort?: string;
  description: string;
  deliverables: string[];
  requires_approval: boolean;
}

const migration = readFileSync(path.join(__dirname, "../../supabase/migrations/00236_lean_workflows.sql"), "utf8");

const updates = [
  ...migration.matchAll(
    /UPDATE public\.workflow_library_templates\s+SET steps = \$tpl\$([\s\S]*?)\$tpl\$::jsonb,\s+description = \$tpl\$([\s\S]*?)\$tpl\$,\s+updated_at = now\(\)\s+WHERE name = \$tpl\$([\s\S]*?)\$tpl\$;/g
  ),
].map((m) => ({ steps: JSON.parse(m[1]) as Step[], description: m[2], name: m[3] }));

const byName = (name: string) => updates.find((u) => u.name === name)!;
const textOf = (s: Step) => [s.title, s.description, ...s.deliverables].join("\n");

const PLAN = ["Planner", "frontier", true];
const BUILD = ["Full Stack Engineer", "standard", false];
const CHECK = ["Code Reviewer", "frontier", true];
const FEATURE = [PLAN, BUILD, CHECK];
const BUG = [["Full Stack Engineer", "frontier", false], CHECK];
const SPIKE = [PLAN, ["Planner", "cheap", false]];
const QA_GATE = ["QA Engineer", "standard", true];

const EXPECTED: Record<string, unknown[]> = {
  "AI / ML Feature": FEATURE,
  "API / Backend Feature": FEATURE,
  "Bug Fix": BUG,
  "Design System Component": FEATURE,
  "Enemy AI Behaviour": FEATURE,
  "Feature Development": FEATURE,
  "Game Bug Fix": BUG,
  "Game Feature / Mechanic": FEATURE,
  "Game Technical Spike": SPIKE,
  "Infrastructure Change": [PLAN, ["DevOps Engineer", "standard", false]],
  "Landing Page": [PLAN, BUILD, QA_GATE],
  "Level / Content": [PLAN, BUILD, QA_GATE],
  "Milestone Gate": [["Planner", "frontier", false], BUILD, ["QA Engineer", "frontier", true]],
  "Mobile App Feature": FEATURE,
  "Technical Spike": SPIKE,
  "Web Application Feature": FEATURE,
};

describe("migration 00236: leaner platform workflows (card 1177)", () => {
  it("updates exactly the sixteen changed library workflows, once each", () => {
    expect(updates.map((u) => u.name).sort()).toEqual(Object.keys(EXPECTED).sort());
    expect(migration.match(/UPDATE public\.workflow_library_templates/g)).toHaveLength(updates.length);
  });

  it.each(Object.keys(EXPECTED))("%s: roles, model levels and approvals", (name) => {
    expect(byName(name).steps.map((s) => [s.role, s.model_tier, s.requires_approval])).toEqual(EXPECTED[name]);
  });

  it("starts a bug fix at high effort on the top model, and sets effort nowhere else", () => {
    for (const u of updates) {
      for (const s of u.steps) {
        const bugFix = (u.name === "Bug Fix" || u.name === "Game Bug Fix") && s.title === "Investigate and fix";
        expect(s.effort, `${u.name} / ${s.title}`).toBe(bugFix ? "high" : undefined);
      }
    }
  });

  it("no step still points at a removed step, the old escalation route or an action count", () => {
    for (const u of updates) {
      for (const s of u.steps) {
        expect(`${textOf(s)}\n${u.description}`, `${u.name} / ${s.title}`).not.toMatch(
          /ESCALATE|\bactions\b|\btest step\b|\bverify step\b|Test and release summary|Verify and release summary|Investigate and plan the fix/i
        );
      }
    }
  });

  it("keeps a way to send work back from every check", () => {
    for (const u of updates) {
      const check = u.steps.find((s) => s.role === "Code Reviewer");
      if (check) expect(check.description, u.name).toContain("fail_step");
    }
  });

  it("asks a live change 'Working as planned?' and keeps release wording only where approval comes first", () => {
    const releasedFirst = [
      "AI / ML Feature",
      "API / Backend Feature",
      "Bug Fix",
      "Design System Component",
      "Feature Development",
      "Mobile App Feature",
      "Web Application Feature",
    ];
    for (const u of updates) {
      const check = u.steps.find((s) => s.role === "Code Reviewer");
      if (!check) continue;
      const live = releasedFirst.includes(u.name);
      expect(check.title === "Check and release summary", u.name).toBe(live);
      expect(check.description.includes("Working as planned?"), u.name).toBe(live);
      expect(check.description.includes("The finished work is approved from this step."), u.name).toBe(live);
    }
  });

  it("names no person, machine or site, so it reads right for any account", () => {
    for (const u of updates) {
      expect(`${u.description}\n${u.steps.map(textOf).join("\n")}`, u.name).not.toMatch(/\bNick\b|\bMac\b|VibeCodes/);
    }
  });

  it("every step has a description and at least one deliverable", () => {
    for (const u of updates) {
      for (const s of u.steps) {
        expect(s.description.length, `${u.name} / ${s.title}`).toBeGreaterThan(0);
        expect(s.deliverables.length, `${u.name} / ${s.title}`).toBeGreaterThan(0);
      }
    }
  });

  it("stops if any row is missing instead of updating part of the set", () => {
    expect(migration).toContain(`IF workflows <> ${Object.keys(EXPECTED).length} OR agents <> 4 THEN`);
    expect(migration.trim().endsWith("COMMIT;")).toBe(true);
  });
});
