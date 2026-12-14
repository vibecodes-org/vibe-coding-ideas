import { describe, it, expect } from "vitest";
import { buildChatEntries } from "./deleted-runs";
import type { TeamChatMessageRow } from "@/lib/team-chat/post";

function msg(id: string, opts: { deleted?: boolean; author?: string; at?: string } = {}): TeamChatMessageRow {
  return {
    id,
    idea_id: "i",
    author_id: opts.author ?? "u1",
    body: opts.deleted ? "" : `body ${id}`,
    mentions: [],
    posted_via: "board",
    created_at: opts.at ?? "2026-12-10T10:00:00Z",
    edited_at: null,
    deleted_at: opts.deleted ? "2026-12-10T11:00:00Z" : null,
  } as unknown as TeamChatMessageRow;
}

const kinds = (e: ReturnType<typeof buildChatEntries>) =>
  e.map((x) => (x.kind === "deleted-run" ? `run${x.messages.length}` : x.message.id));

describe("buildChatEntries", () => {
  it("leaves a single deleted message as a normal message", () => {
    expect(kinds(buildChatEntries([msg("a"), msg("b", { deleted: true }), msg("c")]))).toEqual(["a", "b", "c"]);
  });
  it("collapses two or more deleted messages into one run", () => {
    const items = [msg("a"), ...Array.from({ length: 9 }, (_, i) => msg(`d${i}`, { deleted: true })), msg("c")];
    expect(kinds(buildChatEntries(items))).toEqual(["a", "run9", "c"]);
  });
  it("collapses across different authors", () => {
    const items = [msg("a", { deleted: true, author: "u1" }), msg("b", { deleted: true, author: "u2" })];
    expect(kinds(buildChatEntries(items))).toEqual(["run2"]);
  });
  it("a live message splits two deleted ones", () => {
    const items = [msg("a", { deleted: true }), msg("b"), msg("c", { deleted: true })];
    expect(kinds(buildChatEntries(items))).toEqual(["a", "b", "c"]);
  });
  it("re-groups when another message in the run is deleted live", () => {
    const before = [msg("a", { deleted: true }), msg("b"), msg("c", { deleted: true })];
    expect(kinds(buildChatEntries(before))).toEqual(["a", "b", "c"]);
    const after = [msg("a", { deleted: true }), msg("b", { deleted: true }), msg("c", { deleted: true })];
    expect(kinds(buildChatEntries(after))).toEqual(["run3"]);
  });
  it("splits at a new day so the day line still shows", () => {
    const items = [
      msg("a", { deleted: true, at: "2026-12-09T10:00:00" }),
      msg("b", { deleted: true, at: "2026-12-09T11:00:00" }),
      msg("c", { deleted: true, at: "2026-12-10T10:00:00" }),
      msg("d", { deleted: true, at: "2026-12-10T11:00:00" }),
    ];
    const e = buildChatEntries(items);
    expect(kinds(e)).toEqual(["run2", "run2"]);
    expect(e.map((x) => x.newDay)).toEqual([true, true]);
  });
  it("splits at the unread marker and keeps the highlighted message separate", () => {
    const items = [msg("a", { deleted: true }), msg("b", { deleted: true }), msg("c", { deleted: true }), msg("d", { deleted: true })];
    expect(kinds(buildChatEntries(items, { newFromId: "c" }))).toEqual(["run2", "run2"]);
    expect(kinds(buildChatEntries(items, { highlightId: "b" }))).toEqual(["a", "b", "run2"]);
  });
  it("a lone deleted message keeps its neighbour for grouping", () => {
    const items = [msg("a"), msg("b", { deleted: true })];
    const e = buildChatEntries(items);
    expect(e[1].kind === "message" && e[1].prev?.id).toBe("a");
  });
});
