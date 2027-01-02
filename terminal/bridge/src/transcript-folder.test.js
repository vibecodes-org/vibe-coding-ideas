// Run: cd terminal/bridge && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findConversationFolder, firstCwdInTranscript, claudeConfigDir, TRANSCRIPT_SCAN_LIMIT } from "./transcript-folder.js";

const ID = "11111111-2222-4333-8444-555555555555";

function home(t) {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vc-tf-")));
  t.after(() => fs.rmSync(h, { recursive: true, force: true }));
  return h;
}
function writeTranscript(configDir, key, id, lines) {
  const dir = path.join(configDir, "projects", key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

test("config dir: CLAUDE_CONFIG_DIR wins, blank falls back to ~/.claude", () => {
  assert.equal(claudeConfigDir({ env: { CLAUDE_CONFIG_DIR: "/x/y" }, homedir: "/h" }), "/x/y");
  assert.equal(claudeConfigDir({ env: { CLAUDE_CONFIG_DIR: "  " }, homedir: "/h" }), path.join("/h", ".claude"));
  assert.equal(claudeConfigDir({ env: {}, homedir: "/h" }), path.join("/h", ".claude"));
});

/** Reads `text` as if from a file, `size` bytes at a time. */
function firstCwd(text, size = 64 * 1024) {
  const bytes = Buffer.from(text);
  return firstCwdInTranscript((buf, at) => bytes.copy(buf, 0, at, Math.min(at + size, at + buf.length)));
}

test("first cwd skips lines without one and lines that are cut off", () => {
  const text = '{"type":"summary"}\n{"cwd":"/a/b","x":1}\n{"cwd":"/c"}\n';
  assert.equal(firstCwd(text), "/a/b");
  assert.equal(firstCwd('{"cwd":"/a/b'), null);
  assert.equal(firstCwd('{"cwd":"/a/b\n{"cwd":"/ok"}'), "/ok");
  assert.equal(firstCwd('{"cwd":""}\n{"cwd":"/ok"}'), "/ok");
  assert.equal(firstCwd('{"cwd":null}\nnot json "cwd":"/no"\n{"cwd" : "/ok"}'), "/ok");
});

test("only the line's own cwd counts, not one inside the message or its text", () => {
  const line = JSON.stringify({
    message: { cwd: "/nested", content: [{ type: "text", text: 'say {"cwd":"/quoted"} and \\" too' }] },
    list: ["cwd", "/listed"],
    note: "cwd",
    cwd: '/Users/n/pro "jects"/caf\u00e9 \\ \u{1F600}',
  });
  assert.equal(firstCwd(line), '/Users/n/pro "jects"/caf\u00e9 \\ \u{1F600}');
});

test("the cut between reads can fall anywhere", () => {
  const text = `{"type":"summary"}\n${JSON.stringify({ message: { content: 'a\\"b\u00e9' }, cwd: "/Users/n/caf\u00e9/\\x" })}\n`;
  for (let size = 1; size < 40; size++) assert.equal(firstCwd(text, size), "/Users/n/caf\u00e9/\\x", `${size} bytes`);
});

test("finds the folder from the transcript under ~/.claude", (t) => {
  const h = home(t);
  writeTranscript(path.join(h, ".claude"), "-Users-n-projects-x", ID, [{ type: "summary" }, { cwd: "/Users/n/projects/x", type: "user" }]);
  writeTranscript(path.join(h, ".claude"), "-Users-n-projects-y", "99999999-2222-4333-8444-555555555555", [{ cwd: "/other" }]);
  assert.equal(findConversationFolder({ id: ID, fs, env: {}, homedir: h }), "/Users/n/projects/x");
});

// Card 00a803b6. Claude writes `cwd` after the message on the same line, so a
// pasted picture or a very long first message pushes it a long way down. The
// shapes and sizes are from real transcripts where the lookup found nothing.
const bigFirstMessage = (bytes) => ({
  parentUuid: null,
  isSidechain: false,
  type: "user",
  message: {
    role: "user",
    content: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(bytes) } },
      { type: "text", text: 'what is {"cwd":"/not/this"} here?' },
    ],
  },
  uuid: "u",
  userType: "external",
  cwd: "/Users/n/projects/x",
  sessionId: ID,
});

for (const [what, lines] of [
  ["a 340 KB picture in the first message", [{ type: "summary" }, bigFirstMessage(340 * 1024)]],
  ["a message that starts before 256 KB and ends after it", [{ type: "summary", pad: "x".repeat(165 * 1024) }, bigFirstMessage(165 * 1024)]],
  ["several pictures, 20 MB together", [{ type: "summary" }, bigFirstMessage(20 * 1024 * 1024)]],
]) {
  test(`finds the folder after ${what}, reading a little at a time`, (t) => {
    const h = home(t);
    writeTranscript(path.join(h, ".claude"), "k", ID, lines);
    let biggest = 0;
    const watched = { ...fs, readSync: (fd, buf, ...rest) => ((biggest = Math.max(biggest, buf.length)), fs.readSync(fd, buf, ...rest)) };
    assert.equal(findConversationFolder({ id: ID, fs: watched, env: {}, homedir: h }), "/Users/n/projects/x");
    assert.ok(biggest <= 256 * 1024, `read ${biggest} bytes at once`);
  });
}

test("gives up at the limit instead of reading a huge file to the end", () => {
  let read = 0;
  const found = firstCwdInTranscript((buf) => {
    buf.fill("x");
    read += buf.length;
    return buf.length;
  });
  assert.equal(found, null);
  assert.ok(read <= TRANSCRIPT_SCAN_LIMIT, `read ${read} bytes`);
});

test("honours CLAUDE_CONFIG_DIR", (t) => {
  const h = home(t);
  const cfg = path.join(h, "custom");
  writeTranscript(cfg, "k", ID, [{ cwd: "/Users/n/projects/z" }]);
  assert.equal(findConversationFolder({ id: ID, fs, env: { CLAUDE_CONFIG_DIR: cfg }, homedir: h }), "/Users/n/projects/z");
  assert.equal(findConversationFolder({ id: ID, fs, env: {}, homedir: h }), null);
});

test("no transcript, no store, or an unsafe id gives null", (t) => {
  const h = home(t);
  assert.equal(findConversationFolder({ id: ID, fs, env: {}, homedir: h }), null);
  writeTranscript(path.join(h, ".claude"), "k", "99999999-2222-4333-8444-555555555555", [{ cwd: "/o" }]);
  assert.equal(findConversationFolder({ id: ID, fs, env: {}, homedir: h }), null);
  assert.equal(findConversationFolder({ id: "../../etc/passwd", fs, env: {}, homedir: h }), null);
  assert.equal(findConversationFolder({ id: "", fs, env: {}, homedir: h }), null);
});

test("a transcript with no cwd at all gives null", (t) => {
  const h = home(t);
  writeTranscript(path.join(h, ".claude"), "k", ID, [{ type: "summary" }]);
  assert.equal(findConversationFolder({ id: ID, fs, env: {}, homedir: h }), null);
});
