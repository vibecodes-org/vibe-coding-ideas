import { describe, it, expect, vi } from "vitest";

vi.mock("sharp", () => {
  throw new Error("sharp failed to load");
});

describe("sharp is loaded lazily", () => {
  it("importing the MCP tool modules does not load sharp", async () => {
    await expect(import("./picture-shrink")).resolves.toBeTruthy();
    await expect(import("../../../mcp-server/src/tools/team-chat")).resolves.toBeTruthy();
    await expect(import("../../../mcp-server/src/register-tools")).resolves.toBeTruthy();
  });

  it("shrinking gives a clean error, not a crash, when sharp cannot load", async () => {
    const { shrinkForModel } = await import("./picture-shrink");
    await expect(shrinkForModel(Buffer.from("x"))).rejects.toThrow("Pictures can't be opened just now");
  });
});
