import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (m: string) => toastSuccess(m), error: (m: string) => toastError(m) },
}));

import { CardNumberButton } from "./card-number-button";

function renderBtn(n: number) {
  return render(
    <TooltipProvider>
      <CardNumberButton number={n} />
    </TooltipProvider>
  );
}

describe("CardNumberButton", () => {
  beforeEach(() => {
    toastSuccess.mockClear();
    toastError.mockClear();
  });

  it("renders nothing when the card has no number", () => {
    const { container } = renderBtn(0);
    expect(container.textContent).toBe("");
  });

  it("copies #N and shows a toast", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    renderBtn(1095);
    fireEvent.click(screen.getByRole("button", { name: "Copy card number #1095" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("#1095"));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Copied #1095"));
  });

  it("shows an error toast when copying fails", async () => {
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    renderBtn(7);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy the card number")
    );
  });
});
