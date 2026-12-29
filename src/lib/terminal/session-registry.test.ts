import { describe, it, expect } from "vitest";
import {
  REGISTRY_SESSION_TTL_MS,
  RATE_LIMIT_WINDOW_MS,
  computeSessionExpiresAt,
  isSessionExpired,
  rateLimitWindowStart,
  decideCap,
  decideRateLimit,
  decideReattach,
  formatSessionAge,
  formatSessionIdentity,
  selectExpiredSessionIds,
  selectReapUpdates,
} from "./session-registry";

const NOW = Date.parse("2026-07-20T12:00:00.000Z");

describe("computeSessionExpiresAt", () => {
  it("adds the 24h TTL to the mint time", () => {
    expect(REGISTRY_SESSION_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(computeSessionExpiresAt(NOW)).toBe(new Date(NOW + REGISTRY_SESSION_TTL_MS).toISOString());
  });

  it("honors a custom TTL", () => {
    expect(computeSessionExpiresAt(NOW, 1000)).toBe(new Date(NOW + 1000).toISOString());
  });
});

describe("isSessionExpired", () => {
  it("is false while expires_at is in the future", () => {
    const future = new Date(NOW + 60_000).toISOString();
    expect(isSessionExpired(future, NOW)).toBe(false);
  });

  it("is true once expires_at has passed, including exactly at the boundary", () => {
    const past = new Date(NOW - 1).toISOString();
    expect(isSessionExpired(past, NOW)).toBe(true);
    expect(isSessionExpired(new Date(NOW).toISOString(), NOW)).toBe(true);
  });

  it("never reaps on a malformed timestamp", () => {
    expect(isSessionExpired("not-a-date", NOW)).toBe(false);
    expect(isSessionExpired("", NOW)).toBe(false);
  });
});

describe("rateLimitWindowStart", () => {
  it("subtracts the trailing window", () => {
    expect(RATE_LIMIT_WINDOW_MS).toBe(5 * 60 * 1000);
    expect(rateLimitWindowStart(NOW)).toBe(new Date(NOW - RATE_LIMIT_WINDOW_MS).toISOString());
  });
});

describe("decideCap", () => {
  it("allows a mint strictly below the cap", () => {
    expect(decideCap(4, 5)).toEqual({ ok: true });
    expect(decideCap(0, 5)).toEqual({ ok: true });
  });

  it("refuses AT the cap, not just over it", () => {
    expect(decideCap(5, 5)).toEqual({ ok: false, active: 5, cap: 5 });
  });

  it("refuses over the cap", () => {
    expect(decideCap(9, 5)).toEqual({ ok: false, active: 9, cap: 5 });
  });
});

describe("decideRateLimit", () => {
  it("allows below the limit", () => {
    expect(decideRateLimit(9, 10)).toEqual({ ok: true });
  });

  it("refuses AT and over the limit", () => {
    expect(decideRateLimit(10, 10)).toEqual({ ok: false, recent: 10, limit: 10 });
    expect(decideRateLimit(15, 10)).toEqual({ ok: false, recent: 15, limit: 10 });
  });
});

describe("formatSessionAge", () => {
  it("formats sub-hour ages in minutes", () => {
    expect(formatSessionAge(new Date(NOW - 0).toISOString(), NOW)).toBe("0m");
    expect(formatSessionAge(new Date(NOW - 12 * 60_000).toISOString(), NOW)).toBe("12m");
    expect(formatSessionAge(new Date(NOW - 59 * 60_000).toISOString(), NOW)).toBe("59m");
  });

  it("formats hour-plus ages, dropping zero minutes", () => {
    expect(formatSessionAge(new Date(NOW - 60 * 60_000).toISOString(), NOW)).toBe("1h");
    expect(formatSessionAge(new Date(NOW - 120 * 60_000).toISOString(), NOW)).toBe("2h");
    expect(formatSessionAge(new Date(NOW - 230 * 60_000).toISOString(), NOW)).toBe("3h 50m");
  });

  it("switches to days from 48h, dropping zero hours", () => {
    const hoursAgo = (h: number) => formatSessionAge(new Date(NOW - h * 60 * 60_000).toISOString(), NOW);
    expect(hoursAgo(47.5)).toBe("47h 30m");
    expect(hoursAgo(48)).toBe("2d");
    expect(hoursAgo(13 * 24 + 4.5)).toBe("13d 4h");
  });

  it("never goes negative for a clock-skewed 'future' timestamp", () => {
    expect(formatSessionAge(new Date(NOW + 60_000).toISOString(), NOW)).toBe("0m");
  });

  it("treats a malformed timestamp as age zero rather than throwing", () => {
    expect(formatSessionAge("garbage", NOW)).toBe("0m");
  });
});

describe("formatSessionIdentity", () => {
  it("joins whichever parts are non-null, sid always last", () => {
    expect(
      formatSessionIdentity({ machineLabel: "Nick's MacBook Pro", cwd: "~/projects/recipe-saver", sid: "a3f9beef" }),
    ).toBe("Nick's MacBook Pro · ~/projects/recipe-saver · a3f9beef");
  });

  it("falls back to just the short sid (first 8 chars) when nothing else is known", () => {
    expect(formatSessionIdentity({ machineLabel: null, cwd: null, sid: "a3f9beef1234" })).toBe("a3f9beef");
  });

  it("omits a missing cwd but keeps a known machine label", () => {
    expect(formatSessionIdentity({ machineLabel: "Nick's MacBook Pro", cwd: null, sid: "a3f9beef" })).toBe(
      "Nick's MacBook Pro · a3f9beef",
    );
  });
});

describe("selectExpiredSessionIds", () => {
  it("leaves a fresh active row untouched", () => {
    const future = new Date(NOW + 60_000).toISOString();
    expect(
      selectExpiredSessionIds([{ id: "a", status: "active", expires_at: future }], NOW),
    ).toEqual([]);
  });

  it("reaps a stale active row", () => {
    const past = new Date(NOW - 1).toISOString();
    expect(
      selectExpiredSessionIds([{ id: "b", status: "active", expires_at: past }], NOW),
    ).toEqual(["b"]);
  });

  it("leaves an already-ended row untouched even if its expires_at is in the past", () => {
    const past = new Date(NOW - 1).toISOString();
    expect(
      selectExpiredSessionIds([{ id: "c", status: "ended", expires_at: past }], NOW),
    ).toEqual([]);
  });

  it("reaps exactly at the staleness boundary (expires_at === now)", () => {
    expect(
      selectExpiredSessionIds(
        [{ id: "d", status: "active", expires_at: new Date(NOW).toISOString() }],
        NOW,
      ),
    ).toEqual(["d"]);
  });

  it("mixes fresh, stale, and ended rows correctly in one batch", () => {
    const past = new Date(NOW - 1).toISOString();
    const future = new Date(NOW + 60_000).toISOString();
    const ids = selectExpiredSessionIds(
      [
        { id: "fresh", status: "active", expires_at: future },
        { id: "stale-1", status: "active", expires_at: past },
        { id: "ended", status: "ended", expires_at: past },
        { id: "stale-2", status: "active", expires_at: past },
      ],
      NOW,
    );
    expect(ids).toEqual(["stale-1", "stale-2"]);
  });

  it("never reaps a malformed timestamp", () => {
    expect(
      selectExpiredSessionIds([{ id: "e", status: "active", expires_at: "not-a-date" }], NOW),
    ).toEqual([]);
  });
});

describe("selectReapUpdates", () => {
  it("leaves a fresh active row untouched", () => {
    const future = new Date(NOW + 60_000).toISOString();
    expect(selectReapUpdates([{ id: "a", status: "active", expires_at: future }], NOW)).toEqual([]);
  });

  it("backdates a stale active row's ended_at to its OWN expires_at, not now", () => {
    const past = new Date(NOW - 5 * 60 * 60 * 1000).toISOString(); // died ~5h before "now"
    expect(selectReapUpdates([{ id: "b", status: "active", expires_at: past }], NOW)).toEqual([
      { id: "b", endedAt: past },
    ]);
  });

  it("leaves an already-ended row's real ended_at alone even if expires_at is in the past", () => {
    const past = new Date(NOW - 1).toISOString();
    expect(selectReapUpdates([{ id: "c", status: "ended", expires_at: past }], NOW)).toEqual([]);
  });

  it("reaps exactly at the staleness boundary (expires_at === now)", () => {
    const boundary = new Date(NOW).toISOString();
    expect(selectReapUpdates([{ id: "d", status: "active", expires_at: boundary }], NOW)).toEqual([
      { id: "d", endedAt: boundary },
    ]);
  });

  it("gives each row in a mixed batch ITS OWN expires_at — never one shared value", () => {
    const pastA = new Date(NOW - 5 * 60 * 60 * 1000).toISOString();
    const pastB = new Date(NOW - 30 * 60 * 1000).toISOString();
    const future = new Date(NOW + 60_000).toISOString();
    const updates = selectReapUpdates(
      [
        { id: "fresh", status: "active", expires_at: future },
        { id: "stale-a", status: "active", expires_at: pastA },
        { id: "ended", status: "ended", expires_at: pastB },
        { id: "stale-b", status: "active", expires_at: pastB },
      ],
      NOW,
    );
    expect(updates).toEqual([
      { id: "stale-a", endedAt: pastA },
      { id: "stale-b", endedAt: pastB },
    ]);
    // The two stale rows died at different times — asserting distinctness
    // guards against a regression back to one shared "now" timestamp.
    expect(updates[0].endedAt).not.toBe(updates[1].endedAt);
  });

  it("never reaps a malformed timestamp", () => {
    expect(selectReapUpdates([{ id: "e", status: "active", expires_at: "not-a-date" }], NOW)).toEqual([]);
  });
});

describe("decideReattach", () => {
  it("refuses when no row is found for this sid + user (foreign, deleted, or never existed)", () => {
    expect(decideReattach(null, NOW)).toEqual({ ok: false, reason: "not-found" });
  });

  it("refuses an already-ended row", () => {
    const future = new Date(NOW + 60_000).toISOString();
    expect(decideReattach({ status: "ended", expires_at: future }, NOW)).toEqual({
      ok: false,
      reason: "ended",
    });
  });

  it("refuses an active row past its expiry", () => {
    const past = new Date(NOW - 1).toISOString();
    expect(decideReattach({ status: "active", expires_at: past }, NOW)).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("allows an active, unexpired row", () => {
    const future = new Date(NOW + 60_000).toISOString();
    expect(decideReattach({ status: "active", expires_at: future }, NOW)).toEqual({ ok: true });
  });

  it("checks status before expiry — an ended-but-still-unexpired row is still refused as ended", () => {
    const future = new Date(NOW + 60_000).toISOString();
    expect(decideReattach({ status: "ended", expires_at: future }, NOW)).toEqual({
      ok: false,
      reason: "ended",
    });
  });
});
