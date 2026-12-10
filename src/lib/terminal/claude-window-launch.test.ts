import { describe, it, expect } from "vitest";
import { buildClaudeWindowLink } from "./claude-window-launch";

const state = { mode: "existing", path: "/Users/nick/proj" } as const;

function decoded(r: ReturnType<typeof buildClaudeWindowLink>): string {
  if (!r.ok) throw new Error("expected a link");
  return decodeURIComponent(r.url.replace(/\+/g, " "));
}

describe("buildClaudeWindowLink", () => {
  it("builds a claude-cli link with the prompt, folder and repo", () => {
    const r = buildClaudeWindowLink({
      ideaId: "idea-1",
      ideaTitle: "My Idea",
      ideaGithubUrl: "https://github.com/acme/widgets",
      state,
      cwd: "/Users/nick/proj",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.url.startsWith("claude-cli://")).toBe(true);
    const text = decoded(r);
    expect(text).toContain("cwd=/Users/nick/proj");
    expect(text).toContain("repo=");
    expect(text).toContain("idea-1");
  });

  it("names the card number and id when launched for a card", () => {
    const r = buildClaudeWindowLink({
      ideaId: "idea-1",
      ideaTitle: "My Idea",
      ideaGithubUrl: null,
      state,
      cwd: "/Users/nick/proj",
      task: { id: "task-9", title: "#42 Do the thing", number: 42 },
    });
    const text = decoded(r);
    expect(text).toContain("task-9");
    expect(text).toContain("#42");
  });

  it("carries the shared-folder advisory the claude-cli link relies on", () => {
    const withAdvisory = decoded(
      buildClaudeWindowLink({ ideaId: "i", ideaTitle: "T", ideaGithubUrl: null, state, cwd: "/Users/nick/proj" }),
    );
    expect(withAdvisory.toLowerCase()).toMatch(/worktree|another session|shared/);
  });

  it("never returns an over-long link", () => {
    const longPath = "/Users/nick/" + "x".repeat(9000);
    const r = buildClaudeWindowLink({
      ideaId: "i",
      ideaTitle: "T",
      ideaGithubUrl: null,
      state: { mode: "existing", path: longPath },
      cwd: longPath,
    });
    if (r.ok) expect(r.url.length).toBeLessThanOrEqual(1900);
  });
});
