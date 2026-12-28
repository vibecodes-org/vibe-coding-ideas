import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

let address = "";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(address),
  usePathname: () => "/ideas/idea-1/board",
}));
vi.mock("./workflows-tab", () => ({ WorkflowsTab: () => <div>workflows</div> }));
vi.mock("./agents-tab", () => ({ AgentsTab: () => <div>agents</div> }));
vi.mock("@/components/kits/kit-summary-strip", () => ({ KitSummaryStrip: () => null }));
vi.mock("@/components/shared/help-link", () => ({ HelpLink: () => null }));

import { BoardPageTabs } from "./board-page-tabs";

const tabs = () => (
  <BoardPageTabs
    ideaId="idea-1"
    boardLabels={[]}
    isReadOnly={false}
    ideaAgentDetails={[]}
    userBotProfiles={[]}
    currentUserId="u1"
    isAuthor
    isTeamMember
  >
    <div>board</div>
  </BoardPageTabs>
);
const selected = () => screen.getByRole("tab", { selected: true }).textContent;

afterEach(cleanup);

describe("BoardPageTabs and the address", () => {
  it("shows the board when an address that names it arrives (this board chosen in search)", () => {
    address = "tab=workflows";
    const { rerender } = render(tabs());
    expect(selected()).toBe("Workflows");
    address = "tab=board&open=1";
    rerender(tabs());
    expect(selected()).toBe("Board");
  });

  it("does so again after a tab click, and after a card was opened in between", () => {
    address = "";
    const { rerender } = render(tabs());
    fireEvent.mouseDown(screen.getByRole("tab", { name: "AI Team" }), { button: 0 });
    address = "taskId=c1&open=1"; // a card opens over the tab, which stays
    rerender(tabs());
    expect(selected()).toBe("AI Team");
    address = "tab=board&open=2";
    rerender(tabs());
    expect(selected()).toBe("Board");
  });
});
