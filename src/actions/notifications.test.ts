import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath }));

const fake = fakeSupabase({
  tables: { bot_profiles: () => ({ data: [{ id: "bot-1" }], error: null }) },
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: fake.client.from,
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
  }),
}));

import { markAllAgentNotificationsRead, markAllNotificationsRead, markNotificationsRead } from "./notifications";

// Card 677c6ddf: clearing any path's data here made the page in front of the
// person reload its data too. The bell keeps its own list and count.
describe("marking notifications as read never reloads the page's data", () => {
  beforeEach(() => void (fake.calls.length = 0));

  it.each([
    ["one", () => markNotificationsRead(["n1"])],
    ["all", markAllNotificationsRead],
    ["all of the agents'", markAllAgentNotificationsRead],
  ])("%s", async (_, mark) => {
    await mark();
    expect(fake.calls.filter((c) => c.op === "update" && c.table === "notifications")).toHaveLength(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
