import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { StepRunnerLine } from "./step-runner-line";

const switchBoardTab = vi.fn();
vi.mock("@/lib/board-tab-nav", () => ({ switchBoardTab: (tab: string) => switchBoardTab(tab) }));

const planner = { botId: "b1", name: "Planner", role: "Planner" };

describe("StepRunnerLine", () => {
  it("names the agent, links to its page and lists its skills", () => {
    render(<StepRunnerLine runner={planner} skillNames={["checking-pages-in-a-browser"]} coverageKnown />);
    expect(screen.getByText("Runs here:")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Planner" }).getAttribute("href")).toBe("/agents/b1");
    expect(screen.getByText("checking-pages-in-a-browser")).toBeTruthy();
  });

  it("says 'no skills' for an agent without any", () => {
    render(<StepRunnerLine runner={{ botId: "b2", name: "Atlas", role: "Full Stack Engineer" }} skillNames={[]} coverageKnown />);
    expect(screen.getByText("no skills")).toBeTruthy();
  });

  it("shows no skills part at all while the skills are not known yet", () => {
    render(<StepRunnerLine runner={planner} coverageKnown />);
    expect(screen.getByRole("link", { name: "Planner" })).toBeTruthy();
    expect(screen.queryByText("no skills")).toBeNull();
  });

  it("warns when no agent matches the role, with a way to add one", () => {
    const onRowClick = vi.fn();
    render(
      <div onClick={onRowClick}>
        <StepRunnerLine runner={null} coverageKnown />
      </div>
    );
    expect(screen.getByText(/No agent on this board yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add one on the AI Team tab" }));
    expect(switchBoardTab).toHaveBeenCalledWith("agents");
    // The step row behind it must not open its editor too.
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("renders nothing when coverage isn't known", () => {
    const { container } = render(<StepRunnerLine runner={null} coverageKnown={false} />);
    expect(container.innerHTML).toBe("");
  });
});
