import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));

const newest = { user_id: "u1", created_at: "2027-01-02T09:00:00.123456+00:00" };
let saving: { message: string } | null = null;
const fake = fakeSupabase({
  tables: {
    bot_profiles: () => ({ data: [{ id: "bot-1" }], error: null }),
    notifications: ({ op }) => (op === "update" ? { error: saving } : { data: newest, error: null }),
  },
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: fake.client.from,
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
  }),
}));

import { markAllAgentNotificationsRead, markAllNotificationsRead, markNotificationsRead } from "./notifications";

// Card 677c6ddf: clearing any path's data here made the page in front of the
// person reload its data too. The bell keeps its own list and count, and lists drawn
// by the server learn of it from read-notifications.ts.
describe("marking notifications as read", () => {
  beforeEach(() => {
    fake.calls.length = 0;
    saving = null;
  });
  const ways: [string, () => Promise<unknown>][] = [
    ["one", () => markNotificationsRead(["n1"])],
    ["all", markAllNotificationsRead],
    ["all of the agents'", markAllAgentNotificationsRead],
  ];

  it.each(ways)("%s: never reloads the page's data", async (_, mark) => {
    await mark();
    expect(fake.calls.filter((c) => c.op === "update" && c.table === "notifications")).toHaveLength(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each(ways)("%s: a save the database refuses is an error, not a silent success", async (_, mark) => {
    saving = { message: "connection lost" };
    await expect(mark()).rejects.toThrow("connection lost");
  });

  it("all: says which notification was the newest before it saved", async () => {
    expect(await markAllNotificationsRead()).toEqual(newest);
    expect(fake.calls.map((c) => c.op)).toEqual(["select", "update"]);
  });
});
