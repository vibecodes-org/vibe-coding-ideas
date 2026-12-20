import { describe, it, expect, vi } from "vitest";
import { verifyAndSniffChatPictures } from "./pictures-server";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

const IDEA = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const PATH = `${IDEA}/${USER}/33333333-3333-4333-8333-333333333333.png`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function client(bytes: Uint8Array | null) {
  const remove = vi.fn(async () => ({ error: null }));
  return {
    remove,
    c: {
      storage: {
        from: () => ({
          info: async () => ({ data: { contentType: "image/png", size: 12 }, error: null }),
          download: async () => (bytes ? { data: { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }, error: null } : { data: null, error: { message: "x" } }),
          remove,
        }),
      },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
  };
}

describe("verifyAndSniffChatPictures", () => {
  it("accepts a real PNG", async () => {
    const { c } = client(PNG);
    const out = await verifyAndSniffChatPictures(c, IDEA, USER, [{ path: PATH, name: "a.png" }]);
    expect(out).toHaveLength(1);
  });
  it("removes the file when the first bytes are not a PNG", async () => {
    const { c, remove } = client(new TextEncoder().encode("<svg xmlns=...></svg>"));
    await expect(verifyAndSniffChatPictures(c, IDEA, USER, [{ path: PATH, name: "a.png" }])).rejects.toThrow(/not the kind of picture/);
    expect(remove).toHaveBeenCalledWith([PATH]);
  });
  it("removes the file when it cannot be read back", async () => {
    const { c, remove } = client(null);
    await expect(verifyAndSniffChatPictures(c, IDEA, USER, [{ path: PATH, name: "a.png" }])).rejects.toThrow(/did not finish uploading/);
    expect(remove).toHaveBeenCalled();
  });
});
