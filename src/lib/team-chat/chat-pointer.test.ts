import { describe, it, expect } from "vitest";
import { CHAT_POINTER_KEY, chatPointerSeen, markChatPointerSeen } from "./chat-pointer";

const throwing = () => {
  throw new Error("blocked");
};

describe("the first-time pointer's memory", () => {
  it("is not seen when nothing is stored, and seen once stored", () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(chatPointerSeen(store)).toBe(false);
    markChatPointerSeen(store);
    expect(data.get(CHAT_POINTER_KEY)).toBe("1");
    expect(chatPointerSeen(store)).toBe(true);
  });
  it("a store that cannot be read counts as seen (never nags)", () => {
    expect(chatPointerSeen({ getItem: throwing })).toBe(true);
  });
  it("a store that cannot be written to is ignored without breaking", () => {
    expect(() => markChatPointerSeen({ setItem: throwing })).not.toThrow();
  });
});
