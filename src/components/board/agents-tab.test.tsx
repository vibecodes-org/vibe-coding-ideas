import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import { cappedSupabase } from "@/test/capped-supabase";
import type { IdeaAgentWithDetails } from "@/types";
import { toast } from "sonner";
import { getRoleCoverage } from "@/actions/idea-agents";

const BOT = "bot-1";
const rows = {
  // 1,045 assigned cards and 2,163 workflow steps for one agent: past the 1,000-row cap
  board_tasks: Array.from({ length: 1045 }, (_, i) => ({ id: `t${i}`, idea_id: "idea-1", assignee_id: BOT })),
  task_workflow_steps: Array.from({ length: 2163 }, (_, i) => ({
    id: `s${i}`,
    idea_id: "idea-1",
    bot_id: BOT,
    status: i < 1500 ? "completed" : "pending",
  })),
  workflow_templates: [],
};
const { client } = cappedSupabase(rows);

vi.mock("@/lib/supabase/client", () => ({ createClient: () => client }));
vi.mock("@/actions/idea-agents", () => ({
  allocateAllAgents: vi.fn(),
  removeIdeaAgent: vi.fn(),
  getRoleCoverage: vi.fn().mockResolvedValue([]),
  setManualRoleMatch: vi.fn(),
  clearManualRoleMatch: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { AgentsTab } from "./agents-tab";

describe("AgentsTab stats on a board past 1,000 rows", () => {
  it("counts every assigned card and every workflow step, not the first 1,000", async () => {
    const agent = {
      id: "ia-1",
      bot_id: BOT,
      added_by: "u1",
      bot: { id: BOT, name: "Atlas", role: "Engineer", avatar_url: null, owner: { id: "u1", full_name: "Nick" } },
    } as unknown as IdeaAgentWithDetails;

    render(
      <AgentsTab
        ideaId="idea-1"
        ideaAgentDetails={[agent]}
        userBotProfiles={[]}
        currentUserId="u1"
        isAuthor
        isTeamMember
        isReadOnly={false}
      />
    );

    expect(await screen.findByText("1045")).toBeInTheDocument(); // tasks
    expect(screen.getByText("1500")).toBeInTheDocument(); // done
    expect(screen.getByText("663")).toBeInTheDocument(); // pending
  });
});

describe("AgentsTab explainer note", () => {
  const agent = {
    id: "ia-1",
    bot_id: BOT,
    added_by: "u1",
    bot: { id: BOT, name: "Atlas", role: "Engineer", avatar_url: null, owner: { id: "u1", full_name: "Nick" } },
  } as unknown as IdeaAgentWithDetails;
  const props = {
    ideaId: "idea-1",
    userBotProfiles: [],
    currentUserId: "u1",
    isAuthor: true,
    isTeamMember: true,
    isReadOnly: false,
  };

  it("shows the note when the board has agents", async () => {
    localStorage.clear();
    render(<AgentsTab {...props} ideaAgentDetails={[agent]} />);
    expect(await screen.findByText("matched automatically")).toBeInTheDocument();
  });

  it("does not show the note in the empty state", async () => {
    localStorage.clear();
    render(<AgentsTab {...props} ideaAgentDetails={[]} />);
    await Promise.resolve();
    expect(screen.queryByText("matched automatically")).not.toBeInTheDocument();
  });
});

describe("AgentsTab Updating matches note", () => {
  const mk = (id: string, name: string, role: string) =>
    ({
      id: `ia-${id}`,
      bot_id: id,
      added_by: "u1",
      bot: { id, name, role, avatar_url: null, owner: { id: "u1", full_name: "Nick" } },
    }) as unknown as IdeaAgentWithDetails;
  const a = mk("a", "Atlas", "Engineer");
  const b = mk("b", "Pixel", "Designer");
  const props = {
    ideaId: "idea-1",
    userBotProfiles: [],
    currentUserId: "u1",
    isAuthor: true,
    isTeamMember: true,
    isReadOnly: false,
  };
  // The label is shown as the role name on the badge, so each result is distinguishable
  const cov = (label: string) => [
    { role: label, covered: true, matchedBotId: "a", matchedAgentName: "Atlas", matchedAgentRole: "Engineer", matchTier: "exact" },
  ];
  const NOTE = "Updating matches…";
  const deferred = () => {
    let resolve!: (v: ReturnType<typeof cov>) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<ReturnType<typeof cov>>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const mocked = vi.mocked(getRoleCoverage);

  it("does not show on first load", async () => {
    mocked.mockReset().mockResolvedValue(cov("Atlas") as never);
    render(<AgentsTab {...props} ideaAgentDetails={[a]} />);
    // The roles box's own heading also shows while loading; wait for the loaded panel's line.
    expect(await screen.findByText("Which of your agents handle each workflow role")).toBeInTheDocument();
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it("shows while recalculating after a team change, then shows the fresh result", async () => {
    const d = deferred();
    mocked.mockReset().mockResolvedValueOnce(cov("First") as never).mockReturnValueOnce(d.promise as never);
    const { rerender } = render(<AgentsTab {...props} ideaAgentDetails={[a]} />);
    expect(await screen.findByText("First")).toBeInTheDocument();
    rerender(<AgentsTab {...props} ideaAgentDetails={[a, b]} />);
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => d.resolve(cov("Second")));
    await waitFor(() => expect(screen.queryByText(NOTE)).not.toBeInTheDocument());
    expect(screen.getByText("Second")).toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("does not show when the page data refreshes but the team is the same", async () => {
    mocked.mockReset().mockResolvedValue(cov("Stable") as never);
    const { rerender } = render(<AgentsTab {...props} ideaAgentDetails={[a, b]} />);
    expect(await screen.findByText("Stable")).toBeInTheDocument();
    rerender(<AgentsTab {...props} ideaAgentDetails={[{ ...a }, { ...b }]} />);
    await act(async () => {});
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it("clears the note, keeps old matches and shows an error when recalculation fails", async () => {
    mocked.mockReset().mockResolvedValueOnce(cov("First") as never).mockRejectedValueOnce(new Error("boom"));
    const { rerender } = render(<AgentsTab {...props} ideaAgentDetails={[a]} />);
    expect(await screen.findByText("First")).toBeInTheDocument();
    rerender(<AgentsTab {...props} ideaAgentDetails={[a, b]} />);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't update the workflow roles"));
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    expect(screen.getByText("First")).toBeInTheDocument();
  });

  it("keeps the note until the newest result and never shows an older one after it", async () => {
    const d1 = deferred();
    const d2 = deferred();
    mocked
      .mockReset()
      .mockResolvedValueOnce(cov("First") as never)
      .mockReturnValueOnce(d1.promise as never)
      .mockReturnValueOnce(d2.promise as never);
    const c = mk("c", "Nova", "QA");
    const { rerender } = render(<AgentsTab {...props} ideaAgentDetails={[a]} />);
    expect(await screen.findByText("First")).toBeInTheDocument();
    rerender(<AgentsTab {...props} ideaAgentDetails={[a, b]} />);
    expect(await screen.findByText(NOTE)).toBeInTheDocument();
    rerender(<AgentsTab {...props} ideaAgentDetails={[a, b, c]} />);
    await act(async () => d1.resolve(cov("Older")));
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(screen.queryByText("Older")).not.toBeInTheDocument();
    await act(async () => d2.resolve(cov("Newest")));
    await waitFor(() => expect(screen.queryByText(NOTE)).not.toBeInTheDocument());
    expect(screen.getByText("Newest")).toBeInTheDocument();
  });
});

describe("AgentsTab shows the agent cards before role matching finishes (card 1174)", () => {
  const agent = {
    id: "ia-1",
    bot_id: BOT,
    added_by: "u1",
    bot: { id: BOT, name: "Atlas", role: "Engineer", avatar_url: null, owner: { id: "u1", full_name: "Nick" } },
  } as unknown as IdeaAgentWithDetails;
  const props = {
    ideaId: "idea-1",
    ideaAgentDetails: [agent],
    userBotProfiles: [],
    currentUserId: "u1",
    isAuthor: true,
    isTeamMember: true,
    isReadOnly: false,
  };
  const mocked = vi.mocked(getRoleCoverage);

  it("shows the cards and stats while role coverage is still pending, with a small loading line in the roles box", async () => {
    let resolve!: (v: never) => void;
    mocked.mockReset().mockReturnValue(new Promise((r) => (resolve = r as never)) as never);
    render(<AgentsTab {...props} />);

    expect(await screen.findByText("1045")).toBeInTheDocument();
    expect(screen.getByText("Atlas")).toBeInTheDocument();
    expect(screen.getByText("Finding matches…")).toBeInTheDocument();

    await act(async () => resolve([] as never));
    await waitFor(() => expect(screen.queryByText("Finding matches…")).not.toBeInTheDocument());
  });

  it("clears the loading line when role matching fails", async () => {
    mocked.mockReset().mockRejectedValue(new Error("boom"));
    render(<AgentsTab {...props} />);
    await waitFor(() => expect(screen.queryByText("Finding matches…")).not.toBeInTheDocument());
    expect(await screen.findByText("Atlas")).toBeInTheDocument();
  });

  it("stops the spinner and shows an error when a stats read throws", async () => {
    mocked.mockReset().mockResolvedValue([] as never);
    vi.mocked(toast.error).mockClear();
    vi.spyOn(client, "from").mockImplementationOnce(() => {
      throw new Error("db down");
    });
    render(<AgentsTab {...props} />);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't load agent activity"));
    expect(await screen.findByText("Atlas")).toBeInTheDocument();
  });
});
