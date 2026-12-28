import { describe, it, expect } from "vitest";
import { AGENT_LABEL, CODEX_SIGNIN_HINT, agentSessionTitle, resumeConfirmLine, agentDedupeToast, hiddenRunningLine } from "./agent-copy";

describe("AGENT_LABEL", () => {
  it("names both agents exactly per the copy sheet (design §10)", () => {
    expect(AGENT_LABEL.claude).toBe("Claude Code");
    expect(AGENT_LABEL.codex).toBe("Codex");
  });
});

describe("CODEX_SIGNIN_HINT", () => {
  it("says which account Codex signs in with", () => {
    expect(CODEX_SIGNIN_HINT).toMatch(/ChatGPT/);
  });
});

describe("agentSessionTitle (card 1187)", () => {
  it("says the same thing about each agent", () => {
    expect(agentSessionTitle("claude")).toBe(
      "This session runs Claude Code. The model follows your Model Tiers for each workflow step; permissions are Claude Code's own settings.",
    );
    expect(agentSessionTitle("codex")).toBe(
      "This session runs Codex (OpenAI). The model and reasoning effort follow your Model Tiers for each workflow step; permissions are Codex's own settings.",
    );
    expect(agentSessionTitle("antigravity")).toBe(
      "This session runs Antigravity (Google). The model and reasoning effort follow your Model Tiers for each workflow step; permissions are Antigravity's own settings.",
    );
  });
});

describe("resumeConfirmLine", () => {
  const folder = "/Users/nick/projects/widgets";

  it("names Codex explicitly for a codex row", () => {
    expect(resumeConfirmLine("codex", folder)).toContain("Codex conversation");
    expect(resumeConfirmLine("codex", folder)).toContain(folder);
  });

  it("keeps the legacy agent-less wording for claude (byte-identical to before Codex existed)", () => {
    const line = resumeConfirmLine("claude", folder);
    expect(line).toBe(`Starts a new terminal that picks up the most recent conversation in ${folder}.`);
    expect(line).not.toContain("Codex");
  });
});

describe("agentDedupeToast", () => {
  it("names whichever agent the EXISTING tab runs", () => {
    expect(agentDedupeToast("codex")).toBe("This task already has a Codex terminal — switched to it.");
    expect(agentDedupeToast("claude")).toBe("This task already has a Claude Code terminal — switched to it.");
  });
});

describe("hiddenRunningLine", () => {
  it("uses plural wording for several sessions", () => {
    expect(hiddenRunningLine("claude", 3)).toEqual({
      before: "3 Claude Code sessions running — ",
      link: "switch to Claude Code",
      after: " to see them.",
    });
  });
  it("uses singular wording for one session", () => {
    expect(hiddenRunningLine("codex", 1)).toEqual({
      before: "1 Codex session running — ",
      link: "switch to Codex",
      after: " to see it.",
    });
  });
});
