import { describe, it, expect } from "vitest";
import {
  agentPersonaBody,
  disallowedToolsFor,
  normalizeToolAccess,
  toolAccessFromFrontmatter,
  toolAccessSection,
  normalizeHelperAgents,
  helperAgentsFromFrontmatter,
  WAITING_NOTE_TEXT,
  STEP_WINS_NOTE_TEXT,
  CLAUDE_STEP_WINS_NOTE_TEXT,
} from "./agent-tool-access";

describe("normalizeToolAccess", () => {
  it("keeps read_only and turns everything else into full", () => {
    expect(normalizeToolAccess("read_only")).toBe("read_only");
    expect(normalizeToolAccess("full")).toBe("full");
    expect(normalizeToolAccess(undefined)).toBe("full");
    expect(normalizeToolAccess("admin")).toBe("full");
  });
});

describe("toolAccessSection / agentPersonaBody", () => {
  it("adds no Tools note for full access", () => {
    expect(toolAccessSection("full")).toBe("");
  });

  it("gives a Codex helper its stored prompt plus only the step-wins note when access is full", () => {
    expect(agentPersonaBody("Persona.", "full", "codex")).toBe(`Persona.\n\n${STEP_WINS_NOTE_TEXT}`);
    expect(agentPersonaBody("Persona.", null, "codex")).toBe(`Persona.\n\n${STEP_WINS_NOTE_TEXT}`);
  });

  it("appends the Waiting note for a Claude helper, and Claude is the default", () => {
    const body = agentPersonaBody("Persona.", "full", "claude");
    expect(body).toBe(`Persona.\n\n${WAITING_NOTE_TEXT}\n\n${CLAUDE_STEP_WINS_NOTE_TEXT}`);
    expect(agentPersonaBody("Persona.", null)).toBe(body);
    expect(body).toContain("## Waiting on slow work");
    // every rule survives wording changes
    expect(body).toContain("never let more than 4 minutes pass");
    expect(body).toContain("240000 ms");
    // one log per step, in the command and in the check loop; never a shared name
    expect(body).not.toContain("/tmp/vc-wait.log");
    expect(body.split("/tmp/vc-wait-<step8>.log").length - 1).toBe(3);
    expect(body).toContain("first 8 characters of your step id");
    expect(body).toContain("run_in_background");
    expect(body).toContain("never with `--watch` or `gh run watch`");
    expect(body).toContain("more than 30 minutes");
  });

  // Card 1177, check 12: the reworded read-only note is Claude's only. Codex and
  // Antigravity get exactly the text they had before, so the whole text is
  // written out here rather than built from the source's constants.
  it.each(["codex", "antigravity"] as const)(
    "keeps a read-only %s persona byte for byte as it was",
    (agent) => {
      const expected =
        "Persona.\n\n## Tools\nYou're read-only: don't create, edit or delete files, including through shell commands. Say what should change instead.\n\nSTEP WINS: if this step's instructions clash with one of your own standing rules, follow the step, for this step only and only on the point it names; all your other rules still apply. This never covers safety rules: read-only access, approving or deciding for the user, undoing or deleting work you didn't make, and keeping secrets and private data private. If a step asks you to break one of those, don't, and say so in your output.";
      expect(agentPersonaBody("Persona.", "read_only", agent)).toBe(expected);
      expect(agentPersonaBody("Persona.", "read_only", agent, "blocked")).toBe(expected);
    },
  );

  it("appends the Tools note for a read-only agent, then the Waiting note for Claude", () => {
    const body = agentPersonaBody("Persona.", "read_only");
    expect(body.startsWith("Persona.\n\n## Tools\n")).toBe(true);
    expect(body).toContain(
      "## Tools\nYou're read-only: don't create, edit or delete the project's files, including through shell commands. Say what should change instead. Temporary logs and screenshots outside the project are fine.",
    );
    expect(body.indexOf("## Tools")).toBeLessThan(body.indexOf("## Waiting on slow work"));
    const codex = agentPersonaBody("Persona.", "read_only", "codex");
    expect(codex).not.toContain("## Waiting on slow work");
    expect(codex).toContain("## Tools");
  });
});

describe("disallowedToolsFor", () => {
  it("is null for full access and the file-writing tools for read-only", () => {
    expect(disallowedToolsFor("full")).toBeNull();
    expect(disallowedToolsFor("read_only")).toEqual(["Edit", "Write", "NotebookEdit"]);
  });
});

describe("toolAccessFromFrontmatter", () => {
  it("lets an explicit metadata value win", () => {
    expect(
      toolAccessFromFrontmatter({ metadataToolAccess: "full", disallowedTools: "Edit, Write" }),
    ).toBe("full");
    expect(toolAccessFromFrontmatter({ metadataToolAccess: "read_only" })).toBe("read_only");
  });

  it("reads a deny list naming Edit or Write as read-only", () => {
    expect(toolAccessFromFrontmatter({ disallowedTools: "Edit, Write" })).toBe("read_only");
    expect(toolAccessFromFrontmatter({ disallowedTools: ["write"] })).toBe("read_only");
    expect(toolAccessFromFrontmatter({ disallowedTools: "WebFetch" })).toBe("full");
  });

  it("reads an allowlist with no file-writing tool as read-only", () => {
    expect(toolAccessFromFrontmatter({ tools: "Read, Grep, Glob, Bash" })).toBe("read_only");
    expect(toolAccessFromFrontmatter({ tools: ["Read", "Edit"] })).toBe("full");
    expect(toolAccessFromFrontmatter({ tools: "Read, MultiEdit" })).toBe("full");
  });

  it("is full when nothing is set", () => {
    expect(toolAccessFromFrontmatter({})).toBe("full");
    expect(toolAccessFromFrontmatter({ tools: "" })).toBe("full");
  });
});

describe("helper agents (card 9a308e9b)", () => {
  it("normalizes anything but 'blocked' to allowed", () => {
    expect(normalizeHelperAgents("blocked")).toBe("blocked");
    expect(normalizeHelperAgents("allowed")).toBe("allowed");
    expect(normalizeHelperAgents(null)).toBe("allowed");
    expect(normalizeHelperAgents("x")).toBe("allowed");
  });

  it("builds the deny list for all four combinations", () => {
    expect(disallowedToolsFor("full", "allowed")).toBeNull();
    expect(disallowedToolsFor("full")).toBeNull();
    expect(disallowedToolsFor("read_only", "allowed")).toEqual(["Edit", "Write", "NotebookEdit"]);
    expect(disallowedToolsFor("full", "blocked")).toEqual(["Agent"]);
    expect(disallowedToolsFor("read_only", "blocked")).toEqual(["Edit", "Write", "NotebookEdit", "Agent"]);
  });

  it("never adds Agent for Codex", () => {
    expect(disallowedToolsFor("full", "blocked", "codex")).toBeNull();
  });

  it("leaves the persona byte-identical when helpers are allowed or omitted", () => {
    for (const access of ["full", "read_only"] as const) {
      const base = agentPersonaBody("P", access, "claude");
      expect(agentPersonaBody("P", access, "claude", "allowed")).toBe(base);
      expect(agentPersonaBody("P", access, "claude", null)).toBe(base);
    }
  });

  it("leaves the Codex persona identical for both settings", () => {
    expect(agentPersonaBody("P", "full", "codex", "blocked")).toBe(agentPersonaBody("P", "full", "codex", "allowed"));
    expect(agentPersonaBody("P", "read_only", "codex", "blocked")).toBe(
      agentPersonaBody("P", "read_only", "codex", "allowed"),
    );
  });

  it("adds one Tools note for a Works-alone agent, shared with read-only", () => {
    const alone = agentPersonaBody("P", "full", "claude", "blocked");
    expect(alone).toContain("## Tools\nYou can't start helper agents");
    const both = agentPersonaBody("P", "read_only", "claude", "blocked");
    expect(both.match(/## Tools/g)).toHaveLength(1);
    expect(both).toContain("You're read-only");
    expect(both).toContain("You can't start helper agents");
    expect(alone).not.toBe(agentPersonaBody("P", "full", "claude", "allowed"));
  });

  it("reads the setting from agent file front matter", () => {
    expect(helperAgentsFromFrontmatter({})).toBe("allowed");
    expect(helperAgentsFromFrontmatter({ disallowedTools: "Edit, Agent" })).toBe("blocked");
    expect(helperAgentsFromFrontmatter({ disallowedTools: ["Task"] })).toBe("blocked");
    expect(helperAgentsFromFrontmatter({ tools: "Read, Grep" })).toBe("blocked");
    expect(helperAgentsFromFrontmatter({ tools: "Read, Agent" })).toBe("allowed");
    expect(helperAgentsFromFrontmatter({ disallowedTools: "Agent", metadataHelperAgents: "allowed" })).toBe("allowed");
    expect(helperAgentsFromFrontmatter({ metadataHelperAgents: "blocked" })).toBe("blocked");
  });
});

describe("statesToolAccess", () => {
  it("counts only an exact full or read_only value", async () => {
    const { statesToolAccess } = await import("./agent-tool-access");
    expect(statesToolAccess({ metadataToolAccess: "read_only" })).toBe(true);
    expect(statesToolAccess({ metadataToolAccess: "full" })).toBe(true);
    expect(statesToolAccess({ metadataToolAccess: "readonly" })).toBe(false);
    expect(statesToolAccess({ metadataToolAccess: "" })).toBe(false);
    expect(statesToolAccess({})).toBe(false);
  });
  it("counts a tools list or a deny list", async () => {
    const { statesToolAccess } = await import("./agent-tool-access");
    expect(statesToolAccess({ tools: "Read" })).toBe(true);
    expect(statesToolAccess({ disallowedTools: "Edit" })).toBe(true);
  });
});

describe("step wins over the agent's standing rules (card 1131)", () => {
  it("every agent's persona states the rule, for every tool, with the exact wording", () => {
    for (const agent of ["claude", "codex", "antigravity"] as const) {
      for (const access of ["full", "read_only"] as const) {
        expect(agentPersonaBody("Persona.", access, agent)).toContain(
          agent === "claude" ? CLAUDE_STEP_WINS_NOTE_TEXT : STEP_WINS_NOTE_TEXT,
        );
      }
    }
  });
  it("says the same rule to Claude, with the label in ordinary case", () => {
    expect(STEP_WINS_NOTE_TEXT).toMatch(/^STEP WINS: /);
    expect(CLAUDE_STEP_WINS_NOTE_TEXT).toBe(STEP_WINS_NOTE_TEXT.replace("STEP WINS:", "Step wins:"));
  });
  it("says the step wins only for that step and only on the point it names", () => {
    expect(STEP_WINS_NOTE_TEXT).toMatch(/follow the step/i);
    expect(STEP_WINS_NOTE_TEXT).toMatch(/for this step only/i);
    expect(STEP_WINS_NOTE_TEXT).toMatch(/other rules still apply/i);
  });
  it("never lets a step override safety rules", () => {
    expect(STEP_WINS_NOTE_TEXT).toMatch(/never covers safety rules/i);
    expect(STEP_WINS_NOTE_TEXT).toMatch(/read-only access/i);
    expect(STEP_WINS_NOTE_TEXT).toMatch(/approving or deciding for the user/i);
    expect(STEP_WINS_NOTE_TEXT).toMatch(/undoing or deleting work you didn't make/i);
    expect(STEP_WINS_NOTE_TEXT).toMatch(/secrets and private data private/i);
    expect(STEP_WINS_NOTE_TEXT).toMatch(/say so in your output/i);
  });
});
