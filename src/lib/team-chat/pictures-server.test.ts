import { describe, it, expect, vi } from "vitest";
import { verifyChatPictures, removeChatPictureFiles } from "./pictures-server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

const IDEA = "11111111-1111-1111-1111-111111111111";
const ME = "22222222-2222-2222-2222-222222222222";
const OTHER = "33333333-3333-3333-3333-333333333333";

function fake(infoByPath: Record<string, { size?: number; contentType?: string } | null>) {
  const remove = vi.fn().mockResolvedValue({ error: null });
  const info = vi.fn(async (path: string) => {
    const v = infoByPath[path];
    return v ? { data: v, error: null } : { data: null, error: { message: "not found" } };
  });
  const client = { storage: { from: () => ({ info, remove }) } } as unknown as SupabaseClient<Database>;
  return { client, info, remove };
}

describe("verifyChatPictures", () => {
  it("takes size and kind from storage, not from the browser", async () => {
    const path = `${IDEA}/${ME}/a.png`;
    const { client } = fake({ [path]: { size: 1234, contentType: "image/png" } });
    const out = await verifyChatPictures(client, IDEA, ME, [{ path, name: "../../shot.png", ...({ size: 1, mime: "text/html" } as object) }]);
    expect(out).toEqual([{ path, name: "shot.png", mime: "image/png", size: 1234 }]);
  });

  it("refuses a path in another project or another person's folder", async () => {
    const { client, info } = fake({});
    await expect(verifyChatPictures(client, IDEA, ME, [{ path: `${IDEA}/${OTHER}/a.png`, name: "a.png" }])).rejects.toThrow(/not from this project/);
    await expect(verifyChatPictures(client, IDEA, ME, [{ path: `${OTHER}/${ME}/a.png`, name: "a.png" }])).rejects.toThrow(/not from this project/);
    expect(info).not.toHaveBeenCalled();
  });

  it("refuses a file that is not in storage", async () => {
    const path = `${IDEA}/${ME}/missing.png`;
    const { client } = fake({ [path]: null });
    await expect(verifyChatPictures(client, IDEA, ME, [{ path, name: "x.png" }])).rejects.toThrow(/did not finish uploading/);
  });

  it("refuses the wrong kind or too big", async () => {
    const a = `${IDEA}/${ME}/a.svg`;
    const b = `${IDEA}/${ME}/b.png`;
    const { client } = fake({ [a]: { size: 10, contentType: "image/svg+xml" }, [b]: { size: 51 * 1024 * 1024, contentType: "image/png" } });
    await expect(verifyChatPictures(client, IDEA, ME, [{ path: a, name: "a" }])).rejects.toThrow(/PNG, JPEG, GIF or WebP/);
    await expect(verifyChatPictures(client, IDEA, ME, [{ path: b, name: "b" }])).rejects.toThrow(/50 MB or less/);
  });

  it("refuses more than 10", async () => {
    const { client } = fake({});
    const refs = Array.from({ length: 11 }, (_, i) => ({ path: `${IDEA}/${ME}/${i}.png`, name: "x" }));
    await expect(verifyChatPictures(client, IDEA, ME, refs)).rejects.toThrow(/up to 10/);
  });
});

describe("removeChatPictureFiles", () => {
  it("removes the files and never throws", async () => {
    const { client, remove } = fake({});
    await removeChatPictureFiles(client, ["a", "b"]);
    expect(remove).toHaveBeenCalledWith(["a", "b"]);
    remove.mockRejectedValueOnce(new Error("boom"));
    await expect(removeChatPictureFiles(client, ["a"])).resolves.toBeUndefined();
  });
});
