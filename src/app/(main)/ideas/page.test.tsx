import { describe, it, expect, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

let db: ReturnType<typeof fakeSupabase>;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => ({ user: { id: "me" }, supabase: db.client }),
}));
vi.mock("@/components/ideas/idea-feed", () => ({ IdeaFeed: () => null }));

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
