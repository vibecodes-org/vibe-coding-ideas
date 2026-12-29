import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { useKeyboardShortcut } from "./use-keyboard-shortcut";

function fireKeydown(opts: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  target?: HTMLElement;
}) {
  const event = new KeyboardEvent("keydown", {
    key: opts.key,
    metaKey: opts.metaKey ?? false,
    ctrlKey: opts.ctrlKey ?? false,
    altKey: opts.altKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    bubbles: true,
    cancelable: true,
  });
  if (opts.target) {
    Object.defineProperty(event, "target", { value: opts.target, configurable: true });
    opts.target.dispatchEvent(event);
  } else {
    window.dispatchEvent(event);
  }
  return event;
}

describe("useKeyboardShortcut", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("fires the handler on Cmd+B", () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+b", handler));

    fireKeydown({ key: "b", metaKey: true });

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("fires the handler on Ctrl+B", () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+b", handler));

    fireKeydown({ key: "b", ctrlKey: true });

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("preventDefault is called", () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+b", handler));

    const event = fireKeydown({ key: "b", metaKey: true });

    expect(event.defaultPrevented).toBe(true);
  });

  it("does NOT fire on plain B (no modifier)", () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+b", handler));

    fireKeydown({ key: "b" });

    expect(handler).not.toHaveBeenCalled();
  });

  it("does NOT fire when typing in an input", () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+b", handler));

    const input = document.createElement("input");
    document.body.appendChild(input);
    fireKeydown({ key: "b", metaKey: true, target: input });

    expect(handler).not.toHaveBeenCalled();
  });

  it("does NOT fire when typing in a textarea", () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+b", handler));

    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    fireKeydown({ key: "b", metaKey: true, target: textarea });

    expect(handler).not.toHaveBeenCalled();
  });

  it("does NOT fire on contenteditable", () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+b", handler));

    const div = document.createElement("div");
    div.setAttribute("contenteditable", "true");
    document.body.appendChild(div);
    fireKeydown({ key: "b", metaKey: true, target: div });

    expect(handler).not.toHaveBeenCalled();
  });

  it("cleans up the listener on unmount", () => {
    const handler = vi.fn();
    const { unmount } = renderHook(() => useKeyboardShortcut("mod+b", handler));

    unmount();
    fireKeydown({ key: "b", metaKey: true });

    expect(handler).not.toHaveBeenCalled();
  });

  it("calls the latest handler when the handler reference changes", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(
      ({ h }: { h: () => void }) => useKeyboardShortcut("mod+b", h),
      { initialProps: { h: first } }
    );

    rerender({ h: second });
    fireKeydown({ key: "b", metaKey: true });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Cmd", { metaKey: true }],
    ["Ctrl", { ctrlKey: true }],
  ])("fires a mod+k handler on %s+K and ignores B", (_name, mod) => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+k", handler));

    fireKeydown({ key: "b", ...mod });
    expect(handler).not.toHaveBeenCalled();

    const event = fireKeydown({ key: "K", ...mod });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("does NOT fire mod+b on K", () => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+b", handler));

    fireKeydown({ key: "k", metaKey: true });

    expect(handler).not.toHaveBeenCalled();
  });

  it.each(["input", "textarea"])("does NOT fire mod+k while typing in a %s", (tag) => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcut("mod+k", handler));

    const field = document.createElement(tag);
    document.body.appendChild(field);
    const event = fireKeydown({ key: "k", ctrlKey: true, target: field });

    expect(handler).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  describe("in the in-app terminal", () => {
    function terminalInput() {
      const textarea = document.createElement("textarea");
      textarea.className = "xterm-helper-textarea";
      return document.body.appendChild(textarea);
    }

    it.each(["k", "K"])("fires on Cmd+%s when asked to work in the terminal", (key) => {
      const handler = vi.fn();
      renderHook(() => useKeyboardShortcut("mod+k", handler, { inTerminal: true }));

      const event = fireKeydown({ key, metaKey: true, target: terminalInput() });

      expect(handler).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
    });

    it.each([
      ["Ctrl+K", { ctrlKey: true }],
      ["Ctrl+Cmd+K", { ctrlKey: true, metaKey: true }],
      ["Cmd+Shift+K", { metaKey: true, shiftKey: true }],
      ["Cmd+Option+K", { metaKey: true, altKey: true }],
    ])("leaves %s to the terminal", (_name, mods) => {
      const handler = vi.fn();
      renderHook(() => useKeyboardShortcut("mod+k", handler, { inTerminal: true }));

      const event = fireKeydown({ key: "k", ...mods, target: terminalInput() });

      expect(handler).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    it("still ignores other text boxes", () => {
      const handler = vi.fn();
      renderHook(() => useKeyboardShortcut("mod+k", handler, { inTerminal: true }));

      const comment = document.body.appendChild(document.createElement("textarea"));
      const event = fireKeydown({ key: "k", metaKey: true, target: comment });

      expect(handler).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    it("leaves a shortcut that did not ask, such as Cmd+B, to the terminal", () => {
      const handler = vi.fn();
      renderHook(() => useKeyboardShortcut("mod+b", handler));

      fireKeydown({ key: "b", metaKey: true, target: terminalInput() });

      expect(handler).not.toHaveBeenCalled();
    });
  });
});
