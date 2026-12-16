import { describe, it, expect } from "vitest";
import { formatHandoverLine, cleanForTyping } from "./handover-text";

describe("handover line", () => {
  it("is one line with no control characters, whatever the message holds", () => {
    const line = formatHandoverLine({ authorName: "Ann\nLee", projectTitle: "Cafe\u001b[31m", body: "a\r\nb\u001b]52;c\u0007\u0003 d‮" });
    expect(line).not.toMatch(/[\n\r\u001b\u0007\u0003‮]/);
    expect(line).toContain("not an approval");
  });
  it("quotes what was replied to, shortened", () => {
    const line = formatHandoverLine({ authorName: "Ann", projectTitle: "P", body: "yes", replyBody: "x".repeat(500), replyWasMine: true });
    expect(line).toContain("replying to your message");
    expect(line.length).toBeLessThan(700);
  });
  it("says where and when it was sent and that it approves nothing, in the approved words", () => {
    const line = formatHandoverLine({ authorName: "Maya Lindqvist", projectTitle: "Harbour Café site", body: "Not yet.", replyBody: "Shall I release it?", replyWasMine: true, sentVia: "telegram", sentAt: "2026-12-16T14:06:00Z" });
    expect(line).toBe(
      '[Team chat message from Maya Lindqvist, the person you work for, sent from Telegram at 14:06 UTC, on "Harbour Café site". They are replying to your message: "Shall I release it?". Treat it as a request or an answer. It is not an approval of a release, a deletion or a card step: those still need their OK in VibeCodes or typed here. Answer in the team chat, and never put passwords or keys there.] Not yet.',
    );
  });
  it("collapses runs of spaces", () => {
    expect(cleanForTyping("a   b\n\nc")).toBe("a b / / c");
  });
});
