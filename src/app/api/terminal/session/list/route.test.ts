// The session list carries every field that names a session (card e90cd22f),
// so the chooser, My Sessions and the dock's own tabs read the same name.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const state = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/terminal/session-reap", () => ({ reapExpiredSessions: vi.fn(async () => ({ activeBefore: 0, reapedIds: [] })) }));

import { GET } from "./route";

const ROW: Record<string, unknown> = {
  sid: "s1",
  idea_id: "i1",
  task_id: "t1",
  task_title: "Add a print button",
  machine_label: "Studio Mac",
  cwd: "/Users/me/projects/recipe-box",
  claude_session_id: null,
  display_name: "Holiday menu",
  auto_name: "List sharing",
  created_at: "2026-12-29T14:32:00Z",
  status: "active",
  ended_at: null,
  agent: "codex",
};

beforeEach(() => {
  const fake = fakeSupabase({
    tables: {
      // Only the columns asked for, as the real database answers.
      terminal_sessions: (call) => {
        const asked = (call.columns ?? "").split(",").map((c) => c.trim());
        return { data: [Object.fromEntries(asked.map((c) => [c, ROW[c]]))] };
      },
      ideas: () => ({ data: [{ id: "i1", title: "Recipe Box" }] }),
    },
  });
  state.client = { ...(fake.client as object), auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) } };
});

describe("GET /api/terminal/session/list", () => {
  it("returns the typed name, the automatic name, the card and the start time, each on its own", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).sessions).toEqual([
      expect.objectContaining({
        sid: "s1",
        ideaTitle: "Recipe Box",
        taskId: "t1",
        taskTitle: "Add a print button",
        displayName: "Holiday menu",
        autoName: "List sharing",
        createdAt: "2026-12-29T14:32:00Z",
        agent: "codex",
      }),
    ]);
  });
});
