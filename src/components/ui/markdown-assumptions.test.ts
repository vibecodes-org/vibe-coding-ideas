import { describe, it, expect } from "vitest";
import { isAssumptionsNote } from "./markdown";

const quote = (text: string) => ({
  type: "element",
  children: [{ type: "element", children: [{ type: "element", children: [{ type: "text", value: text }] }] }],
});

describe("isAssumptionsNote", () => {
  it("spots the What I assumed note", () => {
    expect(isAssumptionsNote(quote("What I assumed (you didn't say who it's for, so I guessed):"))).toBe(true);
  });
  it("leaves ordinary quotes alone", () => {
    expect(isAssumptionsNote(quote("Just a quote"))).toBe(false);
    expect(isAssumptionsNote(undefined)).toBe(false);
  });
});

describe("Markdown shows the note as the amber box", () => {
  it("renders the quote block as a box, not an italic quote", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { Markdown } = await import("./markdown");
    const { formatAssumptionsNote } = await import("@/lib/onboarding-answers");
    const text = `${formatAssumptionsNote(["whoFor"], { whoFor: "Gig fans" })}\n\nInit`;
    const html = renderToStaticMarkup(createElement(Markdown, null, text));
    expect(html).toContain("border-amber-400/35");
    expect(html).not.toContain("<blockquote");
    expect(html).toContain("What I assumed</strong>");
    expect(html).toContain("Gig fans</li>");
  });
});
