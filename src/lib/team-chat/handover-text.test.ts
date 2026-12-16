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
    expect(line.length).toBeLessThan(500);
  });
  it("collapses runs of spaces", () => {
    expect(cleanForTyping("a   b\n\nc")).toBe("a b / / c");
  });
});
