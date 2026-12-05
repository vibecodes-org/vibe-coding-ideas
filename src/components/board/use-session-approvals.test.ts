import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const { toastError, state } = vi.hoisted(() => ({
  toastError: vi.fn(),
  state: { handler: null as ((p: { eventType: string; new: unknown }) => void) | null, updateError: null as { message: string } | null, rows: [] as Record<string, unknown>[] },
}));

vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    channel: () => {
      const ch = { on: (_e: string, _f: unknown, h: (p: { eventType: string; new: unknown }) => void) => ((state.handler = h), ch), subscribe: () => ch, unsubscribe: async () => {} };
      return ch;
    },
    from: () => ({
      select: () => ({
        eq: () => ({ in: () => ({ gte: async () => ({ data: state.rows, error: null }) }) }),
      }),
      update: () => ({
        eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: null, error: state.updateError }) }) }),
      }),
    }),
  }),
}));

import { useSessionApprovals } from "./use-session-approvals";

const row = { step_id: "st1", sid: "s1", user_id: "u1", idea_id: "i1", task_id: "t1", task_number: 688, card_title: "C", step_title: "Plan", status: "waiting", updated_at: "2026-12-05T08:00:00Z" };

afterEach(() => {
  state.updateError = null;
  state.rows = [];
  toastError.mockClear();
});

describe("useSessionApprovals", () => {
  it("loads this person's live notices, grouped by session, newest first", async () => {
    state.rows = [row, { ...row, step_id: "st2", updated_at: "2026-12-05T09:00:00Z" }];
    const { result } = renderHook(() => useSessionApprovals());
    await waitFor(() => expect(result.current.approvalsBySid.get("s1")?.length).toBe(2));
    expect(result.current.approvalsBySid.get("s1")![0].step_id).toBe("st2");
  });

  it("shows approved when a live update says so, and removes it for done / dismissed / gone", async () => {
    state.rows = [row];
    const { result } = renderHook(() => useSessionApprovals());
    await waitFor(() => expect(result.current.approvalsBySid.size).toBe(1));
    await waitFor(() => expect(state.handler).not.toBeNull());
    act(() => state.handler!({ eventType: "UPDATE", new: { ...row, status: "approved" } }));
    expect(result.current.approvalsBySid.get("s1")![0].status).toBe("approved");
    for (const status of ["done", "dismissed", "gone"]) {
      act(() => state.handler!({ eventType: "UPDATE", new: { ...row, status: "waiting" } }));
      expect(result.current.approvalsBySid.size).toBe(1);
      act(() => state.handler!({ eventType: "UPDATE", new: { ...row, status } }));
      expect(result.current.approvalsBySid.size).toBe(0);
    }
  });

  it("dismissing removes the notice at once", async () => {
    state.rows = [row];
    const { result } = renderHook(() => useSessionApprovals());
    await waitFor(() => expect(result.current.approvalsBySid.size).toBe(1));
    await act(async () => {
      await result.current.setStatus("st1", "dismissed");
    });
    expect(result.current.approvalsBySid.size).toBe(0);
  });

  it("a failed save puts the notice back and shows an error", async () => {
    state.rows = [row];
    state.updateError = { message: "nope" };
    const { result } = renderHook(() => useSessionApprovals());
    await waitFor(() => expect(result.current.approvalsBySid.size).toBe(1));
    await act(async () => {
      await result.current.setStatus("st1", "done");
    });
    expect(result.current.approvalsBySid.get("s1")).toBeTruthy();
    expect(toastError).toHaveBeenCalled();
  });

  it("picks up a notice the live feed never delivered when the tab is shown again", async () => {
    const { result } = renderHook(() => useSessionApprovals());
    await waitFor(() => expect(state.handler).not.toBeNull());
    expect(result.current.approvalsBySid.size).toBe(0);
    state.rows = [row];
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(result.current.approvalsBySid.get("s1")).toBeTruthy());
  });

  it("keeps checking in the background while the page is open", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result } = renderHook(() => useSessionApprovals());
      await waitFor(() => expect(state.handler).not.toBeNull());
      state.rows = [row];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      await waitFor(() => expect(result.current.approvalsBySid.get("s1")).toBeTruthy());
    } finally {
      vi.useRealTimers();
    }
  });
});
