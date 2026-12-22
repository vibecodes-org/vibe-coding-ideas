import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { AgentRelay } from "./agent-relay";
import { TeamSection } from "./team-section";
import { LaunchSection } from "./launch-section";

// Card 1177: one agent checks a change, reading the code and then trying it.
describe("front page: one check, not two", () => {
  it("shows a three-stop relay where Lens checks and tries the work", () => {
    const { container, getAllByRole } = render(<AgentRelay />);
    expect(getAllByRole("listitem")).toHaveLength(3);
    const text = container.textContent ?? "";
    expect(text).toContain("One card. Three agents.");
    expect(text).toContain("Reads the code, then tries it in a browser");
    expect(text).not.toContain("Sentinel");
  });

  it("shows the bug fix example as two steps and keeps the whole agent library", () => {
    const { container } = render(<TeamSection />);
    const text = container.textContent ?? "";
    expect(text).toContain("Find the cause and fix it");
    expect(text).toContain("Check it, try it and sum up");
    expect(text).not.toMatch(/Review the code|Test it and sum up/);
    expect(text).toContain("Sentinel"); // still in the agent library
  });

  it("names the check step in the launch example", () => {
    const { container } = render(<LaunchSection />);
    const text = container.textContent ?? "";
    expect(text).toContain("Took the Check step");
    expect(text).toContain("Code passed. Now trying it in a browser");
    expect(text).not.toMatch(/Code review\b|Over to Sentinel/);
  });
});
