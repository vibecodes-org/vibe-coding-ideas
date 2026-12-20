import { describe, it, expect } from "vitest";
import { agentLabel, filterEntries, pickKeyboard, placeholderFor, sessionButtonLabel, type PickEntry } from "./team-picker";
import { orderMentions } from "@/lib/team-chat/mention-order";
import { orderMentionEntries } from "@/components/board/mention-autocomplete";

const entry = (over: Partial<PickEntry> = {}): PickEntry => ({ key: "u12345678", ideaId: "11111111-1111-1111-1111-111111111111", ideaTitle: "Northwind", kind: "agent", mention: "@Atlas", label: "Atlas", ...over });

describe("team picker helpers", () => {
  it("shows an agent's job, but not when it is empty or the same as the name", () => {
    expect(agentLabel("Atlas", "Full Stack Engineer")).toBe("Atlas · Full Stack Engineer");
    expect(agentLabel("Planner", "planner")).toBe("Planner");
    expect(agentLabel("Lens", null)).toBe("Lens");
    expect(agentLabel("Lens", "  ")).toBe("Lens");
  });
  it("names a session the way the bot's 'which one' question does", () => {
    expect(sessionButtonLabel("Claude on Northwind · 3f2a")).toBe("Claude · Northwind · 3f2a");
  });
  it("filters ignoring capitals, anywhere in the name", () => {
    const list = [entry(), entry({ label: "Sam Taylor", mention: "@Sam Taylor", kind: "person" })];
    expect(filterEntries(list, "ATL")).toHaveLength(1);
    expect(filterEntries(list, "ylo")[0].label).toBe("Sam Taylor");
    expect(filterEntries(list, "")).toHaveLength(2);
  });
  it("cuts the reply bar hint to 64 characters", () => {
    expect(placeholderFor(entry())).toBe("Message for Atlas");
    expect(placeholderFor(entry({ mention: `@${"x".repeat(100)}` })).length).toBe(64);
  });
  it("adds the project to a button only across several projects, and keeps every callback under 64 bytes", () => {
    const rows = pickKeyboard("99999999-9999-9999-9999-999999999999", [entry(), entry({ kind: "session", key: "sabcdef01", label: "Claude · Northwind · 3f2a" })], 0, true);
    expect(rows[0][0].text).toBe("Atlas · Northwind");
    expect(rows[1][0].text).toBe("Claude · Northwind · 3f2a");
    expect(rows.flat().every((b) => Buffer.byteLength(b.callback_data) <= 64)).toBe(true);
  });
  it("the website's list and the bot's list share one order: people, sessions, agents", () => {
    const users = [{ id: "a", is_bot: true }, { id: "b", is_bot: false }];
    const shared = orderMentions(users, ["s"]).map((o) => (o.kind === "user" ? o.user.id : o.session));
    expect(shared).toEqual(["b", "s", "a"]);
    expect(orderMentionEntries(users as never, [{ sid: "s" }] as never).map((o) => o.kind)).toEqual(["user", "session", "user"]);
  });
});
