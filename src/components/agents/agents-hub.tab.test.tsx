import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("./my-agents-grid", () => ({ MyAgentsGrid: () => <div>my-agents-grid</div> }));
vi.mock("./community-tab", () => ({ CommunityTab: () => <div>community-tab</div> }));
vi.mock("./create-agent-dialog", () => ({ CreateAgentDialog: () => null }));
vi.mock("./import-skill-dialog", () => ({ ImportSkillDialog: () => null }));
vi.mock("./grow-team-tip", () => ({ GrowTeamTip: () => null }));
vi.mock("./featured-teams", () => ({ FeaturedTeams: () => null }));

import { AgentsHub } from "./agents-hub";

afterEach(cleanup);

const base = {
  myBots: [],
  botStats: {},
  communityBots: [],
  userVotedBotIds: [],
  userExistingRoles: [],
  featuredTeams: [],
};

describe("AgentsHub initial tab", () => {
  it("opens the Community tab when initialTab is community (/agents?tab=community)", () => {
    render(<AgentsHub {...base} initialTab="community" />);
    expect(
      screen.getByRole("tab", { name: /community/i }).getAttribute("aria-selected")
    ).toBe("true");
  });

  it("defaults to My Agents", () => {
    render(<AgentsHub {...base} />);
    expect(
      screen.getByRole("tab", { name: /my agents/i }).getAttribute("aria-selected")
    ).toBe("true");
  });

  it("follows the address when the Agents link drops ?tab=community on this page", () => {
    const { rerender } = render(<AgentsHub {...base} initialTab="community" />);
    rerender(<AgentsHub {...base} initialTab="my-agents" />);
    expect(
      screen.getByRole("tab", { name: /my agents/i }).getAttribute("aria-selected")
    ).toBe("true");
  });
});
