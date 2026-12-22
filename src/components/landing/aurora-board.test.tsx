import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { AuroraBoard } from "./aurora-board";

function headings(container: HTMLElement) {
  return Array.from(container.querySelectorAll("h4")).map((h) => h.textContent?.trim());
}

describe("AuroraBoard counts", () => {
  it("shows the real counts it is given", () => {
    const { container } = render(
      <AuroraBoard counts={{ todo: 12, inProgress: 3, verify: 7, done: 172 }} />
    );
    expect(headings(container)).toEqual(["To Do 12", "In Progress 3", "Verify 7", "Done 172"]);
  });

  it("shows no column counts when the live read failed", () => {
    const { container } = render(<AuroraBoard counts={null} />);
    expect(headings(container)).toEqual(["To Do", "In Progress", "Verify", "Done"]);
  });

  it("shows the board buttons and both terminal sessions", () => {
    const { container } = render(<AuroraBoard counts={null} />);
    const text = container.textContent ?? "";
    expect(text).toContain("Launch Claude Code");
    expect(text).toContain("AI Generate Tasks");
    expect(text).toContain("2 running");
    expect(text).toContain("Terminal sessions survive the laptop sleeping");
    expect(text).toContain("Next-card bar");
    expect(text).toContain("Codex");
  });
});

// Card 1177: the standard workflows now have one independent check, so the
// illustration must not show the two checking steps or the old step counts.
describe("AuroraBoard workflow steps", () => {
  it("shows the three-step feature and two-step bug fix workflows", () => {
    const { container } = render(<AuroraBoard counts={null} />);
    const steps = Array.from(container.querySelectorAll('[class*="prog"]')).map(
      (p) => `${Array.from(p.children).filter((i) => i.className).length} of ${p.children.length}`
    );
    expect(steps).toEqual(["1 of 2", "0 of 2", "0 of 2", "1 of 3", "1 of 3", "2 of 3", "2 of 2"]);
    const text = container.textContent ?? "";
    expect(text).toContain("Lens is checking the code");
    expect(text).toContain("Lens took the Check step");
    expect(text).toContain("Code passed. Now trying it in a browser");
    expect(text).not.toMatch(/Code review|Sentinel/);
  });
});
