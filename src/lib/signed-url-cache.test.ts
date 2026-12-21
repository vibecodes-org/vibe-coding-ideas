import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  getOrCreateSignedUrl,
  seedSignedUrl,
  resetSignedUrlCache,
  SIGNED_URL_TTL_SECONDS,
} from "./signed-url-cache";

function fakeSupabase() {
  let n = 0;
  const createSignedUrl = vi.fn(async (path: string) => ({
    data: { signedUrl: `https://x/${path}?token=${++n}` },
    error: null,
  }));
  const supabase = { storage: { from: vi.fn(() => ({ createSignedUrl })) } };
  return { supabase: supabase as never, createSignedUrl };
}

describe("signed url cache (card 1154)", () => {
  beforeEach(() => {
    resetSignedUrlCache();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("signs a path once and reuses the same address on later calls", async () => {
    const { supabase, createSignedUrl } = fakeSupabase();
    const a = await getOrCreateSignedUrl(supabase, "i/t/a.png");
    const b = await getOrCreateSignedUrl(supabase, "i/t/a.png");
    expect(b).toBe(a);
    expect(createSignedUrl).toHaveBeenCalledTimes(1);
    expect(createSignedUrl).toHaveBeenCalledWith("i/t/a.png", SIGNED_URL_TTL_SECONDS);
  });

  it("shares one request between simultaneous callers", async () => {
    const { supabase, createSignedUrl } = fakeSupabase();
    const [a, b] = await Promise.all([
      getOrCreateSignedUrl(supabase, "p.png"),
      getOrCreateSignedUrl(supabase, "p.png"),
    ]);
    expect(a).toBe(b);
    expect(createSignedUrl).toHaveBeenCalledTimes(1);
  });

  it("uses an address the server already gave the page", async () => {
    const { supabase, createSignedUrl } = fakeSupabase();
    seedSignedUrl("p.png", "https://x/seeded");
    expect(await getOrCreateSignedUrl(supabase, "p.png")).toBe("https://x/seeded");
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it("signs again once the address is within 10 minutes of expiring", async () => {
    const { supabase, createSignedUrl } = fakeSupabase();
    await getOrCreateSignedUrl(supabase, "p.png");
    vi.advanceTimersByTime((SIGNED_URL_TTL_SECONDS - 5 * 60) * 1000);
    await getOrCreateSignedUrl(supabase, "p.png");
    expect(createSignedUrl).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failure", async () => {
    const createSignedUrl = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: "boom" } })
      .mockResolvedValueOnce({ data: { signedUrl: "https://x/ok" }, error: null });
    const supabase = { storage: { from: () => ({ createSignedUrl }) } } as never;
    await expect(getOrCreateSignedUrl(supabase, "p.png")).rejects.toThrow("boom");
    expect(await getOrCreateSignedUrl(supabase, "p.png")).toBe("https://x/ok");
  });
});
