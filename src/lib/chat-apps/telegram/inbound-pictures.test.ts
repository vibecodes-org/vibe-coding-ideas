import { describe, it, expect, vi } from "vitest";
import { findPicture, saveTelegramPictures } from "./inbound-pictures";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

function db(uploadError: { message: string } | null = null) {
  const upload = vi.fn(async () => ({ error: uploadError }));
  const remove = vi.fn(async () => ({ error: null }));
  return { client: { storage: { from: () => ({ upload, remove }) } } as never, upload, remove };
}
const okCall = vi.fn(async () => ({ kind: "ok" as const, result: { file_path: "photos/1.jpg" } }));
const fetchOf = (bytes: Uint8Array, ok = true) => vi.fn(async () => ({ ok, status: ok ? 200 : 404, arrayBuffer: async () => bytes.buffer })) as unknown as typeof fetch;

describe("findPicture", () => {
  it("takes the largest photo size", () => {
    const r = findPicture({ photo: [{ file_id: "a", file_size: 1 }, { file_id: "b", file_size: 9 }] });
    expect(r).toMatchObject({ kind: "picture", ref: { file_id: "b" } });
  });
  it("tells too big, other and none apart", () => {
    expect(findPicture({ document: { file_id: "d", mime_type: "image/gif", file_size: 30 * 1024 * 1024 } }).kind).toBe("too_big");
    expect(findPicture({ document: { file_id: "d", mime_type: "image/svg+xml" } }).kind).toBe("other");
    expect(findPicture({}).kind).toBe("none");
  });
});

describe("saveTelegramPictures", () => {
  const ref = { file_id: "f", name: "x.png", mime: "image/png", size: 10 };
  it("saves under the sender's folder using the real kind of the bytes", async () => {
    const d = db();
    const out = await saveTelegramPictures(d.client, okCall as never, "idea", "user", [ref], fetchOf(PNG));
    expect(out[0]).toMatchObject({ mime: "image/png", name: "x.png", size: 10 });
    expect(out[0].path).toMatch(/^idea\/user\/[0-9a-f-]{36}\.png$/);
  });
  it("refuses something that is not a picture, whatever it was called", async () => {
    const d = db();
    await expect(saveTelegramPictures(d.client, okCall as never, "i", "u", [ref], fetchOf(new Uint8Array([1, 2, 3, 4])))).rejects.toThrow("not a picture");
    expect(d.upload).not.toHaveBeenCalled();
  });
  it("fails when the download fails, and removes what it already saved", async () => {
    const d = db();
    let n = 0;
    const f = vi.fn(async () => (n++ === 0 ? { ok: true, arrayBuffer: async () => PNG.buffer } : { ok: false, status: 500 })) as unknown as typeof fetch;
    await expect(saveTelegramPictures(d.client, okCall as never, "i", "u", [ref, ref], f)).rejects.toThrow("500");
    expect(d.remove).toHaveBeenCalledTimes(1);
  });
});
