import { describe, it, expect } from "vitest";
import { formatCopy, escapeHtml, cutText, TELEGRAM_TEXT_LIMIT } from "./format";

const base = { projectTitle: "My <app>", senderName: "Ann & Co", senderKind: "person" as const, body: "hi <b>x</b>", ideaId: "i1" };

describe("formatCopy", () => {
  it("puts the project first, then the sender, then the text, all escaped", () => {
    const t = formatCopy(base);
    expect(t.startsWith("<b>My &lt;app&gt;</b>\n<b>Ann &amp; Co</b>\n\nhi &lt;b&gt;x&lt;/b&gt;")).toBe(true);
  });
  it("marks agents and AI sessions", () => {
    expect(formatCopy({ ...base, senderKind: "agent" })).toContain("<b>Ann &amp; Co</b> (AI agent)");
    expect(formatCopy({ ...base, senderKind: "ai_session" })).toContain("(AI session)");
  });
  it("names a proven AI session by tool and owner, escaped", () => {
    const t = formatCopy({ ...base, senderName: "Nick <Ball>", senderKind: "ai_session", sessionTool: "claude" });
    expect(t).toContain("<b>Claude · Nick's session</b> (AI)");
    expect(t).not.toContain("(AI session)");
    expect(formatCopy({ ...base, senderName: "James Hill", senderKind: "ai_session", sessionTool: "codex" })).toContain("<b>Codex · James' session</b> (AI)");
  });

  it("adds the tab name of the session that wrote it, escaped, when known", () => {
    const t = formatCopy({ ...base, senderName: "James Hill", senderKind: "ai_session", sessionTool: "codex", sessionName: "Fix <login>" });
    expect(t).toContain("<b>Codex · James' session · Fix &lt;login&gt;</b> (AI)");
    expect(formatCopy({ ...base, senderName: "James Hill", senderKind: "ai_session", sessionTool: "codex", sessionName: "  " })).toContain("<b>Codex · James' session</b> (AI)");
    // A person's message never carries a tab name.
    expect(formatCopy({ ...base, senderName: "James Hill", senderKind: "person", sessionName: "Tab" })).toContain("<b>James Hill</b>\n");
  });
  it("a session with no proven tool keeps the owner's name and (AI session)", () => {
    expect(formatCopy({ ...base, senderName: "Maya Lindqvist", senderKind: "ai_session", sessionTool: null })).toContain("<b>Maya Lindqvist</b> (AI session)");
  });
  it("cuts a long message with a link to read the rest, within Telegram's limit", () => {
    const t = formatCopy({ ...base, body: "&".repeat(4000) });
    expect(t).toContain("Read the rest on VibeCodes");
    expect(t.length).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
  });
  it("never cuts an emoji in half", () => {
    const text = "a" + "😀".repeat(5);
    const cut = cutText(text, 4); // would end inside the second emoji
    expect(cut).toBe("a😀");
    expect(cutText("ab👨\u200d👩", 4)).toBe("ab👨");
    expect(cutText("short", 60)).toBe("short");
    const long = formatCopy({ ...base, body: "x".repeat(3499) + "😀😀" });
    expect(long).not.toMatch(/[\ud800-\udbff]…/);
  });
  it("escapes", () => expect(escapeHtml("<&>")).toBe("&lt;&amp;&gt;"));
});
