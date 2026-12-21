import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  getOrCreateSignedUrl,
  seedSignedUrl,
  resetSignedUrlCache,
  resolveCoverUrls,
  signedAtOf,
  peekSignedUrl,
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

  describe("board cover addresses (the main cause of card 1154)", () => {
    it("a second board render with new server addresses keeps the addresses the cards already had", () => {
      const first = resolveCoverUrls({ "a.png": "https://x/a.png?token=1", "b.png": "https://x/b.png?token=1" }).urls;
      expect(first["a.png"]).toBe("https://x/a.png?token=1");
      // Page rendered again: the server signs everything again with new tokens.
      const second = resolveCoverUrls({ "a.png": "https://x/a.png?token=2", "b.png": "https://x/b.png?token=2" }).urls;
      expect(second).toEqual(first);
      // The card dialog and the card therefore agree on one address.
      expect(peekSignedUrl("a.png")).toBe("https://x/a.png?token=1");
    });

    it("uses the server address for a cover with nothing remembered, and replaces an address near expiry", () => {
      resolveCoverUrls({ "a.png": "https://x/a.png?token=1" });
      const mixed = resolveCoverUrls({ "a.png": "https://x/a.png?token=2", "c.png": "https://x/c.png?token=2" }).urls;
      expect(mixed["c.png"]).toBe("https://x/c.png?token=2");
      vi.advanceTimersByTime((SIGNED_URL_TTL_SECONDS - 5 * 60) * 1000);
      const later = resolveCoverUrls({ "a.png": "https://x/a.png?token=3" }).urls;
      expect(later["a.png"]).toBe("https://x/a.png?token=3");
    });

    it("with nothing remembered (a fresh page load) the server's addresses are used, so server and first client render agree", () => {
      const server = { "a.png": "https://x/a.png?token=9" };
      expect(resolveCoverUrls(server).urls).toEqual(server);
    });

    it("reports when a remembered address was really signed, not when it was last offered", () => {
      resolveCoverUrls({ "a.png": "https://x/a.png?token=1" });
      const signed = Date.now();
      vi.advanceTimersByTime(5 * 3600 * 1000);
      resolveCoverUrls({ "a.png": "https://x/a.png?token=2" }); // kept address wins
      expect(signedAtOf("a.png")).toBe(signed);
      expect(signedAtOf("missing.png")).toBeNull();
    });

    it("hands the board each cover's real signing time, never 'now' (a long-open board must re-sign in time)", () => {
      const first = resolveCoverUrls({ "a.png": "https://x/a.png?token=1" });
      const signed = Date.now();
      expect(first.signedAt["a.png"]).toBe(signed);
      vi.advanceTimersByTime(5 * 3600 * 1000);
      // Page offers a new address 5 hours later; the kept one was signed 5 hours ago.
      const second = resolveCoverUrls({ "a.png": "https://x/a.png?token=2", "b.png": "https://x/b.png?token=2" });
      expect(second.urls["a.png"]).toBe("https://x/a.png?token=1");
      expect(second.signedAt["a.png"]).toBe(signed);
      expect(second.signedAt["b.png"]).toBe(Date.now()); // newly remembered: signed now
    });
  });
});
