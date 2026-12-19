import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPictureSender } from "./chat-picture.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vc-pic-test-"));
const file = (name, bytes) => { const p = path.join(dir, name); fs.writeFileSync(p, bytes); return p; };

function make({ link, up, posted, logs = [] } = {}) {
  const calls = [];
  const sender = createPictureSender({
    log: (...a) => logs.push(a),
    post: async (body) => {
      calls.push(["post", body]);
      const r = body.action === "link" ? (typeof link === "function" ? link(calls) : link) : posted;
      return r ?? { ok: true, status: 200, json: body.action === "link" ? { ok: true, path: "i/o/x.png", uploadUrl: "https://s.test/up?t=SECRETLINK" } : { ok: true, messageId: "m1", postedAs: "Codex · Nick's session" } };
    },
    put: async (url, bytes, type) => { calls.push(["put", url, bytes.length, type]); return up ?? { ok: true, status: 200 }; },
  });
  return { sender, calls, logs };
}

test("posts a picture end to end with the caption and says who it posted as", async () => {
  const { sender, calls } = make();
  const r = await sender.send({ file: file("a.png", PNG), caption: "hi" });
  assert.equal(r.status, "ok");
  assert.equal(r.body, "Posted your picture to the team chat as Codex · Nick's session (message m1). It goes to Telegram too.");
  assert.deepEqual(calls.map((c) => c[0]), ["post", "put", "post"]);
  assert.deepEqual(calls[0][1], { action: "link", contentType: "image/png", name: "a.png", size: PNG.length });
  assert.deepEqual(calls[1], ["put", "https://s.test/up?t=SECRETLINK", PNG.length, "image/png"]);
  assert.deepEqual(calls[2][1], { action: "post", path: "i/o/x.png", name: "a.png", caption: "hi" });
});

test("refusals come in plain words and post nothing", async () => {
  const { sender, calls } = make();
  const missing = await sender.send({ file: path.join(dir, "nope.png"), caption: "" });
  assert.equal(missing.status, "error");
  assert.match(missing.body, /^There's no file at /);
  assert.equal((await sender.send({ file: dir, caption: "" })).body, "That isn't a file.");
  assert.equal((await sender.send({ file: file("e.png", Buffer.alloc(0)), caption: "" })).body, "That file is empty.");
  assert.equal((await sender.send({ file: file("t.png", "just text, renamed"), caption: "" })).body, "That file isn't a PNG, JPEG, GIF or WebP picture.");
  assert.equal((await sender.send({ file: file("s.png", '<svg xmlns="x"></svg>'), caption: "" })).body, "That file isn't a PNG, JPEG, GIF or WebP picture.");
  assert.equal(calls.length, 0);
});

test("too big is refused before anything is read or sent", async () => {
  const calls = [];
  const sender = createPictureSender({
    post: async (b) => (calls.push(b), { ok: true, status: 200, json: {} }),
    put: async () => ({ ok: true, status: 200 }),
    fs: { realpath: async (p) => p, stat: async () => ({ isFile: () => true, size: 51 * 1024 * 1024 }) },
  });
  const r = await sender.send({ file: "/x/big.png", caption: "" });
  assert.equal(r.body, "That picture is too big (50 MB at most).");
  assert.equal(calls.length, 0);
});

test("a symlink to a picture works; a symlink to a folder is refused", async () => {
  const real = file("real.png", PNG);
  const ln = path.join(dir, "ln.png");
  fs.symlinkSync(real, ln);
  const { sender } = make();
  assert.equal((await sender.send({ file: ln, caption: "" })).status, "ok");
  const dl = path.join(dir, "dirlink");
  fs.symlinkSync(dir, dl);
  assert.equal((await sender.send({ file: dl, caption: "" })).body, "That isn't a file.");
});

test("the site's refusal words pass through, and nothing is uploaded", async () => {
  const { sender, calls } = make({ link: { ok: false, status: 429, json: { error: "Too many AI posts, try again in a few minutes. (Limit: 10 per 5 minutes in a project.)" } } });
  const r = await sender.send({ file: file("l.png", PNG), caption: "" });
  assert.equal(r.status, "error");
  assert.match(r.body, /Too many AI posts/);
  assert.match(r.body, /Nothing was posted\.$/);
  assert.deepEqual(calls.map((c) => c[0]), ["post"]);
});

test("the link step is tried once more after a network failure, then stops", async () => {
  let n = 0;
  const { sender, calls } = make({ link: () => (++n === 1 ? { ok: false, status: 0, json: null } : undefined) });
  assert.equal((await sender.send({ file: file("r.png", PNG), caption: "" })).status, "ok");
  assert.equal(calls.filter((c) => c[0] === "post" && c[1].action === "link").length, 2);
  const down = make({ link: { ok: false, status: 503, json: null } });
  const r = await down.sender.send({ file: file("r2.png", PNG), caption: "" });
  assert.match(r.body, /^Couldn't post the picture: .*Nothing was posted\.$/);
  assert.equal(down.calls.filter((c) => c[0] === "post").length, 2);
});

test("the post step is NEVER tried again, and an unsure result says to check the chat", async () => {
  const { sender, calls } = make({ posted: { ok: false, status: 0, json: null } });
  const r = await sender.send({ file: file("p.png", PNG), caption: "" });
  assert.equal(r.status, "error");
  assert.match(r.body, /Check the chat before trying again/);
  assert.equal(calls.filter((c) => c[0] === "post" && c[1].action === "post").length, 1);
  const refused = make({ posted: { ok: false, status: 400, json: { error: "One of the pictures is not from this project, so the message was not sent" } } });
  const r2 = await refused.sender.send({ file: file("p2.png", PNG), caption: "" });
  assert.match(r2.body, /not from this project/);
  assert.match(r2.body, /Nothing was posted\.$/);
});

test("an ended session and a failed upload are told plainly; the post is not attempted after a failed upload", async () => {
  const ended = make({ link: { ok: false, status: 409, json: { error: "session-not-live" } } });
  assert.match((await ended.sender.send({ file: file("n.png", PNG), caption: "" })).body, /this session has ended/);
  const up = make({ up: { ok: false, status: 403 } });
  const r = await up.sender.send({ file: file("u.png", PNG), caption: "" });
  assert.match(r.body, /upload was refused \(403\)/);
  assert.equal(up.calls.filter((c) => c[0] === "post" && c[1].action === "post").length, 0);
});

test("only a https upload link is used", async () => {
  const { sender, calls } = make({ link: { ok: true, status: 200, json: { ok: true, path: "p", uploadUrl: "http://evil.test/up" } } });
  const r = await sender.send({ file: file("h.png", PNG), caption: "" });
  assert.equal(r.status, "error");
  assert.equal(calls.filter((c) => c[0] === "put").length, 0);
});

test("nothing secret is logged: not the caption, the path, the name or the link", async () => {
  const logs = [];
  const { sender } = make({ logs });
  await sender.send({ file: file("secretname.png", PNG), caption: "SECRETCAPTION" });
  await sender.send({ file: file("secretname2.txt", "text"), caption: "SECRETCAPTION" });
  const all = JSON.stringify(logs);
  for (const bad of ["SECRETCAPTION", "secretname", "SECRETLINK", dir]) assert.ok(!all.includes(bad), bad);
});
