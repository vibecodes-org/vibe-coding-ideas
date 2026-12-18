import { describe, it, expect, vi } from "vitest";

const createSignedUrl = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ createSignedUrl }) } }) }));

import { downloadLinkFor, DOWNLOAD_SECONDS } from "./chat-pictures";

describe("downloadLinkFor", () => {
  it("asks storage for a link that saves the file under its own name", async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: "https://x/dl" }, error: null });
    expect(await downloadLinkFor("i/u/a.png", "roof.png")).toBe("https://x/dl");
    expect(createSignedUrl).toHaveBeenCalledWith("i/u/a.png", DOWNLOAD_SECONDS, { download: "roof.png" });
  });
  it("returns null when no link can be made", async () => {
    createSignedUrl.mockResolvedValue({ data: null, error: { message: "nope" } });
    expect(await downloadLinkFor("p", "n")).toBeNull();
  });
});
