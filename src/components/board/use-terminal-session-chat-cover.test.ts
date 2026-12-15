import { describe, it, expect, afterEach } from "vitest";
import { teamChatCoversTerminal } from "./use-terminal-session";

// The two places that give the terminal the keyboard (on connect and on expand) both ask this,
// so on a phone the chat's message box keeps the keyboard while the chat covers the terminal.
describe("teamChatCoversTerminal", () => {
  const original = window.innerWidth;
  const setWidth = (w: number) => Object.defineProperty(window, "innerWidth", { value: w, configurable: true });
  afterEach(() => {
    setWidth(original);
    document.documentElement.style.removeProperty("--vc-chat-inset");
  });

  it("is true on a phone while the chat is open", () => {
    setWidth(375);
    document.documentElement.style.setProperty("--vc-chat-inset", "0px");
    expect(teamChatCoversTerminal()).toBe(true);
  });

  it("is false on a phone with the chat closed", () => {
    setWidth(375);
    expect(teamChatCoversTerminal()).toBe(false);
  });

  it("is false from 768 up even with the chat open (it sits beside or above the terminal)", () => {
    setWidth(768);
    document.documentElement.style.setProperty("--vc-chat-inset", "420px");
    expect(teamChatCoversTerminal()).toBe(false);
  });
});
