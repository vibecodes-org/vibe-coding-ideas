import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AUTO_ACCEPT_FRESH_ONLY_HELP,
  AUTO_ACCEPT_ON_CONSEQUENCE,
  AUTO_PERMISSION_MODE,
  autoAcceptBadgeTitle,
  autoAcceptFreshOnlyReminder,
  isValidPermissionModeValue,
  terminalLaunchAutoAcceptChip,
} from "./auto-accept-mode";

describe("isValidPermissionModeValue (task d3de150c)", () => {
  it("accepts only the exact literal 'auto'", () => {
    expect(isValidPermissionModeValue(AUTO_PERMISSION_MODE)).toBe(true);
    expect(isValidPermissionModeValue("auto")).toBe(true);
  });

  it("rejects the dangerous bypassPermissions mode — hard safety requirement", () => {
    expect(isValidPermissionModeValue("bypassPermissions")).toBe(false);
  });

  it("rejects every other real Claude Code permission mode", () => {
    for (const bad of ["plan", "default", "ask", "acceptAll"]) {
      expect(isValidPermissionModeValue(bad)).toBe(false);
    }
  });

  it("rejects case variants and whitespace", () => {
    expect(isValidPermissionModeValue("AcceptEdits")).toBe(false);
    expect(isValidPermissionModeValue("ACCEPTEDITS")).toBe(false);
    expect(isValidPermissionModeValue(" auto")).toBe(false);
    expect(isValidPermissionModeValue("auto ")).toBe(false);
    expect(isValidPermissionModeValue("accept edits")).toBe(false);
  });

  it("rejects non-string / empty / nullish values", () => {
    expect(isValidPermissionModeValue("")).toBe(false);
    expect(isValidPermissionModeValue(undefined)).toBe(false);
    expect(isValidPermissionModeValue(null)).toBe(false);
    expect(isValidPermissionModeValue(true)).toBe(false);
    expect(isValidPermissionModeValue(1)).toBe(false);
  });
});

describe("terminalLaunchAutoAcceptChip", () => {
  it("returns the chip text when on", () => {
    expect(terminalLaunchAutoAcceptChip(true)).toBe("⚡ auto mode on");
  });

  it("returns null when off — nothing renders, byte-identical to today", () => {
    expect(terminalLaunchAutoAcceptChip(false)).toBeNull();
  });
});

describe("auto mode wording covers all three agents (card 1187)", () => {
  const mock = readFileSync("docs/codex-antigravity-extras-mock.html", "utf8").replace(/&#39;|&apos;/g, "'");

  it("the settings help and the on-consequence line are the mock's words", () => {
    expect(mock).toContain(AUTO_ACCEPT_FRESH_ONLY_HELP);
    expect(mock).toContain(AUTO_ACCEPT_ON_CONSEQUENCE);
  });

  it("the badge's hover text names the agent running the session", () => {
    expect(autoAcceptBadgeTitle("claude")).toContain("Claude Code approves");
    expect(autoAcceptBadgeTitle(undefined)).toBe(autoAcceptBadgeTitle("claude"));
    expect(autoAcceptBadgeTitle("codex")).toContain("Codex");
    expect(autoAcceptBadgeTitle("codex")).not.toContain("Claude");
    expect(autoAcceptBadgeTitle("antigravity")).toContain("Antigravity");
    expect(autoAcceptBadgeTitle("antigravity")).not.toContain("Claude");
  });

  it("the launch reminder says what a resumed session really does, per agent", () => {
    expect(autoAcceptFreshOnlyReminder("codex")).toContain("keeps the mode it last had");
    expect(autoAcceptFreshOnlyReminder("antigravity")).toContain("follows Antigravity's own setting");
    expect(autoAcceptFreshOnlyReminder("claude")).toContain("keeps asking");
  });
});
