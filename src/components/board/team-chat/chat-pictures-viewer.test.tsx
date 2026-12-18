import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    storage: { from: () => ({ createSignedUrls: async (paths: string[]) => ({ data: paths.map((path) => ({ path, signedUrl: `https://x/${path}` })), error: null }), createSignedUrl: vi.fn() }) },
  }),
}));

import { ChatPictures } from "./chat-pictures";

const pics = [
  { path: "a.png", name: "a.png", size: 1000, type: "image/png" },
  { path: "b.png", name: "b.png", size: 2000, type: "image/png" },
] as never;

describe("picture viewer layering", () => {
  it("is drawn on document.body, outside the chat panel, so site bars cannot cover it", async () => {
    const { container } = render(<div data-testid="panel"><ChatPictures pictures={pics} who="Sam" when="now" /></div>);
    fireEvent.click(screen.getByLabelText("Open a.png"));
    const dialog = await screen.findByRole("dialog");
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.className).toContain("z-[100]");
    expect(screen.getByLabelText("Close")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
