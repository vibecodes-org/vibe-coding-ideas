import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { fakeSupabase } from "@/test/fake-supabase";

let db: ReturnType<typeof fakeSupabase>;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => ({ user: { id: "me" }, supabase: db.client }),
}));
const feedProps = vi.fn();
vi.mock("@/components/ideas/idea-feed", () => ({
  IdeaFeed: (props: unknown) => {
    feedProps(props);
    return null;
  },
}));

import FeedPage from "./page";

describe("ideas feed search", () => {
  it.each(["a, b", "(draft)", "100%", "a_b", "C:\\x", '"quoted"', "user's"])(
    "searches for %s as plain text",
    async (q) => {
      db = fakeSupabase({});
      await FeedPage({ searchParams: Promise.resolve({ q, view: "all" }) });
      const feed = db.calls.find((c) => c.table === "ideas" && c.columns?.startsWith("*"))!;
      const [or] = feed.filters.filter(([name]) => name === "or").map(([, value]) => value as string);
      // The word is quoted, so its commas and brackets cannot split the filter.
      expect(or).toMatch(/^title\.ilike\."%(?:\\.|[^"\\])*%",description\.ilike\."%(?:\\.|[^"\\])*%"$/);
      const value = or.slice('title.ilike."'.length, or.indexOf('",description.ilike.'));
      // Undo the filter quoting, then the pattern escaping: what was typed comes back.
      const pattern = value.replace(/\\(.)/g, "$1");
      expect(pattern.slice(1, -1).replace(/\\(.)/g, "$1")).toBe(q);
    }
  );
});

describe("ideas feed limited to public ideas", () => {
  /** Which visibility each of the two ideas queries asks for, and what the feed is told. */
  async function open(params: Record<string, string>, savedView?: string) {
    db = fakeSupabase({
      tables: { users: () => ({ data: { feed_preferences: savedView ? { view: savedView } : {} } }) },
    });
    renderToStaticMarkup(await FeedPage({ searchParams: Promise.resolve(params) }));
    const visibility = (columns: string) =>
      db.calls
        .find((c) => c.table === "ideas" && c.columns?.startsWith(columns))!
        .filters.filter(([name, args]) => name === "eq" && (args as string[])[0] === "visibility")
        .map(([, args]) => (args as string[])[1]);
    const { publicOnly } = feedProps.mock.lastCall![0] as { publicOnly: boolean };
    return { list: visibility("*"), tags: visibility("tags"), publicOnly };
  }
  const LIMITED = { list: ["public"], tags: ["public"], publicOnly: true };
  const EVERYTHING = { list: [], tags: [], publicOnly: false };

  it("limits the list and the tag buttons, with other filters on too", async () => {
    expect(await open({ view: "all", visibility: "public" })).toEqual(LIMITED);
    expect(
      await open({ view: "all", visibility: "public", q: "bill", tag: "web", status: "open", sort: "popular", page: "2" })
    ).toEqual(LIMITED);
  });

  it("limits whatever tab was saved, because the link names the All tab", async () => {
    expect(await open({ view: "all", visibility: "public" }, "mine")).toEqual(LIMITED);
  });

  it.each([
    ["nothing asks for it", { view: "all" }],
    ["My Ideas", { view: "mine", visibility: "public" }],
    ["Collaborating", { view: "collaborating", visibility: "public" }],
    ["private", { view: "all", visibility: "private" }],
    ["an unknown value", { view: "all", visibility: "PUBLIC,private" }],
  ] as [string, Record<string, string>][])("shows everything I can see for %s", async (_, params) => {
    expect(await open(params)).toEqual(EVERYTHING);
  });
});

describe("ideas feed tab and status: the address first, then what was saved", () => {
  /** Which status and author the list asks for, and what the feed is told. */
  async function open(params: Record<string, string>, saved: { view?: string; status?: string }) {
    db = fakeSupabase({ tables: { users: () => ({ data: { feed_preferences: saved } }) } });
    renderToStaticMarkup(await FeedPage({ searchParams: Promise.resolve(params) }));
    const asked = Object.fromEntries(
      db.calls
        .find((c) => c.table === "ideas" && c.columns?.startsWith("*"))!
        .filters.filter(([name]) => name === "eq")
        .map(([, args]) => args as [string, string])
    );
    const { currentStatus, currentView } = feedProps.mock.lastCall![0] as { currentStatus: string; currentView: string };
    return { status: asked.status, author: asked.author_id, currentStatus, currentView };
  }

  it.each([
    ["with a status saved", { status: "open" }],
    ["with nothing saved", {}],
  ])("status=all is no status, %s", async (_, saved) => {
    const all = { status: undefined, author: undefined, currentStatus: "", currentView: "all" };
    expect(await open({ status: "all" }, saved)).toEqual(all);
    expect(await open({ status: "all", q: "bill", page: "2" }, saved)).toEqual(all);
  });

  it("view=all is every tab, with another tab saved", async () => {
    expect(await open({ view: "all" }, { view: "mine" })).toMatchObject({ author: undefined, currentView: "all" });
  });

  it("an address that leaves them out uses what was saved", async () => {
    const saved = { status: "open", author: "me", currentStatus: "open", currentView: "mine" };
    expect(await open({}, { view: "mine", status: "open" })).toEqual(saved);
    expect(await open({ q: "bill" }, { view: "mine", status: "open" })).toEqual(saved);
  });

  it("an address that names them beats what was saved", async () => {
    expect(await open({ view: "mine", status: "open" }, { view: "collaborating", status: "completed" })).toEqual({
      status: "open",
      author: "me",
      currentStatus: "open",
      currentView: "mine",
    });
    expect(await open({ view: "collaborating" }, { view: "mine" })).toMatchObject({ currentView: "collaborating" });
  });
});
