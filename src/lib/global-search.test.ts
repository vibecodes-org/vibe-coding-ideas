import { describe, it, expect } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import {
  parseGlobalQuery,
  orTitleDescription,
  titleHasEvery,
  loadMyProjects,
  searchEverything,
  type MyProject,
} from "./global-search";
import { likePattern } from "./text-filter";

const text = (raw: string) => {
  const q = parseGlobalQuery(raw);
  if (q.kind !== "text") throw new Error(`expected a text query for ${raw}, got ${q.kind}`);
  return q;
};

describe("parseGlobalQuery", () => {
  it.each(["", "   ", "a", "#"])("shows the opening hint for %j", (raw) => {
    expect(parseGlobalQuery(raw).kind).toBe("idle");
  });

  it("searches a single digit, as a number or as text", () => {
    expect(text("4")).toMatchObject({ words: ["4"], number: 4 });
  });

  it.each([
    ["#4", 4],
    ["#42", 42],
    ["  #42  ", 42],
  ])("treats %j as that card number only", (raw, number) => {
    expect(parseGlobalQuery(raw)).toMatchObject({ kind: "number", number });
  });

  it("treats plain digits as a number and as text", () => {
    expect(text("42")).toMatchObject({ words: ["42"], number: 42 });
  });

  it("treats a number with other words as words", () => {
    expect(text("#42 fix")).toMatchObject({ words: ["#42", "fix"], number: null });
  });

  it("splits on spaces and drops repeated words whatever their capitals", () => {
    expect(text("  Fix   the fix\tTHE bar ").words).toEqual(["Fix", "the", "bar"]);
  });

  it("keeps at most 8 words", () => {
    expect(text("a b c d e f g h i j").words).toEqual(["a", "b", "c", "d", "e", "f", "g", "h"]);
  });

  it("reads at most 100 characters", () => {
    expect(text("x".repeat(150)).words[0]).toHaveLength(100);
  });

  it("keeps the typed text, trimmed, for the public search link", () => {
    expect(text("  a, b ").text).toBe("a, b");
  });
});

// Each punctuation example from the plan, with the exact filter text it becomes.
const PUNCTUATION: [string, string][] = [
  ["100%", String.raw`%100\%%`],
  ["a_b", String.raw`%a\_b%`],
  [String.raw`C:\x`, String.raw`%C:\\x%`],
  ['"quoted"', '%"quoted"%'],
  ["a,", "%a,%"],
  ["(draft)", "%(draft)%"],
  ["user's", "%user's%"],
  ["a*b", "%a_b%"],
];

describe("likePattern", () => {
  it.each(PUNCTUATION)("keeps %j as text", (word, pattern) => {
    expect(likePattern(word)).toBe(pattern);
  });
});

describe("orTitleDescription", () => {
  it.each(PUNCTUATION)("quotes %j so it cannot change the query", (word, pattern) => {
    const quoted = `"${pattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    expect(orTitleDescription(word)).toBe(`title.ilike.${quoted},description.ilike.${quoted}`);
  });

  it("spells out one awkward case in full", () => {
    expect(orTitleDescription('a"),id.not.is.null')).toBe(
      String.raw`title.ilike."%a\"),id.not.is.null%",description.ilike."%a\"),id.not.is.null%"`
    );
  });
});

describe("titleHasEvery", () => {
  it("wants every word, in any order, ignoring capitals", () => {
    expect(titleHasEvery("Fix the Search Bar", ["bar", "FIX"])).toBe(true);
    expect(titleHasEvery("Fix the Search Bar", ["bar", "nope"])).toBe(false);
  });

  it("reads * as any one character and everything else as text", () => {
    expect(titleHasEvery("axb", ["a*b"])).toBe(true);
    expect(titleHasEvery("ab", ["a*b"])).toBe(false);
    expect(titleHasEvery("(draft) a.b", ["(draft)", "a.b"])).toBe(true);
    expect(titleHasEvery("axb", ["a.b"])).toBe(false);
  });
});

// ---------------------------------------------------------------------------

const ME = "user-me";

const project = (id: string, title: string, extra: Partial<MyProject> = {}): MyProject => ({
  id,
  title,
  status: "open",
  updated_at: "2026-01-01T00:00:00Z",
  hasBoard: true,
  ...extra,
});

const card = (
  id: string,
  title: string,
  extra: Partial<{ idea_id: string; task_number: number; archived: boolean; updated_at: string | null }> = {}
) => ({
  id,
  title,
  idea_id: "p1",
  task_number: 1,
  archived: false,
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const has = (call: FakeCall, name: string) => call.filters.some(([f]) => f === name);
const filterArgs = (call: FakeCall, name: string) =>
  call.filters.filter(([f]) => f === name).map(([, args]) => args);

describe("loadMyProjects", () => {
  const row = (id: string, columns: { id: string }[] = [{ id: "c" }]) => ({
    id,
    title: id,
    status: "open",
    updated_at: "2026-01-01T00:00:00Z",
    board_columns: columns,
  });

  it("returns what I own and what I was added to, once each, and notes which have a board", async () => {
    const fake = fakeSupabase({
      tables: {
        ideas: (call) =>
          has(call, "eq") ? { data: [row("mine"), row("both", [])] } : { data: [row("shared")] },
        collaborators: () => ({ data: [{ idea_id: "shared" }, { idea_id: "both" }] }),
      },
    });

    const projects = await loadMyProjects(fake.client, ME);

    expect(projects.map((p) => [p.id, p.hasBoard])).toEqual([
      ["mine", true],
      ["both", false],
      ["shared", true],
    ]);
    // Both lookups are about me and nobody else.
    for (const call of fake.calls) {
      if (call.table === "collaborators") expect(filterArgs(call, "eq")).toEqual([["user_id", ME]]);
      else if (has(call, "eq")) expect(filterArgs(call, "eq")).toEqual([["author_id", ME]]);
      else expect(filterArgs(call, "in")).toEqual([["id", ["shared"]]]);
    }
  });

  it.each(["ideas", "collaborators"])("throws when the %s lookup fails", async (table) => {
    const fake = fakeSupabase({
      tables: {
        ideas: () => ({ data: [] }),
        collaborators: () => ({ data: [] }),
        [table]: () => ({ error: { message: "boom" } }),
      },
    });
    await expect(loadMyProjects(fake.client, ME)).rejects.toThrow("boom");
  });
});

/** A database double for searchEverything: which rows each kind of query answers. */
function searchDb(rows: { ideas?: unknown[]; title?: unknown[]; any?: unknown[]; numbered?: unknown[] }) {
  return fakeSupabase({
    tables: {
      ideas: () => ({ data: rows.ideas ?? [] }),
      board_tasks: (call) => {
        if (has(call, "eq")) return { data: rows.numbered ?? [] };
        if (has(call, "ilike")) return { data: rows.title ?? [] };
        return { data: rows.any ?? [] };
      },
    },
  });
}

describe("searchEverything", () => {
  const projects = [project("p1", "Garden planner"), project("p2", "Recipe box")];

  it("asks for nothing when I have no projects", async () => {
    const fake = searchDb({});
    const results = await searchEverything(fake.client, { projects: [], query: text("fix") });
    expect(results).toEqual({ boards: [], ideas: [], cards: [], moreCards: false });
    expect(fake.calls).toHaveLength(0);
  });

  it("limits every card and idea query to my own projects", async () => {
    const fake = searchDb({});
    await searchEverything(fake.client, { projects, query: text("42") });
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      const column = call.table === "ideas" ? "id" : "idea_id";
      expect(filterArgs(call, "in")).toEqual([[column, ["p1", "p2"]]]);
    }
  });

  it("splits a long project list so no query is silently cut short", async () => {
    const many = Array.from({ length: 250 }, (_, i) => project(`p${i}`, `P ${i}`));
    const fake = searchDb({});
    await searchEverything(fake.client, { projects: many, query: text("fix") });
    const sizes = fake.calls
      .filter((c) => c.table === "ideas")
      .map((c) => (filterArgs(c, "in")[0] as [string, string[]])[1].length);
    expect(sizes).toEqual([100, 100, 50]);
  });

  it("asks for every word in the title, and separately in title or description", async () => {
    const fake = searchDb({});
    await searchEverything(fake.client, { projects, query: text("login bug") });
    const cardCalls = fake.calls.filter((c) => c.table === "board_tasks");
    expect(cardCalls.map((c) => filterArgs(c, "ilike"))).toContainEqual([
      ["title", "%login%"],
      ["title", "%bug%"],
    ]);
    expect(cardCalls.map((c) => filterArgs(c, "or"))).toContainEqual([
      orTitleDescription("login"),
      orTitleDescription("bug"),
    ]);
    const ideaCall = fake.calls.find((c) => c.table === "ideas")!;
    expect(filterArgs(ideaCall, "or")).toEqual([orTitleDescription("login"), orTitleDescription("bug")]);
    // Descriptions are never downloaded.
    for (const call of fake.calls) expect(call.columns).not.toContain("description");
    for (const call of cardCalls) expect(filterArgs(call, "limit")).toEqual([21]);
  });

  it("looks only for the number on #42, and shows no boards or ideas", async () => {
    const fake = searchDb({ numbered: [card("a", "Anything", { task_number: 42 })] });
    const query = parseGlobalQuery("#42");
    if (query.kind === "idle") throw new Error("idle");
    const results = await searchEverything(fake.client, {
      projects: [project("p1", "#42 board")],
      query,
    });
    expect(fake.calls.map((c) => c.table)).toEqual(["board_tasks"]);
    expect(filterArgs(fake.calls[0], "eq")).toEqual([["task_number", 42]]);
    expect(results.boards).toEqual([]);
    expect(results.ideas).toEqual([]);
    expect(results.cards.map((c) => c.id)).toEqual(["a"]);
  });

  it("puts the current board's card first for #42, then live, then newest", async () => {
    const fake = searchDb({
      numbered: [
        card("newest-archived", "x", { task_number: 42, archived: true, updated_at: "2026-09-01T00:00:00Z" }),
        card("old", "x", { task_number: 42, updated_at: "2026-02-01T00:00:00Z" }),
        card("new", "x", { task_number: 42, updated_at: "2026-03-01T00:00:00Z" }),
        card("here", "x", { task_number: 42, idea_id: "p2", archived: true }),
      ],
    });
    const query = parseGlobalQuery("#42");
    if (query.kind === "idle") throw new Error("idle");
    const results = await searchEverything(fake.client, { projects, query, currentIdeaId: "p2" });
    expect(results.cards.map((c) => c.id)).toEqual(["here", "new", "old", "newest-archived"]);
  });

  it("puts cards numbered 42 before cards that only mention 42", async () => {
    const fake = searchDb({
      numbered: [card("numbered", "Plain title", { task_number: 42 })],
      title: [card("titled", "Room 42")],
      any: [card("titled", "Room 42"), card("described", "Other", { updated_at: "2026-05-01T00:00:00Z" })],
    });
    const results = await searchEverything(fake.client, { projects, query: text("42") });
    expect(results.cards.map((c) => [c.id, c.inDescription])).toEqual([
      ["numbered", false],
      ["titled", false],
      ["described", true],
    ]);
  });

  it("orders cards: title matches, then live before archived, then newest", async () => {
    const title = [
      card("title-archived", "bug", { archived: true, updated_at: "2026-12-01T00:00:00Z" }),
      card("title-old", "bug", { updated_at: "2026-02-01T00:00:00Z" }),
      card("title-new", "bug", { updated_at: "2026-03-01T00:00:00Z" }),
      card("title-undated", "bug", { updated_at: null }),
    ];
    const fake = searchDb({
      title,
      any: [card("body-newest", "other", { updated_at: "2026-12-20T00:00:00Z" }), ...title],
    });
    const results = await searchEverything(fake.client, { projects, query: text("bug") });
    expect(results.cards.map((c) => c.id)).toEqual([
      "title-new",
      "title-old",
      "title-undated",
      "title-archived",
      "body-newest",
    ]);
    expect(results.cards[0]).toMatchObject({ boardTitle: "Garden planner", ideaId: "p1", number: 1 });
    expect(results.moreCards).toBe(false);
  });

  it.each([
    [20, false],
    [21, true],
  ])("with %i matching cards shows 20 and says whether there are more", async (count, more) => {
    const rows = Array.from({ length: count }, (_, i) => card(`c${i}`, "bug", { task_number: i + 1 }));
    const fake = searchDb({ title: rows, any: rows });
    const results = await searchEverything(fake.client, { projects, query: text("bug") });
    expect(results.cards).toHaveLength(20);
    expect(results.moreCards).toBe(more);
  });

  it("finds boards by title only, up to 5, and only projects that have a board", async () => {
    const list = [
      project("done", "Test archived", { status: "archived", updated_at: "2026-09-01T00:00:00Z" }),
      // Newer than the rest, so only having no board can leave it out.
      project("noboard", "Test no board", { hasBoard: false, updated_at: "2026-08-01T00:00:00Z" }),
      project("other", "Unrelated"),
      ...Array.from({ length: 6 }, (_, i) =>
        project(`t${i}`, `Test ${i}`, { updated_at: `2026-02-0${i + 1}T00:00:00Z` })
      ),
    ];
    const results = await searchEverything(searchDb({}).client, { projects: list, query: text("test") });
    expect(results.boards.map((b) => b.ideaId)).toEqual(["t5", "t4", "t3", "t2", "t1"]);
  });

  it("lists ideas with title matches first and says when only the description matched", async () => {
    const idea = (id: string, title: string, updated_at = "2026-01-01T00:00:00Z") => ({
      id,
      title,
      status: "open",
      updated_at,
    });
    const fake = searchDb({
      ideas: [idea("body", "Other", "2026-12-01T00:00:00Z"), idea("titled", "Weekly menu")],
    });
    const results = await searchEverything(fake.client, { projects, query: text("menu") });
    expect(results.ideas).toEqual([
      { ideaId: "titled", title: "Weekly menu", inDescription: false },
      { ideaId: "body", title: "Other", inDescription: true },
    ]);
  });

  it.each(["ideas", "board_tasks"])("fails the whole search when the %s query fails", async (table) => {
    const fake = fakeSupabase({
      tables: {
        ideas: () => ({ data: [] }),
        board_tasks: () => ({ data: [] }),
        [table]: () => ({ error: { message: "no connection" } }),
      },
    });
    await expect(searchEverything(fake.client, { projects, query: text("fix") })).rejects.toThrow(
      "no connection"
    );
  });
});
