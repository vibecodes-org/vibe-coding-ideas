import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSupabase = { auth: { getUser: vi.fn() }, from: vi.fn() };

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mockSupabase }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { removeCollaborator } from "./collaborators";

function setup(deleteResult: { data: unknown; error: unknown }) {
  mockSupabase.auth.getUser.mockResolvedValue({ data: { user: { id: "owner" } } });
  mockSupabase.from.mockImplementation((table: string) => {
    if (table === "ideas") {
      return {
        select: () => ({
          eq: () => ({ single: async () => ({ data: { author_id: "owner" } }) }),
        }),
      };
    }
    return {
      delete: () => ({
        eq: () => ({ eq: () => ({ select: async () => deleteResult }) }),
      }),
    };
  });
}

describe("removeCollaborator", () => {
  beforeEach(() => vi.clearAllMocks());

  it("succeeds when a row was deleted", async () => {
    setup({ data: [{ id: "c1" }], error: null });
    await expect(removeCollaborator("idea", "u1")).resolves.toBeUndefined();
  });

  it("throws when the database reports an error", async () => {
    setup({ data: null, error: { message: "boom" } });
    await expect(removeCollaborator("idea", "u1")).rejects.toThrow("boom");
  });

  it("throws when no row was deleted, instead of looking like success", async () => {
    setup({ data: [], error: null });
    await expect(removeCollaborator("idea", "u1")).rejects.toThrow(/not removed/i);
  });
});
