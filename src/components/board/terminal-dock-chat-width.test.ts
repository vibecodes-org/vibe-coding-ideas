import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { teamChatCoversTerminal } from "./use-terminal-session";
import {
  formatWidthFloorAnnouncement,
  formatThirdPaneWidthBlockedAnnouncement,
  formatWidthFallbackThreeAnnouncement,
} from "@/lib/terminal/split-view";

function setWidth(w: number) {
  Object.defineProperty(window, "innerWidth", { value: w, configurable: true });
}

describe("team chat beside the terminal (full-height chat)", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty("--vc-chat-inset");
    setWidth(1024);
  });

  it("the dock stops at the chat's left edge from 1024px up", () => {
    const src = readFileSync(join(__dirname, "terminal-dock.tsx"), "utf8");
    expect(src).toContain("fixed inset-x-0 bottom-0 z-40 lg:right-[var(--vc-chat-inset,0px)]");
  });

  it("the terminal only skips grabbing focus on a phone with the chat open", () => {
    setWidth(375);
    expect(teamChatCoversTerminal()).toBe(false);
    document.documentElement.style.setProperty("--vc-chat-inset", "380px");
    expect(teamChatCoversTerminal()).toBe(true);
    setWidth(768);
    expect(teamChatCoversTerminal()).toBe(false);
  });

  it("the tabs notices say closing the team chat makes room", () => {
    for (const text of [
      formatWidthFloorAnnouncement("fallback"),
      formatThirdPaneWidthBlockedAnnouncement(),
      formatWidthFallbackThreeAnnouncement(),
    ]) {
      expect(text).toMatch(/team chat is closed/);
    }
  });
});
