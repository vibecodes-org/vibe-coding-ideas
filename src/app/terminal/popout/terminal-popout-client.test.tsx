// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RETURN_TO_DOCK_ACK_TIMEOUT_MS, RETURN_TO_DOCK_RESET_MS } from "@/lib/terminal/popout-channel";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@/components/board/terminal-popout-view", () => ({
  TerminalPopoutView: ({ onBringBack, bringingBack }: { onBringBack: () => void; bringingBack: boolean }) => (
    <button onClick={onBringBack} disabled={bringingBack}>
      Bring back to dock
    </button>
  ),
}));

import { TerminalPopoutClient } from "./terminal-popout-client";

const channels: FakeChannel[] = [];
class FakeChannel {
  posted: { type: string }[] = [];
  onmessage: ((ev: MessageEvent) => void) | null = null;
  constructor(public name: string) {
    channels.push(this);
  }
  postMessage(m: { type: string }) {
    this.posted.push(m);
  }
  close() {}
}

const PAYLOAD = {
  sid: "sid-1",
  browserToken: "tok",
  relayUrl: "wss://relay.example",
  ideaId: "idea-1",
  ideaTitle: "Recipe Saver",
  label: "Session 1",
  identity: "Recipe Saver",
  readOnly: false,
  autoAccept: false,
};

function receive(data: unknown) {
  act(() => channels[0].onmessage?.({ data } as MessageEvent));
}
const button = () => screen.getByRole("button", { name: "Bring back to dock" });

describe("TerminalPopoutClient: Bring back to dock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    channels.length = 0;
    toastError.mockClear();
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    window.location.hash = "#nonce-1";
    render(<TerminalPopoutClient />);
    receive({ type: "payload", payload: PAYLOAD });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.location.hash = "";
  });

  it("asks the dock to take the session back, and raises no error when the dock answers", () => {
    fireEvent.click(button());
    expect(channels[0].posted.at(-1)).toEqual({ type: "return-to-dock" });
    expect(button()).toBeDisabled();

    receive({ type: "bring-back-request" });
    act(() => void vi.advanceTimersByTime(RETURN_TO_DOCK_ACK_TIMEOUT_MS + 1));
    expect(toastError).not.toHaveBeenCalled();
    expect(button()).toBeDisabled();

    // Still here long after: the dock never managed to attach, so allow a retry.
    act(() => void vi.advanceTimersByTime(RETURN_TO_DOCK_RESET_MS));
    expect(button()).toBeEnabled();
  });

  it("says so, and keeps the session here, when no board is listening", () => {
    fireEvent.click(button());
    act(() => void vi.advanceTimersByTime(RETURN_TO_DOCK_ACK_TIMEOUT_MS));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError.mock.calls[0][1].action.label).toBe("Open board");
    expect(button()).toBeEnabled();
  });
});
