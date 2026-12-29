import { describe, it, expect, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { AWKWARD_TEXTS, readOrFilter } from "@/test/read-or-filter";

let db: ReturnType<typeof fakeSupabase>;
vi.mock("@/lib/auth", () => ({
  requireAuth: async () => ({ user: { id: "me" }, supabase: db.client }),
}));
vi.mock("@/components/members/member-directory", () => ({ MemberDirectory: () => null }));

import MembersPage from "./page";

async function filtersFor(q?: string) {
  db = fakeSupabase({});
  await MembersPage({ searchParams: Promise.resolve({ q }) });
  const list = db.calls.find((c) => c.table === "users" && c.columns?.includes("github_username"))!;
  return list.filters.filter(([name]) => name === "or").map(([, value]) => value as string);
}

describe("members search", () => {
  it.each(["Sam", "sam@exa", ...AWKWARD_TEXTS])("searches names and emails for %j as plain text", async (typed) => {
    const [or, ...rest] = await filtersFor(typed);
    expect(rest).toEqual([]);
    expect(readOrFilter(or)).toEqual([
      { column: "full_name", typed },
      { column: "email", typed },
    ]);
  });

  it("lists everyone when nothing is typed", async () => {
    expect(await filtersFor()).toEqual([]);
  });
});
