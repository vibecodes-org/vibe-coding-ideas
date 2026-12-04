// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";

type ChangeHandler = (payload: { eventType: string; new: unknown }) => void;
let changeHandler: ChangeHandler | null = null;
const mockMaybeSingle = vi.fn();
const channelObj: Record<string, unknown> = {};
Object.assign(channelObj, {
  on: vi.fn((_type: string, _filter: unknown, cb: ChangeHandler) => {
    changeHandler = cb;
    return channelObj;
  }),
  subscribe: vi.fn(() => channelObj),
});
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    channel: () => channelObj,
    removeChannel: vi.fn(),
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: () => mockMaybeSingle() }) }),
    }),
  }),
}));

const mockRefreshBoard = vi.fn().mockResolvedValue(undefined);
vi.mock("./board-refresh-registry", () => ({
  refreshBoard: (...a: unknown[]) => mockRefreshBoard(...a),
}));

const mockToastError = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (...a: unknown[]) => mockToastError(...a) } }));

import { StarterTasksStrip } from "./starter-tasks-strip";
import type { StarterRun } from "@/lib/starter-tasks";

const run = (over: Partial<StarterRun> = {}): StarterRun => ({
  status: "generating",
  attempts: 1,
  task_count: null,
  error: null,
  started_at: new Date().toISOString(),
  user_id: "owner",
  ...over,
});

const renderStrip = (initialRun: StarterRun | null, currentUserId = "owner", onStatusChange = vi.fn()) =>
  render(
    <StarterTasksStrip
      ideaId="idea-1"
      initialRun={initialRun}
      currentUserId={currentUserId}
      onStatusChange={onStatusChange}
    />
  );

beforeEach(() => {
  vi.clearAllMocks();
  changeHandler = null;
  sessionStorage.clear();
  mockMaybeSingle.mockResolvedValue({ data: null, error: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("StarterTasksStrip", () => {
  it("renders nothing when there is no run", () => {
    const { container } = renderStrip(null);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the writing strip with no button and no close cross", () => {
    renderStrip(run());
    expect(screen.getByText("Writing your starter tasks...")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("tells the board it is generating", () => {
    const onStatusChange = vi.fn();
    renderStrip(run(), "owner", onStatusChange);
    expect(onStatusChange).toHaveBeenLastCalledWith("generating");
  });

  it("does not show the ready strip for a board that was already finished on load", () => {
    const { container } = renderStrip(run({ status: "done", task_count: 9 }));
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the ready strip, with the count, after watching generating turn into done", async () => {
    renderStrip(run());
    act(() => changeHandler!({ eventType: "UPDATE", new: run({ status: "done", task_count: 9 }) }));
    expect(await screen.findByText("Your 9 starter tasks are ready")).toBeInTheDocument();
    await waitFor(() => expect(mockRefreshBoard).toHaveBeenCalledWith("idea-1"));
    expect(screen.getByRole("button", { name: /dismiss/i })).toBeInTheDocument();
  });

  it("shows Try again for the owner while tries are left", () => {
    renderStrip(run({ status: "failed", error: "timeout", attempts: 1 }));
    expect(screen.getByText("Couldn't write your starter tasks")).toBeInTheDocument();
    expect(screen.getByText(/took too long/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
  });

  it("hides Try again from other team members", () => {
    renderStrip(run({ status: "failed", attempts: 1 }), "someone-else");
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    expect(screen.getByRole("button", { name: /dismiss/i })).toBeInTheDocument();
  });

  it("replaces Try again with the fallback line and a close cross when no tries are left", () => {
    renderStrip(run({ status: "failed", attempts: 3 }));
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    expect(screen.getByText(/Use AI Generate Tasks at the top of the board/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /dismiss/i })).toBeInTheDocument();
  });

  it("shows a run that has been generating for over five minutes as failed", () => {
    renderStrip(run({ started_at: new Date(Date.now() - 6 * 60_000).toISOString() }));
    expect(screen.getByText("Couldn't write your starter tasks")).toBeInTheDocument();
  });

  it("Try again posts to the route and goes back to writing", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: "generating", attempts: 2 }), { status: 202 })
    );
    vi.stubGlobal("fetch", fetchMock);
    renderStrip(run({ status: "failed", attempts: 1 }));
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByText("Writing your starter tasks...")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/onboarding/starter-tasks",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ ideaId: "idea-1" }) })
    );
  });

  it("shows the route's message when Try again is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "No tries left" }), { status: 429 }))
    );
    renderStrip(run({ status: "failed", attempts: 2 }));
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith("No tries left"));
    expect(screen.getByText("Couldn't write your starter tasks")).toBeInTheDocument();
  });

  it("closes even when sessionStorage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    renderStrip(run({ status: "failed", attempts: 3 }));
    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
    expect(screen.queryByText("Couldn't write your starter tasks")).toBeNull();
  });
});
