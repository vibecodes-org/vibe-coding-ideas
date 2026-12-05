import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { AgentDirectoryBrowser } from "./agent-directory-browser";
import type { AgentDirectoryIndexEntry } from "@/lib/agent-directory";

const fetchAgentDirectory = vi.fn();
const getDirectoryAgent = vi.fn();
vi.mock("@/actions/bots", () => ({
  fetchAgentDirectory: () => fetchAgentDirectory(),
  getDirectoryAgent: (key: string) => getDirectoryAgent(key),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/components/ui/markdown", () => ({
  Markdown: ({ children }: { children: string }) => <div>{children}</div>,
}));

function e(
  name: string,
  displayName: string,
  provider: string,
  category: AgentDirectoryIndexEntry["category"]
): AgentDirectoryIndexEntry {
  return {
    key: `${provider}:${name}`,
    name,
    displayName,
    description: `${displayName} description`,
    category,
    provider,
    sourceUrl: `https://github.com/x/y/blob/main/${name}.md`,
  };
}

const ENTRIES = [
  e("code-reviewer", "Code Reviewer", "VoltAgent", "Quality & Security"),
  e("qa-expert", "QA Expert", "VoltAgent", "Quality & Security"),
  e("python-pro", "Python Pro", "VoltAgent", "Languages"),
  e("team-lead", "Team Lead", "wshobson", "Orchestration"),
];

describe("AgentDirectoryBrowser", () => {
  beforeEach(() => {
    fetchAgentDirectory.mockReset();
    getDirectoryAgent.mockReset();
    fetchAgentDirectory.mockResolvedValue({ entries: ENTRIES, unavailable: false });
  });

  it("filters by collection and category", async () => {
    render(<AgentDirectoryBrowser existingAgentNames={[]} onPick={vi.fn()} />);
    await screen.findByText("Code Reviewer");

    fireEvent.click(screen.getByRole("button", { name: "wshobson" }));
    expect(screen.getByText("Team Lead")).toBeInTheDocument();
    expect(screen.queryByText("Code Reviewer")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "VoltAgent" }));
    fireEvent.click(screen.getByRole("button", { name: "Quality & Security" }));
    expect(screen.getByText("Code Reviewer")).toBeInTheDocument();
    expect(screen.getByText("QA Expert")).toBeInTheDocument();
    expect(screen.queryByText("Python Pro")).not.toBeInTheDocument();
  });

  it("searches name and description", async () => {
    render(<AgentDirectoryBrowser existingAgentNames={[]} onPick={vi.fn()} />);
    await screen.findByText("Code Reviewer");
    fireEvent.change(screen.getByLabelText("Search agents"), { target: { value: "python" } });
    expect(screen.getByText("Python Pro")).toBeInTheDocument();
    expect(screen.queryByText("QA Expert")).not.toBeInTheDocument();
  });

  it("shows 'On your team' instead of Import for an agent you already have, ignoring case", async () => {
    render(<AgentDirectoryBrowser existingAgentNames={["code reviewer"]} onPick={vi.fn()} />);
    await screen.findByText("Code Reviewer");
    expect(screen.getAllByText("On your team")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Import" })).toHaveLength(3);
  });

  it("fetches the agent and hands it on when Import is pressed on a card", async () => {
    const parsed = { name: "qa-expert", description: "d", metadata: {}, body: "b" };
    getDirectoryAgent.mockResolvedValue(parsed);
    const onPick = vi.fn();
    render(<AgentDirectoryBrowser existingAgentNames={[]} onPick={onPick} />);
    await screen.findByText("QA Expert");
    const card = screen.getByText("QA Expert").closest("div.cursor-pointer") as HTMLElement;
    fireEvent.click(card.querySelector("button") as HTMLButtonElement);
    await waitFor(() => expect(onPick).toHaveBeenCalledWith(parsed, "VoltAgent"));
    expect(getDirectoryAgent).toHaveBeenCalledWith("VoltAgent:qa-expert");
  });

  it("opens a detail view with the instructions behind a Show button", async () => {
    getDirectoryAgent.mockResolvedValue({ name: "team-lead", description: "d", metadata: {}, body: "Full instructions text" });
    render(<AgentDirectoryBrowser existingAgentNames={[]} onPick={vi.fn()} />);
    fireEvent.click(await screen.findByText("Team Lead"));
    await screen.findByText("What this agent does");
    expect(screen.getByRole("link", { name: /View on GitHub/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: /Agent Instructions/ })).not.toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: /Agent Instructions/ }));
    expect(screen.getByText("Full instructions text")).toBeInTheDocument();
  });

  it("shows the can't-reach message, with no stand-in agents, when nothing loaded", async () => {
    fetchAgentDirectory.mockResolvedValue({ entries: [], unavailable: true });
    render(<AgentDirectoryBrowser existingAgentNames={[]} onPick={vi.fn()} />);
    expect(await screen.findByText(/Couldn.t reach the agent collections on GitHub/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Import" })).not.toBeInTheDocument();
  });

  it("shows a different message when the request itself fails", async () => {
    fetchAgentDirectory.mockRejectedValue(new Error("boom"));
    render(<AgentDirectoryBrowser existingAgentNames={[]} onPick={vi.fn()} />);
    expect(await screen.findByText(/Couldn.t load the agent directory/)).toBeInTheDocument();
  });
});
