import { describe, it, expect } from "vitest";
import {
  STATUS_CONFIG,
  COMMENT_TYPE_CONFIG,
  LABEL_COLORS,
  ACTIVITY_ACTIONS,
  DEFAULT_BOARD_COLUMNS,
  POSITION_GAP,
  SORT_OPTIONS,
  BOT_ROLE_TEMPLATES,
  ROLE_TEMPLATE_CHIPS,
  SUGGESTED_TAGS,
  defaultTierForRole,
  modelTierGloss,
  MODEL_TIER_RUNS_ON_HELPER,
  TIER_ADHERENCE_DISCLOSURE,
  tierDefaultsToCopy,
  tierMismatchSentence,
  tierResolutionLine,
  capitalizeModelName,
} from "./constants";
import { generateInstructions, parseInstructions } from "./agent-instructions";
import type { IdeaStatus, CommentType } from "@/types";

// ── STATUS_CONFIG completeness ────────────────────────────────────────

describe("STATUS_CONFIG", () => {
  const ALL_STATUSES: IdeaStatus[] = [
    "open",
    "in_progress",
    "completed",
    "archived",
  ];

  it("has an entry for every idea status", () => {
    for (const status of ALL_STATUSES) {
      expect(STATUS_CONFIG[status]).toBeDefined();
      expect(STATUS_CONFIG[status].label).toBeTruthy();
      expect(STATUS_CONFIG[status].color).toBeTruthy();
      expect(STATUS_CONFIG[status].bgColor).toBeTruthy();
    }
  });

  it("has no extra entries beyond known statuses", () => {
    expect(Object.keys(STATUS_CONFIG).sort()).toEqual(
      [...ALL_STATUSES].sort()
    );
  });
});

// ── COMMENT_TYPE_CONFIG completeness ──────────────────────────────────

describe("COMMENT_TYPE_CONFIG", () => {
  const ALL_COMMENT_TYPES: CommentType[] = [
    "comment",
    "suggestion",
    "question",
  ];

  it("has an entry for every comment type", () => {
    for (const type of ALL_COMMENT_TYPES) {
      expect(COMMENT_TYPE_CONFIG[type]).toBeDefined();
      expect(COMMENT_TYPE_CONFIG[type].label).toBeTruthy();
    }
  });

  it("has no extra entries beyond known types", () => {
    expect(Object.keys(COMMENT_TYPE_CONFIG).sort()).toEqual(
      [...ALL_COMMENT_TYPES].sort()
    );
  });
});

// ── LABEL_COLORS + validation sync ────────────────────────────────────

describe("LABEL_COLORS", () => {
  it("has at least one color", () => {
    expect(LABEL_COLORS.length).toBeGreaterThan(0);
  });

  it("each color has required fields", () => {
    for (const color of LABEL_COLORS) {
      expect(color.value).toBeTruthy();
      expect(color.label).toBeTruthy();
      expect(color.badgeClass).toBeTruthy();
      expect(color.swatchColor).toBeTruthy();
    }
  });

  it("has no duplicate color values", () => {
    const values = LABEL_COLORS.map((c) => c.value);
    expect(new Set(values).size).toBe(values.length);
  });
});

// ── ACTIVITY_ACTIONS ──────────────────────────────────────────────────

describe("ACTIVITY_ACTIONS", () => {
  it("each action has label and icon", () => {
    for (const [key, config] of Object.entries(ACTIVITY_ACTIONS)) {
      expect(config.label, `${key} missing label`).toBeTruthy();
      expect(config.icon, `${key} missing icon`).toBeTruthy();
    }
  });

  it("includes key actions used in code", () => {
    const expected = [
      "created",
      "moved",
      "assigned",
      "archived",
      "unarchived",
      "bulk_imported",
    ];
    for (const action of expected) {
      expect(ACTIVITY_ACTIONS[action]).toBeDefined();
    }
  });
});

// ── DEFAULT_BOARD_COLUMNS ─────────────────────────────────────────────

describe("DEFAULT_BOARD_COLUMNS", () => {
  it("has 6 default columns", () => {
    expect(DEFAULT_BOARD_COLUMNS).toHaveLength(6);
  });

  it("positions are ascending", () => {
    for (let i = 1; i < DEFAULT_BOARD_COLUMNS.length; i++) {
      expect(DEFAULT_BOARD_COLUMNS[i].position).toBeGreaterThan(
        DEFAULT_BOARD_COLUMNS[i - 1].position
      );
    }
  });

  it("exactly one column is marked as done", () => {
    const doneCols = DEFAULT_BOARD_COLUMNS.filter((c) => c.is_done_column);
    expect(doneCols).toHaveLength(1);
    expect(doneCols[0].title).toBe("Done");
  });

  it("positions use POSITION_GAP spacing", () => {
    for (let i = 1; i < DEFAULT_BOARD_COLUMNS.length; i++) {
      expect(DEFAULT_BOARD_COLUMNS[i].position).toBe(i * POSITION_GAP);
    }
  });
});

// ── SORT_OPTIONS ──────────────────────────────────────────────────────

describe("SORT_OPTIONS", () => {
  it("has at least one option", () => {
    expect(SORT_OPTIONS.length).toBeGreaterThan(0);
  });

  it("each option has a value and label", () => {
    for (const option of SORT_OPTIONS) {
      expect(option.value).toBeTruthy();
      expect(option.label).toBeTruthy();
    }
  });

  it("has no duplicate values", () => {
    const values = SORT_OPTIONS.map((o) => o.value);
    expect(new Set(values).size).toBe(values.length);
  });
});

// ── BOT_ROLE_TEMPLATES ───────────────────────────────────────────────

describe("BOT_ROLE_TEMPLATES", () => {
  it("has at least one template", () => {
    expect(BOT_ROLE_TEMPLATES.length).toBeGreaterThan(0);
  });

  it("each template has a role, a one line, a job and a tool setting", () => {
    for (const template of BOT_ROLE_TEMPLATES) {
      expect(template.role).toBeTruthy();
      expect(template.fields.oneLine, template.role).toBeTruthy();
      expect(template.fields.job, template.role).toBeTruthy();
      expect(["full", "read_only"]).toContain(template.toolAccess);
    }
  });

  it("no template carries old Expertise", () => {
    for (const template of BOT_ROLE_TEMPLATES) {
      expect(template.fields.leftover, template.role).toBe("");
      expect(generateInstructions(template.fields), template.role).not.toContain("Notes from the old format");
    }
  });

  it("has no duplicate roles", () => {
    const roles = BOT_ROLE_TEMPLATES.map((t) => t.role);
    expect(new Set(roles).size).toBe(roles.length);
  });

  it("offers the five platform agents in order, and Code Reviewer is the only Read-only starter", () => {
    expect(BOT_ROLE_TEMPLATES.map((t) => t.role)).toEqual([
      "Planner",
      "Full Stack Engineer",
      "Code Reviewer",
      "QA Engineer",
      "DevOps Engineer",
    ]);
    const readOnly = BOT_ROLE_TEMPLATES.filter((t) => t.toolAccess === "read_only").map((t) => t.role);
    expect(readOnly).toEqual(["Code Reviewer"]);
  });

  it("every template reads back from its generated text into the same boxes", () => {
    for (const template of BOT_ROLE_TEMPLATES) {
      const parsed = parseInstructions(generateInstructions(template.fields), template.role);
      expect(parsed?.source, template.role).toBe("new");
      expect(parsed?.fields, template.role).toEqual(template.fields);
    }
  });

  // Task 7d1ca3c1 (real incident, 7 Sep 2026): a spawned engineer subagent
  // reverted a prior step's approved, uncommitted work. The "don't destroy
  // work you didn't author" sentence is in all five starters: every one of
  // them can run git in a shared checkout.
  describe("protect-prior-work sentence", () => {
    const CODE_TOUCHING_ROLES = ["Planner", "Full Stack Engineer", "Code Reviewer", "QA Engineer", "DevOps Engineer"];
    const MARKER =
      "unexplained uncommitted changes in the working tree are someone else's intentional prior work";

    it("appends the sentence to what-not-to-do for every code-touching role", () => {
      for (const role of CODE_TOUCHING_ROLES) {
        const template = BOT_ROLE_TEMPLATES.find((t) => t.role === role);
        expect(template, `missing template for ${role}`).toBeDefined();
        expect(template!.fields.mustNot).toContain(MARKER);
        expect(template!.fields.mustNot).toContain("fail_step");
      }
    });

    it("does not add the sentence to non-code-touching roles", () => {
      for (const template of BOT_ROLE_TEMPLATES) {
        if (CODE_TOUCHING_ROLES.includes(template.role)) continue;
        expect(template.fields.mustNot, `unexpected sentence on ${template.role}`).not.toContain(MARKER);
      }
    });
  });

  // Task fedbfc19: these were ~3,000-char "textbook" prompts (SOLID, Core Web
  // Vitals, RICE…) long after the platform personas were slimmed (00149), so
  // every new agent reintroduced the bloat. The ceiling stops them regrowing.
  // 1,800 -> 1,900 in stage 3 (472d5672): the Planner covers four jobs and is
  // 1,887 characters; the other four are 1,263 to 1,706.
  describe("slim, stack-agnostic starter prompts", () => {
    const PROMPT_CEILING = 1900;

    it(`every generated starter prompt is at most ${PROMPT_CEILING} characters`, () => {
      for (const template of BOT_ROLE_TEMPLATES) {
        const prompt = generateInstructions(template.fields);
        expect(prompt.length, `${template.role} is ${prompt.length} chars`).toBeLessThanOrEqual(PROMPT_CEILING);
      }
    });

    // These seed agents on any user's project, whatever its stack — the
    // VibeCodes house stack and people don't belong in them.
    it("names no particular stack, product or person", () => {
      const STACK_SPECIFIC =
        /Next\.js|React|Supabase|shadcn|Tailwind|maybeSingle|\bRLS\b|Vercel|VibeCodes|\bNick\b/;
      for (const template of BOT_ROLE_TEMPLATES) {
        expect(generateInstructions(template.fields), template.role).not.toMatch(STACK_SPECIFIC);
      }
    });
  });
});

describe("ROLE_TEMPLATE_CHIPS", () => {
  it("is one row of the five templates, with nothing under More", () => {
    expect(ROLE_TEMPLATE_CHIPS.map((c) => c.role)).toEqual(BOT_ROLE_TEMPLATES.map((t) => t.role));
    expect(ROLE_TEMPLATE_CHIPS.every((c) => c.group === "primary")).toBe(true);
    expect(ROLE_TEMPLATE_CHIPS[0].role).toBe("Planner");
  });

  it("every chip names a real template (so clicking it always fills the boxes)", () => {
    const templateRoles = new Set(BOT_ROLE_TEMPLATES.map((t) => t.role));
    for (const chip of ROLE_TEMPLATE_CHIPS) {
      expect(templateRoles.has(chip.role), chip.role).toBe(true);
      expect(chip.icon, chip.role).toBeTruthy();
    }
  });
});

// ── SUGGESTED_TAGS ───────────────────────────────────────────────────

describe("SUGGESTED_TAGS", () => {
  it("has at least one tag", () => {
    expect(SUGGESTED_TAGS.length).toBeGreaterThan(0);
  });

  it("all tags are non-empty strings", () => {
    for (const tag of SUGGESTED_TAGS) {
      expect(typeof tag).toBe("string");
      expect(tag.trim().length).toBeGreaterThan(0);
    }
  });

  it("has no duplicate tags", () => {
    expect(new Set(SUGGESTED_TAGS).size).toBe(SUGGESTED_TAGS.length);
  });
});


// ── defaultTierForRole (P2 model tiering) ─────────────────────────────

describe("defaultTierForRole", () => {
  it("maps canonical product/analysis roles to frontier", () => {
    expect(defaultTierForRole("Product Owner")).toBe("frontier");
    expect(defaultTierForRole("Business Analyst")).toBe("frontier");
    expect(defaultTierForRole("Product Manager")).toBe("frontier");
  });

  it("maps design roles to frontier", () => {
    expect(defaultTierForRole("UX Designer")).toBe("frontier");
    expect(defaultTierForRole("UI Designer")).toBe("frontier");
  });

  it("maps build engineers to standard", () => {
    expect(defaultTierForRole("Full Stack Developer")).toBe("standard");
    expect(defaultTierForRole("Full Stack Engineer")).toBe("standard");
    expect(defaultTierForRole("Front End Engineer")).toBe("standard");
    expect(defaultTierForRole("Frontend Engineer")).toBe("standard");
    expect(defaultTierForRole("Back End Engineer")).toBe("standard");
    expect(defaultTierForRole("Backend Engineer")).toBe("standard");
  });

  // Deliberately NOT cheap. A QA step's deliverable is a trusted verdict, and the
  // cheap tier was measured fabricating findings — 4 of 4 runs on an identical audit
  // asserted a missing index that demonstrably exists, with invented timings, while
  // the frontier tier got it right. See migration 00150 / spike b471a2bd.
  it("maps QA / verification roles to standard, never cheap", () => {
    expect(defaultTierForRole("QA Engineer")).toBe("standard");
    expect(defaultTierForRole("Tester")).toBe("standard");
    expect(defaultTierForRole("QA")).toBe("standard");
    expect(defaultTierForRole("Test Automation Lead")).toBe("standard");
  });

  it("never auto-assigns the cheap tier to any role", () => {
    const roles = [
      "QA Engineer", "Tester", "QA", "Quality Assurance", "Testing Lead",
      "Product Owner", "UX Designer", "Full Stack Engineer", "Backend Engineer",
      "DevOps Engineer", "Code Reviewer", "Technical Writer", "Business Analyst",
    ];
    for (const role of roles) {
      expect(defaultTierForRole(role)).not.toBe("cheap");
    }
  });

  it("is case-insensitive and trims", () => {
    expect(defaultTierForRole("  qa engineer  ")).toBe("standard");
    expect(defaultTierForRole("ux designer")).toBe("frontier");
    expect(defaultTierForRole("FULL STACK DEVELOPER")).toBe("standard");
  });

  it("returns null for unknown / custom roles", () => {
    expect(defaultTierForRole("Wizard")).toBeNull();
    expect(defaultTierForRole("")).toBeNull();
    expect(defaultTierForRole("Community Manager")).toBeNull();
  });
});

// ── modelTierGloss (P2b Design-Review CONDITION 3 / CONDITION 4) ──────

describe("modelTierGloss", () => {
  it("falls back to the seed platform-default model name when no resolved model or live default is passed", () => {
    expect(modelTierGloss("frontier")).toBe("Runs on Opus · decisions & design");
    expect(modelTierGloss("standard")).toBe("Runs on Sonnet · most build steps");
    expect(modelTierGloss("cheap")).toBe("Runs on Haiku · mechanical steps");
  });

  it("falls back to the seed platform default for null/undefined (loading/unknown viewer map)", () => {
    expect(modelTierGloss("frontier", null)).toBe("Runs on Opus · decisions & design");
    expect(modelTierGloss("frontier", undefined)).toBe("Runs on Opus · decisions & design");
  });

  // CONDITION 3: a user mapped frontier→fable must read "Runs on Fable", never the platform default.
  it("reflects the viewer's resolved override instead of the platform default", () => {
    expect(modelTierGloss("frontier", "fable")).toBe("Runs on Fable · decisions & design");
    expect(modelTierGloss("standard", "haiku")).toBe("Runs on Haiku · most build steps");
  });

  it("prefers the live platform default over the seed constant when no override is resolved", () => {
    expect(modelTierGloss("frontier", undefined, "opus-5.5")).toBe("Runs on Opus-5.5 · decisions & design");
  });

  it("still prefers a resolved override over a live platform default", () => {
    expect(modelTierGloss("frontier", "sonnet", "opus-5.5")).toBe("Runs on Sonnet · decisions & design");
  });
});

// ── MODEL_TIER_RUNS_ON_HELPER (P2b CONDITION 4 — no "next tier up") ───

describe("MODEL_TIER_RUNS_ON_HELPER", () => {
  it("does not describe the fallback as a directional tier shift", () => {
    // A per-user override can move a tier to a smaller OR larger model, so
    // wording implying "up"/"next tier" would sometimes be false.
    expect(MODEL_TIER_RUNS_ON_HELPER.toLowerCase()).not.toContain("next tier");
    expect(MODEL_TIER_RUNS_ON_HELPER.toLowerCase()).not.toContain("tier up");
  });
});

// ── P2c tier adherence copy (Design-Review CONDITION 1) ────────────────

describe("TIER_ADHERENCE_DISCLOSURE", () => {
  it("is the canonical self-reported disclosure and never claims verification", () => {
    expect(TIER_ADHERENCE_DISCLOSURE).toContain("Self-reported");
    expect(TIER_ADHERENCE_DISCLOSURE.toLowerCase()).toContain("does not verify");
  });
});

describe("capitalizeModelName", () => {
  it("capitalizes the first letter of a raw model alias", () => {
    expect(capitalizeModelName("sonnet")).toBe("Sonnet");
    expect(capitalizeModelName("unknown")).toBe("Unknown");
  });
});

describe("tierDefaultsToCopy", () => {
  it("says '<Tier> defaults to <Model>', never 'maps to' — falls back to the seed when no live default is passed", () => {
    expect(tierDefaultsToCopy("frontier")).toBe("Frontier defaults to Opus");
    expect(tierDefaultsToCopy("standard")).toBe("Standard defaults to Sonnet");
    expect(tierDefaultsToCopy("cheap")).toBe("Cheap defaults to Haiku");
  });

  it("prefers a live platform default over the seed constant", () => {
    expect(tierDefaultsToCopy("frontier", "fable")).toBe("Frontier defaults to Fable");
  });

  it("never uses 'maps to' wording (CONDITION 1)", () => {
    for (const tier of ["frontier", "standard", "cheap"]) {
      expect(tierDefaultsToCopy(tier).toLowerCase()).not.toContain("maps to");
    }
  });
});

describe("tierMismatchSentence", () => {
  it("states the mismatch, uses 'defaults to', and includes the disclosure verbatim — falls back to the seed when no live default is passed", () => {
    const sentence = tierMismatchSentence("frontier", "sonnet");
    expect(sentence).toContain("Tier not honored");
    expect(sentence).toContain("Frontier step defaults to Opus");
    expect(sentence).toContain("reported running on Sonnet");
    expect(sentence).toContain(TIER_ADHERENCE_DISCLOSURE);
    expect(sentence.toLowerCase()).not.toContain("maps to");
    expect(sentence.toLowerCase()).not.toContain("verified");
  });

  it("names the LIVE platform default when passed, so a mismatch comment never names a stale default", () => {
    const sentence = tierMismatchSentence("frontier", "sonnet", "fable");
    expect(sentence).toContain("Frontier step defaults to Fable");
  });
});

describe("tierResolutionLine", () => {
  it("formats '<Tier> → <Claude model> (<effort>) on Claude · <codex model> (<effort>) on Codex'", () => {
    const line = tierResolutionLine(
      "frontier",
      { model: "opus", effort: "high" },
      { model: "gpt-5.1-codex", effort: "high" },
      { model: "gemini-4-neon", effort: "high" }
    );
    expect(line).toBe("Frontier → Opus (high) on Claude · gpt-5.1-codex (high) on Codex · Gemini Neon (high) on Antigravity");
  });

  it("capitalises the Claude alias but keeps the Codex model id exactly as configured (lowercase)", () => {
    const line = tierResolutionLine(
      "standard",
      { model: "sonnet", effort: "medium" },
      { model: "gpt-5.1-codex-mini", effort: "medium" },
      { model: "gemini-helium", effort: "medium" }
    );
    expect(line).toContain("Sonnet (medium) on Claude");
    expect(line).toContain("gpt-5.1-codex-mini (medium) on Codex");
  });

  it("uses the tier's human label, not the raw stored value", () => {
    const line = tierResolutionLine(
      "cheap",
      { model: "haiku", effort: "low" },
      { model: "gpt-5.1-codex-mini", effort: "low" },
      { model: "gemini-4-hydrogen", effort: "low" }
    );
    expect(line.startsWith("Cheap →")).toBe(true);
  });
});

describe("tierMismatchSentence for Antigravity", () => {
  it("states what Antigravity's records show, by model name", () => {
    expect(tierMismatchSentence("frontier", "gemini-4-hydrogen-low", "gemini-4-neon", "antigravity")).toBe(
      "Tier not honored — this Frontier step defaults to Gemini Neon, but Antigravity's records show it ran on Gemini Hydrogen."
    );
  });

  it("names the effort when only the effort is wrong", () => {
    expect(tierMismatchSentence("frontier", "gemini-4-neon-low", "gemini-4-neon", "antigravity")).toContain(
      "records show it ran on Gemini Neon (Low)."
    );
  });

  it("explains a session started on a Claude model", () => {
    expect(tierMismatchSentence("frontier", "claude-opus-5-5-high", "gemini-4-neon", "antigravity")).toBe(
      "Tier not honored — this Frontier step defaults to Gemini Neon, but this session was started on a Claude model, and Antigravity can't use your tiers from one."
    );
  });

  it("keeps the disclosure when the name is only what the orchestrator said", () => {
    const sentence = tierMismatchSentence("cheap", "gemini-helium", "gemini-4-hydrogen", "antigravity");
    expect(sentence).toContain("orchestrator reported running on Gemini Helium");
    expect(sentence).toContain(TIER_ADHERENCE_DISCLOSURE);
  });
});
