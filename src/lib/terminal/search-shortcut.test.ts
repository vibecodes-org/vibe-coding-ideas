// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { isTerminalInput, isTerminalSearchShortcut } from "./search-shortcut";

const key = (init: Partial<KeyboardEventInit> = {}) => ({
  key: "k",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...init,
});

describe("isTerminalSearchShortcut", () => {
  it.each([["k"], ["K"]])("matches Cmd+%s on its own", (letter) => {
    expect(isTerminalSearchShortcut(key({ key: letter, metaKey: true }))).toBe(true);
  });

  it.each([
    ["K alone", {}],
    ["Ctrl+K", { ctrlKey: true }],
    ["Ctrl+Cmd+K", { ctrlKey: true, metaKey: true }],
    ["Cmd+Shift+K", { metaKey: true, shiftKey: true }],
    ["Cmd+Option+K", { metaKey: true, altKey: true }],
    ["Cmd+B", { metaKey: true, key: "b" }],
  ])("does not match %s", (_name, init) => {
    expect(isTerminalSearchShortcut(key(init))).toBe(false);
  });
});

describe("isTerminalInput", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("knows the real terminal's input (its class name comes from xterm)", () => {
    const terminal = new Terminal();
    terminal.open(document.body.appendChild(document.createElement("div")));
    expect(isTerminalInput(terminal.textarea!)).toBe(true);
    terminal.dispose();
  });

  it("is false for ordinary boxes, nothing, and the window", () => {
    expect(isTerminalInput(document.createElement("textarea"))).toBe(false);
    expect(isTerminalInput(document.createElement("input"))).toBe(false);
    expect(isTerminalInput(null)).toBe(false);
    expect(isTerminalInput(window)).toBe(false);
  });
});
