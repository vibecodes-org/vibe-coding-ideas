import { describe, it, expect } from "vitest";
import { formatCopy, escapeHtml, TELEGRAM_TEXT_LIMIT } from "./format";

const base = { projectTitle: "My <app>", senderName: "Ann & Co", senderKind: "person" as const, body: "hi <b>x</b>", ideaId: "i1" };

describe("formatCopy", () => {
  it("puts the project first, then the sender, then the text, all escaped", () => {
    const t = formatCopy(base);
    expect(t.startsWith("<b>My &lt;app&gt;</b>\nAnn &amp; Co\n\nhi &lt;b&gt;x&lt;/b&gt;")).toBe(true);
  });
  it("marks agents and AI sessions", () => {
    expect(formatCopy({ ...base, senderKind: "agent" })).toContain("Ann &amp; Co (AI agent)");
    expect(formatCopy({ ...base, senderKind: "ai_session" })).toContain("(AI session)");
  });
  it("cuts a long message with a link to read the rest, within Telegram's limit", () => {
    const t = formatCopy({ ...base, body: "&".repeat(4000) });
    expect(t).toContain("Read the rest on VibeCodes");
    expect(t.length).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
  });
  it("escapes", () => expect(escapeHtml("<&>")).toBe("&lt;&amp;&gt;"));
});
