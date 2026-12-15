import { describe, it, expect } from "vitest";
import { sessionLabel, firstName, parseSessionTool } from "./session-label";

describe("sessionLabel", () => {
  it("names the tool and the owner's first name", () => {
    expect(sessionLabel({ tool: "claude", ownerName: "Nick Ball" })).toBe("Claude · Nick's session");
    expect(sessionLabel({ tool: "codex", ownerName: "Nick Ball" })).toBe("Codex · Nick's session");
    expect(sessionLabel({ tool: "antigravity", ownerName: "Maya Lindqvist" })).toBe("Antigravity · Maya's session");
  });
  it("uses a bare apostrophe for names ending in s", () => {
    expect(sessionLabel({ tool: "claude", ownerName: "James Hart" })).toBe("Claude · James' session");
  });
  it("falls back to AI session with no name", () => {
    expect(sessionLabel({ tool: "claude", ownerName: null })).toBe("Claude · AI session");
    expect(sessionLabel({ tool: "codex", ownerName: "  " })).toBe("Codex · AI session");
  });
  it("is just the owner's name with no tool", () => {
    expect(sessionLabel({ tool: null, ownerName: "Nick Ball" })).toBe("Nick Ball");
    expect(sessionLabel({ tool: null, ownerName: null })).toBe("AI session");
  });
});

describe("firstName / parseSessionTool", () => {
  it("takes the first word", () => {
    expect(firstName(" Nick  Ball ")).toBe("Nick");
    expect(firstName(null)).toBeNull();
  });
  it("accepts only the three tools", () => {
    expect(parseSessionTool("codex")).toBe("codex");
    expect(parseSessionTool("gemini")).toBeNull();
    expect(parseSessionTool(undefined)).toBeNull();
  });
});
