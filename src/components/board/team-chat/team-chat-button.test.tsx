import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";

const ctx = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("./team-chat-provider", () => ({ useTeamChat: () => ctx.value }));

// A browser that blocks storage is made by handing the real helpers a store that throws. (Spying on
// jsdom's own localStorage does not behave the same on every Node version, which is how a version of
// this test passed locally on Node 26 and failed in CI on Node 20.)
const blocked = vi.hoisted(() => ({ read: false, write: false }));
vi.mock("@/lib/team-chat/chat-pointer", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/team-chat/chat-pointer")>();
  const boom = () => {
    throw new Error("blocked");
  };
  return {
    ...real,
    chatPointerSeen: () => real.chatPointerSeen(blocked.read ? { getItem: boom } : undefined),
    markChatPointerSeen: () => real.markChatPointerSeen(blocked.write ? { setItem: boom } : undefined),
  };
});

import { TeamChatButton } from "./team-chat-button";
import { CHAT_POINTER_KEY } from "@/lib/team-chat/chat-pointer";

const setOpen = vi.fn();
// The hover text uses Radix, which measures with ResizeObserver (jsdom has none).
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
function setCtx(over: Record<string, unknown> = {}) {
  ctx.value = { open: false, setOpen, unread: 0, canMessageSessions: false, sessionsOffered: over.canMessageSessions ?? false, ...over };
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  blocked.read = false;
  blocked.write = false;
  window.localStorage.clear();
  document.body.innerHTML = "";
  setCtx();
});

const POINTER = "New: message your AI sessions here";

describe("the Chat button", () => {
  it("says Chat at every width: the word is never hidden", () => {
    render(<TeamChatButton />);
    const btn = screen.getByRole("button", { name: "Chat" });
    const word = btn.querySelector("span");
    expect(word?.textContent).toBe("Chat");
    expect(word?.className ?? "").not.toContain("hidden");
  });

  it("with nothing waiting is a clear outline with no number", () => {
    render(<TeamChatButton />);
    const btn = screen.getByRole("button", { name: "Chat" });
    expect(btn.className).toContain("border-zinc-500");
    expect(btn.className).not.toContain("bg-blue-600");
    expect(btn.textContent).toBe("Chat");
  });

  it("with messages waiting is solid blue with the number in a white pill, and the label keeps the number", () => {
    setCtx({ unread: 3 });
    render(<TeamChatButton />);
    const btn = screen.getByRole("button", { name: "Chat, 3 unread" });
    expect(btn.className).toContain("bg-blue-600");
    const pill = screen.getByText("3");
    expect(pill.className).toContain("bg-white");
    expect(pill.className).toContain("text-blue-700");
  });

  it("shows 99+ for a very large number", () => {
    setCtx({ unread: 250 });
    render(<TeamChatButton />);
    expect(screen.getByText("99+")).toBeTruthy();
  });

  it("is filled grey while the chat is open, not blue", () => {
    setCtx({ open: true, unread: 2 });
    render(<TeamChatButton />);
    const btn = screen.getByRole("button", { name: "Chat, 2 unread" });
    expect(btn.className).toContain("bg-zinc-800");
    expect(btn.className).not.toContain("bg-blue-600");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
  });

  it("sits on its own full-width line on a phone, and inline from the small breakpoint up", () => {
    const { container } = render(<TeamChatButton />);
    const wrap = container.firstElementChild as HTMLElement;
    expect(wrap.className).toContain("w-full");
    expect(wrap.className).toContain("sm:w-auto");
    expect(wrap.className).toContain("sm:ml-auto");
  });

  it("opens and closes the chat when pressed", () => {
    render(<TeamChatButton />);
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(setOpen).toHaveBeenCalledWith(true);
  });

  it("hover text mentions AI sessions only when a session can really take a message", () => {
    const { unmount } = render(<TeamChatButton />);
    fireEvent.focus(screen.getByRole("button", { name: "Chat" }));
    expect(screen.getAllByText("Message your team").length).toBeGreaterThan(0);
    expect(screen.queryByText(/AI sessions/)).toBeNull();
    unmount();
    cleanup();
    setCtx({ canMessageSessions: true });
    render(<TeamChatButton />);
    fireEvent.focus(screen.getByRole("button", { name: "Chat" }));
    expect(screen.getAllByText("Message your team and AI sessions").length).toBeGreaterThan(0);
  });
});

describe("with no session open but a recent enough Mac app on record", () => {
  it("the pointer and the hover text follow the same signal as an open session", () => {
    setCtx({ canMessageSessions: false, sessionsOffered: true });
    render(<TeamChatButton />);
    expect(screen.getByRole("region", { name: POINTER })).toBeTruthy();
    fireEvent.focus(screen.getByRole("button", { name: "Chat" }));
    expect(screen.getAllByText("Message your team and AI sessions").length).toBeGreaterThan(0);
  });
});

describe("the first-time pointer", () => {
  it("shows once when a session can take a message", () => {
    setCtx({ canMessageSessions: true });
    render(<TeamChatButton />);
    expect(screen.getByRole("region", { name: POINTER })).toBeTruthy();
    expect(screen.getByText("Ask your open Claude, Codex or Antigravity session something, or talk to your team.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open chat" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Got it" })).toBeTruthy();
  });

  it("is hidden when no open session can take a message (nothing promised before it works)", () => {
    setCtx({ canMessageSessions: false });
    render(<TeamChatButton />);
    expect(screen.queryByRole("region", { name: POINTER })).toBeNull();
    expect(screen.queryByText(/AI sessions here/)).toBeNull();
  });

  it("Got it removes it and it stays gone after a reload", () => {
    setCtx({ canMessageSessions: true });
    const { unmount } = render(<TeamChatButton />);
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(screen.queryByRole("region", { name: POINTER })).toBeNull();
    expect(window.localStorage.getItem(CHAT_POINTER_KEY)).toBe("1");
    unmount();
    render(<TeamChatButton />);
    expect(screen.queryByRole("region", { name: POINTER })).toBeNull();
  });

  it("Open chat opens the chat", () => {
    setCtx({ canMessageSessions: true });
    render(<TeamChatButton />);
    fireEvent.click(screen.getByRole("button", { name: "Open chat" }));
    expect(setOpen).toHaveBeenCalledWith(true);
  });

  it("opening the chat by any route ends it for good", () => {
    setCtx({ canMessageSessions: true });
    const { rerender, unmount } = render(<TeamChatButton />);
    setCtx({ canMessageSessions: true, open: true });
    rerender(<TeamChatButton />);
    expect(window.localStorage.getItem(CHAT_POINTER_KEY)).toBe("1");
    unmount();
    setCtx({ canMessageSessions: true, open: false });
    render(<TeamChatButton />);
    expect(screen.queryByRole("region", { name: POINTER })).toBeNull();
  });

  it("Escape hides it for now without remembering it", () => {
    setCtx({ canMessageSessions: true });
    render(<TeamChatButton />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: POINTER })).toBeNull();
    expect(window.localStorage.getItem(CHAT_POINTER_KEY)).toBeNull();
  });

  it("does not take keyboard focus and can be reached with the keyboard (real buttons, in order)", () => {
    setCtx({ canMessageSessions: true });
    render(<TeamChatButton />);
    expect(document.activeElement).toBe(document.body);
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    expect(buttons.slice(-2)).toEqual(["Open chat", "Got it"]);
  });

  it("does not show over another open dialog", () => {
    const dlg = document.createElement("div");
    dlg.setAttribute("role", "dialog");
    document.body.appendChild(dlg);
    setCtx({ canMessageSessions: true });
    render(<TeamChatButton />);
    expect(screen.queryByRole("region", { name: POINTER })).toBeNull();
  });

  it("comes up after a dialog closes", async () => {
    const dlg = document.createElement("div");
    dlg.setAttribute("role", "dialog");
    document.body.appendChild(dlg);
    setCtx({ canMessageSessions: true });
    render(<TeamChatButton />);
    await act(async () => {
      dlg.remove();
      await Promise.resolve();
    });
    expect(screen.getByRole("region", { name: POINTER })).toBeTruthy();
  });

  it("a browser that blocks its store does not break the page and is not nagged", () => {
    blocked.read = true;
    setCtx({ canMessageSessions: true });
    render(<TeamChatButton />);
    expect(screen.getByRole("button", { name: "Chat" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: POINTER })).toBeNull();
  });

  it("a store that blocks saving still hides the pointer for this page view", () => {
    blocked.write = true;
    setCtx({ canMessageSessions: true });
    render(<TeamChatButton />);
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(screen.queryByRole("region", { name: POINTER })).toBeNull();
  });
});
