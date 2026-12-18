import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { shrinkForModel, MODEL_PICTURE_MAX_EDGE, MODEL_PICTURE_MAX_BYTES } from "./picture-shrink";

const solid = (w: number, h: number, channels: 3 | 4 = 3) =>
  sharp({ create: { width: w, height: h, channels, background: channels === 4 ? { r: 255, g: 0, b: 0, alpha: 0.5 } : { r: 255, g: 0, b: 0 } } });

function noise(w: number, h: number, channels: 3 | 4 = 3): Buffer {
  const buf = Buffer.alloc(w * h * channels);
  let s = 12345;
  for (let i = 0; i < buf.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    buf[i] = s >> 16;
  }
  return buf;
}

describe("shrinkForModel", () => {
  it("shrinks a 3000x2000 PNG to 1568 on the long edge and returns a readable picture", async () => {
    const png = await solid(3000, 2000).png().toBuffer();
    const out = await shrinkForModel(png);
    const meta = await sharp(out.data).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBe(MODEL_PICTURE_MAX_EDGE);
    expect(["image/png", "image/jpeg"]).toContain(out.mime);
    expect(meta.format).toBe(out.mime === "image/png" ? "png" : "jpeg");
  });

  it("does not enlarge a small picture", async () => {
    const out = await shrinkForModel(await solid(100, 50).png().toBuffer());
    const meta = await sharp(out.data).metadata();
    expect([meta.width, meta.height]).toEqual([100, 50]);
  });

  it("keeps see-through pictures as PNG and turns plain ones into JPEG", async () => {
    const alpha = await shrinkForModel(await solid(200, 200, 4).png().toBuffer());
    expect(alpha.mime).toBe("image/png");
    const plain = await shrinkForModel(await solid(200, 200).png().toBuffer());
    expect(plain.mime).toBe("image/jpeg");
  });

  it("returns the first frame of a GIF", async () => {
    const gif = await solid(64, 64).gif().toBuffer();
    const out = await shrinkForModel(gif);
    expect((await sharp(out.data).metadata()).pages ?? 1).toBe(1);
  });

  it("keeps a large noisy picture under the size cap", async () => {
    const big = await sharp(noise(4000, 3000), { raw: { width: 4000, height: 3000, channels: 3 } }).png().toBuffer();
    const out = await shrinkForModel(big);
    expect(out.data.length).toBeLessThanOrEqual(MODEL_PICTURE_MAX_BYTES);
    expect(Math.ceil((out.data.length * 4) / 3)).toBeLessThan(3 * 1024 * 1024);
  }, 30000);

  it("keeps a large noisy see-through picture under the size cap", async () => {
    const big = await sharp(noise(3000, 3000, 4), { raw: { width: 3000, height: 3000, channels: 4 } }).png().toBuffer();
    const out = await shrinkForModel(big);
    expect(out.data.length).toBeLessThanOrEqual(MODEL_PICTURE_MAX_BYTES);
  }, 30000);

  it("rejects bytes that are not a picture", async () => {
    await expect(shrinkForModel(Buffer.from("not a picture"))).rejects.toThrow();
  });
});
