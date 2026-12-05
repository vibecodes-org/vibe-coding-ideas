import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TerminalApprovalStrip } from "./terminal-approval-strip";

const base = { stepTitle: "Plan", taskNumber: 688, cardTitle: "Talk back", connected: true } as const;

describe("TerminalApprovalStrip", () => {
  it("waiting: shows the words and Open to review", () => {
    const onAction = vi.fn();
    render(<TerminalApprovalStrip {...base} status="waiting" onAction={onAction} onDismiss={() => {}} />);
    expect(screen.getByRole("status").textContent).toContain("Waiting for your approval:");
    expect(screen.getByRole("status").textContent).toContain("#688 Talk back");
    fireEvent.click(screen.getByRole("button", { name: "Open to review" }));
    expect(onAction).toHaveBeenCalledWith("open");
  });

  it("approved: Carry on fires once even on a double click", () => {
    const onAction = vi.fn();
    render(<TerminalApprovalStrip {...base} status="approved" onAction={onAction} onDismiss={() => {}} />);
    const b = screen.getByRole("button", { name: "Carry on" });
    fireEvent.click(b);
    fireEvent.click(b);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith("carryOn");
  });

  it("a click that did not send leaves the button working again shortly after", () => {
    vi.useFakeTimers();
    try {
      const onAction = vi.fn();
      render(<TerminalApprovalStrip {...base} status="approved" onAction={onAction} onDismiss={() => {}} />);
      const b = screen.getByRole("button", { name: "Carry on" });
      fireEvent.click(b);
      vi.advanceTimersByTime(700);
      fireEvent.click(b);
      expect(onAction).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sent back: Tell it to redo", () => {
    const onAction = vi.fn();
    render(<TerminalApprovalStrip {...base} status="sent_back" onAction={onAction} onDismiss={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Tell it to redo" }));
    expect(onAction).toHaveBeenCalledWith("redo");
  });

  it("not connected: Carry on is disabled with a hint, Open to review still works", () => {
    const onAction = vi.fn();
    const { rerender } = render(<TerminalApprovalStrip {...base} connected={false} status="approved" onAction={onAction} onDismiss={() => {}} />);
    const b = screen.getByRole("button", { name: /Carry on/ });
    expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(b.getAttribute("title")).toBe("Reconnect first");
    rerender(<TerminalApprovalStrip {...base} connected={false} status="waiting" onAction={onAction} onDismiss={() => {}} />);
    expect((screen.getByRole("button", { name: "Open to review" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("Dismiss calls onDismiss", () => {
    const onDismiss = vi.fn();
    render(<TerminalApprovalStrip {...base} status="waiting" onAction={() => {}} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalled();
  });
});
