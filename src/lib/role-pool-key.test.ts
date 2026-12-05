import { describe, it, expect } from "vitest";
import { rolePoolKey } from "./role-pool-key";
import type { IdeaAgentWithDetails } from "@/types";

function agent(id: string, name: string, role: string | null): IdeaAgentWithDetails {
  return { bot_id: id, bot: { id, name, role } } as unknown as IdeaAgentWithDetails;
}

describe("rolePoolKey", () => {
  const a = agent("1", "Atlas", "Engineer");
  const b = agent("2", "Pixel", "Designer");

  it("ignores order", () => {
    expect(rolePoolKey([a, b])).toBe(rolePoolKey([b, a]));
  });
  it("is the same for a fresh array of the same agents", () => {
    expect(rolePoolKey([a, b])).toBe(rolePoolKey([{ ...a }, { ...b }]));
  });
  it("changes when membership changes", () => {
    expect(rolePoolKey([a])).not.toBe(rolePoolKey([a, b]));
  });
  it("changes when a role or name changes", () => {
    expect(rolePoolKey([a])).not.toBe(rolePoolKey([agent("1", "Atlas", "QA")]));
    expect(rolePoolKey([a])).not.toBe(rolePoolKey([agent("1", "Atlas2", "Engineer")]));
  });
  it("handles an empty team", () => {
    expect(rolePoolKey([])).toBe("");
  });
});
