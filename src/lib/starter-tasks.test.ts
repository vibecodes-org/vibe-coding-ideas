import { describe, it, expect } from "vitest";
import {
  effectiveStarterStatus,
  shouldShowEmptyBoardPrompt,
  starterFailureText,
  STARTER_TASKS_STALE_MS,
  type StarterRun,
} from "./starter-tasks";

const NOW = Date.parse("2026-12-04T12:00:00Z");
const run = (status: StarterRun["status"], ageMs: number) => ({
  status,
  started_at: new Date(NOW - ageMs).toISOString(),
});

describe("effectiveStarterStatus", () => {
  it("is null when there is no run", () => {
    expect(effectiveStarterStatus(null, NOW)).toBeNull();
    expect(effectiveStarterStatus(undefined, NOW)).toBeNull();
  });

  it("shows a fresh generating run as generating", () => {
    expect(effectiveStarterStatus(run("generating", 10_000), NOW)).toBe("generating");
  });

  it("keeps generating right up to the five-minute boundary", () => {
    expect(effectiveStarterStatus(run("generating", STARTER_TASKS_STALE_MS), NOW)).toBe("generating");
  });

  it("shows a generating run older than five minutes as failed", () => {
    expect(effectiveStarterStatus(run("generating", STARTER_TASKS_STALE_MS + 1), NOW)).toBe("failed");
  });

  it("passes done and failed through, however old", () => {
    expect(effectiveStarterStatus(run("done", 99_999_999), NOW)).toBe("done");
    expect(effectiveStarterStatus(run("failed", 1), NOW)).toBe("failed");
  });
});

describe("starterFailureText", () => {
  it("explains a timeout", () => {
    expect(starterFailureText("timeout")).toContain("took too long");
  });

  it("explains the daily limit", () => {
    expect(starterFailureText("daily_limit")).toContain("free AI limit");
  });

  it("uses a generic line for other and missing codes", () => {
    expect(starterFailureText("no_tasks")).toContain("Something went wrong");
    expect(starterFailureText("error")).toContain("Something went wrong");
    expect(starterFailureText(null)).toContain("Something went wrong");
  });

  it("always says trying again will not double anything up", () => {
    for (const code of ["timeout", "daily_limit", "no_tasks", "error", null]) {
      expect(starterFailureText(code)).toContain("won't double anything up");
    }
  });
});

describe("shouldShowEmptyBoardPrompt", () => {
  it("is held back while starter tasks are being written", () => {
    expect(shouldShowEmptyBoardPrompt(true, false, "generating")).toBe(false);
  });
  it("shows on an empty board otherwise", () => {
    expect(shouldShowEmptyBoardPrompt(true, false, null)).toBe(true);
    expect(shouldShowEmptyBoardPrompt(true, false, "failed")).toBe(true);
    expect(shouldShowEmptyBoardPrompt(true, false, "done")).toBe(true);
  });
  it("stays closed when dismissed or when the board has cards", () => {
    expect(shouldShowEmptyBoardPrompt(true, true, null)).toBe(false);
    expect(shouldShowEmptyBoardPrompt(false, false, null)).toBe(false);
  });
});
