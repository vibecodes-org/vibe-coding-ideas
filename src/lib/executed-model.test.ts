import { describe, it, expect } from "vitest";
import { executedModelLabel, inferExecutedAgent } from "./executed-model";

describe("inferExecutedAgent", () => {
  it("reads each agent from the shape of the model name", () => {
    expect(inferExecutedAgent("opus")).toBe("claude");
    expect(inferExecutedAgent("gpt-6.2-sol")).toBe("codex");
    expect(inferExecutedAgent("gemini-4-neon-xhigh")).toBe("antigravity");
    expect(inferExecutedAgent("gemini-5-example")).toBe("antigravity");
    expect(inferExecutedAgent("claude-opus-5-5-high")).toBe("antigravity");
    expect(inferExecutedAgent(null)).toBeNull();
  });
});

describe("executedModelLabel", () => {
  it("names each agent's model the way its screens do", () => {
    expect(executedModelLabel("opus")).toBe("Opus");
    expect(executedModelLabel("gpt-6.2-sol")).toBe("gpt-6.2-sol");
    expect(executedModelLabel("gemini-4-neon-xhigh")).toBe("Gemini Neon");
    expect(executedModelLabel("claude-opus-5-5-high")).toBe("Claude Opus 5.5");
    expect(executedModelLabel("gemini-5-example")).toBe("gemini-5-example");
  });
});
