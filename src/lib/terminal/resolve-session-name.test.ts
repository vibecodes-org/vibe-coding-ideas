import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveSessionName, sessionStartWording } from "./resolve-session-name";

// Times are built from local parts, because the wording uses the viewer's own clock.
const NOW = new Date(2026, 11, 29, 16, 0).getTime();
const TODAY = new Date(2026, 11, 29, 14, 32).getTime();
const YESTERDAY = new Date(2026, 11, 28, 9, 15).getTime();

/** Run the default-locale formatters as if the viewer's machine used `locale`. */
function viewerLocale(locale: string) {
  const time = Date.prototype.toLocaleTimeString;
  const date = Date.prototype.toLocaleDateString;
  vi.spyOn(Date.prototype, "toLocaleTimeString").mockImplementation(function (this: Date, l, o) {
    return time.call(this, l ?? locale, o);
  });
  vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (this: Date, l, o) {
    return date.call(this, l ?? locale, o);
  });
}

beforeEach(() => viewerLocale("en-GB"));
afterEach(() => vi.restoreAllMocks());

const ALL = {
  displayName: "Holiday menu",
  autoName: "Empty cart fix",
  taskTitle: "Fix login redirect loop",
  startedAt: TODAY,
  now: NOW,
};

describe("resolveSessionName: the order", () => {
  it("shows the typed name over everything else", () => {
    expect(resolveSessionName(ALL)).toBe("Holiday menu");
  });

  it("shows the automatic name when nothing was typed, even over the card title", () => {
    expect(resolveSessionName({ ...ALL, displayName: null })).toBe("Empty cart fix");
  });

  it("shows the card title when there is no typed or automatic name", () => {
    expect(resolveSessionName({ ...ALL, displayName: null, autoName: null })).toBe("Fix login redirect loop");
  });

  it("shows the start time when there is no name at all", () => {
    expect(resolveSessionName({ startedAt: TODAY, now: NOW })).toBe("Session · 14:32");
  });

  it("treats blank values as missing at every level", () => {
    expect(resolveSessionName({ ...ALL, displayName: "  " })).toBe("Empty cart fix");
    expect(resolveSessionName({ ...ALL, displayName: "", autoName: " \n " })).toBe("Fix login redirect loop");
    expect(resolveSessionName({ ...ALL, displayName: " ", autoName: "", taskTitle: "  " })).toBe("Session · 14:32");
  });

  it("trims a name but otherwise leaves it alone", () => {
    const rtl = "إصلاح تسجيل الدخول";
    const long = "Terminal sessions need names that stick, so resuming the right one is obvious";
    expect(resolveSessionName({ displayName: "  🚀 Ship the launch page  " })).toBe("🚀 Ship the launch page");
    expect(resolveSessionName({ displayName: rtl })).toBe(rtl);
    expect(resolveSessionName({ taskTitle: long })).toBe(long);
  });
});

describe("resolveSessionName: a session with no name", () => {
  it("adds the date when it started on another day", () => {
    expect(resolveSessionName({ startedAt: YESTERDAY, now: NOW })).toBe("Session · 28 Dec, 09:15");
  });

  it("goes by the calendar day, not by 24 hours", () => {
    const justAfterMidnight = new Date(2026, 11, 29, 0, 5).getTime();
    const lateLastNight = new Date(2026, 11, 28, 23, 55).getTime();
    expect(resolveSessionName({ startedAt: justAfterMidnight, now: NOW })).toBe("Session · 00:05");
    expect(resolveSessionName({ startedAt: lateLastNight, now: justAfterMidnight })).toBe("Session · 28 Dec, 23:55");
    const lastYear = new Date(2025, 11, 29, 14, 32).getTime();
    expect(resolveSessionName({ startedAt: lastYear, now: NOW })).toBe("Session · 29 Dec, 14:32");
  });

  it("uses a 12-hour clock for a viewer who has one", () => {
    vi.restoreAllMocks();
    viewerLocale("en-US");
    expect(resolveSessionName({ startedAt: TODAY, now: NOW }).replace(/\s/g, " ")).toBe("Session · 2:32 PM");
  });

  it("accepts the database's text times", () => {
    expect(resolveSessionName({ startedAt: new Date(TODAY).toISOString(), now: NOW })).toBe("Session · 14:32");
  });

  it("says so when the board was never recorded", () => {
    expect(resolveSessionName({ startedAt: TODAY, now: NOW, boardKnown: false })).toBe("Board not recorded · 14:32");
    expect(resolveSessionName({ boardKnown: false })).toBe("Board not recorded");
    expect(resolveSessionName({ autoName: "List sharing", boardKnown: false })).toBe("List sharing");
  });

  it("is just 'Session' when the start time is missing or unreadable", () => {
    expect(resolveSessionName({})).toBe("Session");
    expect(resolveSessionName({ startedAt: null })).toBe("Session");
    expect(resolveSessionName({ startedAt: "not a date" })).toBe("Session");
  });
});

describe("sessionStartWording", () => {
  it("is null when there is no usable time", () => {
    expect(sessionStartWording(undefined, NOW)).toBeNull();
    expect(sessionStartWording(Number.NaN, NOW)).toBeNull();
  });
});
