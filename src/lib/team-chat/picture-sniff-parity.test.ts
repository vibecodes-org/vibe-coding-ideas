// The Mac app's picture check must agree with the site's (terminal/shared/picture-sniff.mjs).
import { describe, it, expect } from "vitest";
import { sniffImageType } from "./pictures";
import { sniffPictureType } from "../../../terminal/shared/picture-sniff.mjs";

const bytes = (...n: number[]) => new Uint8Array(n);
const text = (s: string) => new TextEncoder().encode(s);

describe("sniffPictureType matches sniffImageType", () => {
  const samples: Record<string, Uint8Array> = {
    png: bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0),
    jpeg: bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0),
    gif87: text("GIF87a\0\0"),
    gif89: text("GIF89a\0\0"),
    webp: text("RIFF\0\0\0\0WEBPVP8 "),
    wav: text("RIFF\0\0\0\0WAVEfmt "),
    svg: text('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    heic: text("\0\0\0\x18ftypheic\0\0\0\0"),
    pdf: text("%PDF-1.7\n"),
    tiny: bytes(0x89, 0x50),
    empty: bytes(),
  };
  for (const [name, b] of Object.entries(samples)) {
    it(name, () => expect(sniffPictureType(b)).toBe(sniffImageType(b)));
  }
  it("gives null for svg and heic", () => {
    expect(sniffPictureType(samples.svg)).toBeNull();
    expect(sniffPictureType(samples.heic)).toBeNull();
  });
});
