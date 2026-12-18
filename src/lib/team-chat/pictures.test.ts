import { describe, it, expect } from "vitest";
import {
  checkPictureFiles,
  extFor,
  formatPictureCount,
  parsePictures,
  sniffImageType,
  pictureNamesLine,
  MAX_PICTURE_BYTES,
} from "./pictures";

const f = (name: string, type: string, size = 1000) => ({ name, type, size });

describe("checkPictureFiles", () => {
  it("accepts the four picture types", () => {
    const r = checkPictureFiles([f("a.png", "image/png"), f("b.jpg", "image/jpeg"), f("c.gif", "image/gif"), f("d.webp", "image/webp")], 0);
    expect(r.accepted).toHaveLength(4);
    expect(r.errors).toEqual([]);
  });

  it("refuses other types with the approved wording", () => {
    const r = checkPictureFiles([f("notes.pdf", "application/pdf"), f("logo.svg", "image/svg+xml")], 0);
    expect(r.accepted).toEqual([]);
    expect(r.errors[0]).toBe('"notes.pdf" is not a picture, so it was not added. You can send PNG, JPEG, GIF or WebP pictures.');
    expect(r.errors).toHaveLength(2);
  });

  it("refuses pictures over 50 MB with the approved wording", () => {
    const r = checkPictureFiles([f("drone-still.png", "image/png", 63 * 1024 * 1024), f("ok.png", "image/png", MAX_PICTURE_BYTES)], 0);
    expect(r.accepted.map((x) => x.file.name)).toEqual(["ok.png"]);
    expect(r.errors).toEqual(['"drone-still.png" is 63 MB. Pictures can be up to 50 MB.']);
  });

  it("keeps the first ones and says how many were left out when there are too many", () => {
    const files = Array.from({ length: 5 }, (_, i) => f(`p${i}.png`, "image/png"));
    const r = checkPictureFiles(files, 8);
    expect(r.accepted.map((x) => x.file.name)).toEqual(["p0.png", "p1.png"]);
    expect(r.errors).toEqual(["You can send up to 10 pictures in one message, so the last 3 were not added."]);
  });

  it("says 'the last one' for a single left-out picture", () => {
    const r = checkPictureFiles([f("a.png", "image/png"), f("b.png", "image/png")], 9);
    expect(r.errors).toEqual(["You can send up to 10 pictures in one message, so the last one was not added."]);
  });

  it("falls back to the file extension when the browser gives no type", () => {
    const r = checkPictureFiles([f("shot.PNG", "")], 0);
    expect(r.accepted).toHaveLength(1);
    expect(r.accepted[0].type).toBe("image/png");
  });

  it("works on real File objects, whose type cannot be changed", () => {
    const real = new File([new Uint8Array(4)], "shot.png", { type: "image/png" });
    const r = checkPictureFiles([real], 0);
    expect(r.accepted).toEqual([{ file: real, type: "image/png" }]);
  });
});

describe("helpers", () => {
  it("extFor maps mime to extension", () => {
    expect(extFor("image/jpeg")).toBe("jpg");
    expect(extFor("image/png")).toBe("png");
    expect(extFor("image/gif")).toBe("gif");
    expect(extFor("image/webp")).toBe("webp");
  });
  it("formatPictureCount", () => {
    expect(formatPictureCount(1)).toBe("1 picture");
    expect(formatPictureCount(3)).toBe("3 pictures");
  });
  it("sniffImageType reads magic numbers", () => {
    expect(sniffImageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffImageType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImageType(new TextEncoder().encode("GIF89a...."))).toBe("image/gif");
    expect(sniffImageType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(new TextEncoder().encode("<svg xmlns="))).toBeNull();
  });
  it("parsePictures drops anything malformed", () => {
    const good = { path: "a/b/c.png", name: "c.png", mime: "image/png", size: 5 };
    expect(parsePictures([good, { path: 3 }, null, "x", { ...good, mime: "text/html" }])).toEqual([good]);
    expect(parsePictures(undefined)).toEqual([]);
    expect(parsePictures({})).toEqual([]);
  });
  it("pictureNamesLine lists the count and names", () => {
    expect(pictureNamesLine([{ path: "p", name: "roof.jpg", mime: "image/jpeg", size: 1 }])).toBe("[1 picture: roof.jpg]");
    expect(
      pictureNamesLine([
        { path: "p", name: "a.png", mime: "image/png", size: 1 },
        { path: "q", name: "b.png", mime: "image/png", size: 1 },
      ])
    ).toBe("[2 pictures: a.png, b.png]");
  });
});
