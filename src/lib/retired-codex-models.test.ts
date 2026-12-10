import { describe, expect, it } from "vitest";
import { RETIRED_CODEX_MODELS, replaceRetiredCodexModel } from "./retired-codex-models";

describe("replaceRetiredCodexModel", () => {
  it("swaps the two retiring models for their successors", () => {
    expect(replaceRetiredCodexModel("gpt-5.6-terra")).toBe("gpt-6.1-terra");
    expect(replaceRetiredCodexModel("gpt-5.6-sol")).toBe("gpt-6.2-sol");
    expect(replaceRetiredCodexModel(" gpt-5.6-sol ")).toBe("gpt-6.2-sol");
  });
  it("leaves every other model alone", () => {
    for (const m of ["gpt-6.2-astra", "gpt-6-luna", "opus", "gpt-5.6-luna", "custom-model"]) {
      expect(replaceRetiredCodexModel(m)).toBe(m);
    }
  });
  it("only maps to models that are not themselves retiring", () => {
    for (const to of Object.values(RETIRED_CODEX_MODELS)) expect(RETIRED_CODEX_MODELS).not.toHaveProperty(to);
  });
});
