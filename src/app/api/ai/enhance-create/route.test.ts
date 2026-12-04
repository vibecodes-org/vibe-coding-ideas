// Regression test for card b09de7e3: Refine on the new-project Enhance dialog
// sent the previous draft and the feedback, but this route ignored them.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { streamTextMock } = vi.hoisted(() => ({ streamTextMock: vi.fn() }));

vi.mock("ai", () => ({ streamText: (...args: unknown[]) => streamTextMock(...args) }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/ai-helpers", () => ({
  AI_MODEL: "test-model",
  chargeAiUsage: vi.fn().mockResolvedValue(undefined),
  chargeAiUpfront: vi.fn().mockResolvedValue(undefined),
  resolveAiProvider: vi.fn().mockResolvedValue({
    ok: true,
    anthropic: (id: string) => ({ id }),
    keyType: "byok",
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
  }),
}));

import { POST } from "./route";

function request(extra: Record<string, unknown> = {}) {
  return new Request("http://localhost/api/ai/enhance-create", {
    method: "POST",
    body: JSON.stringify({
      title: "My idea",
      description: "Original rough description.",
      prompt: "Make it better",
      ...extra,
    }),
  });
}

function finishedStream() {
  return {
    textStream: (async function* () {
      yield "ok";
    })(),
    usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
    finishReason: Promise.resolve("stop"),
  };
}

async function promptFor(extra: Record<string, unknown>): Promise<string> {
  streamTextMock.mockReturnValue(finishedStream());
  const res = await POST(request(extra));
  await res.text();
  return (streamTextMock.mock.calls[0][0] as { prompt: string }).prompt;
}

beforeEach(() => vi.clearAllMocks());

describe("POST /api/ai/enhance-create — refine", () => {
  it("includes the previous draft and the user's feedback", async () => {
    const prompt = await promptFor({
      previousEnhanced: "PREVIOUS DRAFT TEXT",
      refinementFeedback: "make it shorter please",
    });
    expect(prompt).toContain("PREVIOUS DRAFT TEXT");
    expect(prompt).toContain("make it shorter please");
    expect(prompt).toContain("Original rough description.");
  });

  it("a plain first run is unchanged (no refinement wording)", async () => {
    const prompt = await promptFor({});
    expect(prompt).toBe(
      "Make it better\n\n---\n\n**Idea Title:** My idea\n\n**Current Description:**\nOriginal rough description."
    );
  });

  it("continue still wins over refine", async () => {
    const prompt = await promptFor({
      previousEnhanced: "PREVIOUS DRAFT TEXT",
      refinementFeedback: "shorter",
      continueFrom: "PARTIAL",
    });
    expect(prompt).toContain("PARTIAL");
    expect(prompt).not.toContain("User's Refinement Feedback");
  });
});
