// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import { resolveCoverUrls, peekSignedUrl, resetSignedUrlCache, seedSignedUrl } from "./signed-url-cache";

// Card 1154: on the server one module instance serves many requests and users.
// It must remember nothing, or a reload's HTML would carry an older request's
// addresses while the browser's first render uses the new ones.
describe("signed url cache on the server (no window)", () => {
  beforeEach(() => resetSignedUrlCache());

  it("has no window in this environment", () => {
    expect(typeof window).toBe("undefined");
  });

  it("gives each request its own addresses back and remembers none", () => {
    const one = resolveCoverUrls({ "a.png": "https://x/a.png?token=1" });
    const two = resolveCoverUrls({ "a.png": "https://x/a.png?token=2" });
    expect(one.urls["a.png"]).toBe("https://x/a.png?token=1");
    expect(two.urls["a.png"]).toBe("https://x/a.png?token=2");
    expect(peekSignedUrl("a.png")).toBeNull();
  });

  it("seeding does nothing on the server", () => {
    seedSignedUrl("a.png", "https://x/seeded");
    expect(peekSignedUrl("a.png")).toBeNull();
  });
});
