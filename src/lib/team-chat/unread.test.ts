import { describe, it, expect } from "vitest";
import { countsAsUnread } from "./unread";

describe("countsAsUnread", () => {
  it("is false for what I typed myself", () => {
    expect(countsAsUnread({ author_id: "me", posted_via: "board" }, "me")).toBe(false);
    expect(countsAsUnread({ author_id: "me", posted_via: "agent" }, "me")).toBe(false);
  });
  it("is true for what I sent from Telegram (I have not seen it on the website)", () => {
    expect(countsAsUnread({ author_id: "me", posted_via: "telegram" }, "me")).toBe(true);
    expect(countsAsUnread({ author_id: "sam", posted_via: "telegram" }, "me")).toBe(true);
  });
  it("is true for my own AI session's posts", () => {
    expect(countsAsUnread({ author_id: "me", posted_via: "ai_session" }, "me")).toBe(true);
  });
  it("is true for other people and agents", () => {
    expect(countsAsUnread({ author_id: "sam", posted_via: "board" }, "me")).toBe(true);
    expect(countsAsUnread({ author_id: "bot", posted_via: "agent" }, "me")).toBe(true);
  });
});
