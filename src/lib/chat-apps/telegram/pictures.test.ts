import { describe, it, expect } from "vitest";
import { buildPictureCalls, messageIdsFrom, sendsAsFiles } from "./pictures";
import type { ChatPicture } from "@/lib/team-chat/pictures";

const MB = 1024 * 1024;
const pic = (name: string, size = MB, mime: ChatPicture["mime"] = "image/png"): ChatPicture => ({ path: `i/a/${name}`, name, mime, size });
const links = (ps: ChatPicture[]) => Object.fromEntries(ps.map((p) => [p.path, `https://files/${p.name}`]));
const send = (pictures: ChatPicture[], text = "<b>P</b>\n<b>Ann</b>") => buildPictureCalls({ chatId: "555", text, pictures, links: links(pictures) });

describe("buildPictureCalls", () => {
  it("sends one small picture as a photo with the header as caption", () => {
    const calls = send([pic("a.png")]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "sendPhoto", payload: { chat_id: "555", photo: "https://files/a.png", caption: "<b>P</b>\n<b>Ann</b>", parse_mode: "HTML" }, uploads: [] });
  });

  it("sends one picture between 10 and 20 MB as a file by link", () => {
    const calls = send([pic("big.png", 15 * MB)]);
    expect(calls[0]).toMatchObject({ method: "sendDocument", payload: { document: "https://files/big.png" } });
    expect(calls[0].uploads).toEqual([]);
  });

  it("uploads the bytes of a file over 20 MB, and of a photo over 5 MB", () => {
    const doc = send([pic("huge.png", 40 * MB)])[0];
    expect(doc.method).toBe("sendDocument");
    expect(doc.payload.document).toBe("attach://file0");
    expect(doc.uploads).toEqual([{ attach: "file0", path: "i/a/huge.png", filename: "huge.png", mime: "image/png" }]);
    const photo = send([pic("mid.jpg", 8 * MB, "image/jpeg")])[0];
    expect(photo.method).toBe("sendPhoto");
    expect(photo.payload.photo).toBe("attach://file0");
  });

  it("sends two to ten pictures as one album with the caption on the first only", () => {
    const calls = send([pic("a.png"), pic("b.png"), pic("c.png")]);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("sendMediaGroup");
    const media = calls[0].payload.media as Array<Record<string, unknown>>;
    expect(media.map((m) => m.type)).toEqual(["photo", "photo", "photo"]);
    expect(media[0].caption).toBe("<b>P</b>\n<b>Ann</b>");
    expect(media[1].caption).toBeUndefined();
    expect(media[2].caption).toBeUndefined();
  });

  it("sends the whole album as files when any picture is over 10 MB", () => {
    const ps = [pic("a.png"), pic("b.png", 12 * MB)];
    expect(sendsAsFiles(ps)).toBe(true);
    const media = send(ps)[0].payload.media as Array<Record<string, unknown>>;
    expect(media.map((m) => m.type)).toEqual(["document", "document"]);
  });

  it("sends long words as a normal message first and the pictures without a caption", () => {
    const calls = send([pic("a.png"), pic("b.png")], "x".repeat(1025));
    expect(calls.map((c) => c.method)).toEqual(["sendMessage", "sendMediaGroup"]);
    expect(calls[0].payload.text).toBe("x".repeat(1025));
    const media = calls[1].payload.media as Array<Record<string, unknown>>;
    expect(media[0].caption).toBeUndefined();
    const single = send([pic("a.png")], "x".repeat(1025));
    expect(single.map((c) => c.method)).toEqual(["sendMessage", "sendPhoto"]);
    expect(single[1].payload.caption).toBeUndefined();
  });

  it("keeps a caption of exactly 1,024 characters", () => {
    const calls = send([pic("a.png")], "x".repeat(1024));
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.caption).toBe("x".repeat(1024));
  });
});

describe("messageIdsFrom", () => {
  it("reads one message or an album", () => {
    expect(messageIdsFrom({ message_id: 5 })).toEqual(["5"]);
    expect(messageIdsFrom([{ message_id: 5 }, { message_id: 6 }])).toEqual(["5", "6"]);
    expect(messageIdsFrom(null)).toEqual([]);
  });
});
