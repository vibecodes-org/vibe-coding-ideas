// Run: cd terminal/bridge && node --test
// Card 377f98b6: the bridge learns which Antigravity conversation its session
// is, by finding the conversation file that names this session's own private
// folder. Concurrent sessions each have their own folder, so each finds its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agyConversationsDir, createAgyConversationFinder } from "./agy-conversation.js";

const ID_A = "11111111-aaaa-4bbb-8ccc-000000000001";
const ID_B = "11111111-aaaa-4bbb-8ccc-000000000002";
const ID_OLD = "11111111-aaaa-4bbb-8ccc-000000000003";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-conv-"));
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const put = (dir, id, text, ageMs = 0) => {
  const f = path.join(dir, `${id}.db`);
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(text), Buffer.from([9, 9])]));
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(f, t, t);
};

test("conversations live under ~/.gemini/antigravity-cli/conversations", () => {
  assert.equal(agyConversationsDir("/home/x"), path.join("/home/x", ".gemini", "antigravity-cli", "conversations"));
});

test("finds the conversation that names this session's folder, not a sibling's", () => {
  const { dir, done } = setup();
  try {
    put(dir, ID_A, "workspace /p/.vibecodes-agy-aaaaaa here");
    put(dir, ID_B, "workspace /p/.vibecodes-agy-bbbbbb here");
    const mine = createAgyConversationFinder({ dir, marker: ".vibecodes-agy-bbbbbb", sinceMs: Date.now() - 60_000 });
    assert.equal(mine.find(), ID_B);
    const other = createAgyConversationFinder({ dir, marker: ".vibecodes-agy-aaaaaa", sinceMs: Date.now() - 60_000 });
    assert.equal(other.find(), ID_A);
  } finally { done(); }
});

test("null until the file appears, then finds it on a later poll", () => {
  const { dir, done } = setup();
  try {
    const f = createAgyConversationFinder({ dir, marker: ".vibecodes-agy-cccccc", sinceMs: Date.now() - 1000 });
    assert.equal(f.find(), null);
    put(dir, ID_A, "x .vibecodes-agy-cccccc x");
    assert.equal(f.find(), ID_A);
  } finally { done(); }
});

test("a file untouched since before the session started is never ours", () => {
  const { dir, done } = setup();
  try {
    put(dir, ID_OLD, "x .vibecodes-agy-dddddd x", 3_600_000);
    const f = createAgyConversationFinder({ dir, marker: ".vibecodes-agy-dddddd", sinceMs: Date.now() - 1000 });
    assert.equal(f.find(), null);
  } finally { done(); }
});

test("reads the write-ahead file too (recent writes may only be there)", () => {
  const { dir, done } = setup();
  try {
    put(dir, ID_A, "no marker here");
    fs.writeFileSync(path.join(dir, `${ID_A}.db-wal`), "x .vibecodes-agy-eeeeee x");
    const f = createAgyConversationFinder({ dir, marker: ".vibecodes-agy-eeeeee", sinceMs: Date.now() - 60_000 });
    assert.equal(f.find(), ID_A);
  } finally { done(); }
});

test("a missing folder or unreadable file is just 'not found yet', never a throw", () => {
  const f = createAgyConversationFinder({ dir: "/nonexistent/agy", marker: ".vibecodes-agy-ffffff", sinceMs: 0 });
  assert.equal(f.find(), null);
});

test("ignores files that are not conversation ids, and an empty marker finds nothing", () => {
  const { dir, done } = setup();
  try {
    fs.writeFileSync(path.join(dir, "notes.db"), ".vibecodes-agy-gggggg");
    put(dir, ID_A, "anything");
    assert.equal(createAgyConversationFinder({ dir, marker: ".vibecodes-agy-gggggg", sinceMs: 0 }).find(), null);
    assert.equal(createAgyConversationFinder({ dir, marker: "", sinceMs: 0 }).find(), null);
  } finally { done(); }
});

const ID_C = "11111111-aaaa-4bbb-8ccc-000000000004";

test("another session's conversation that lists our folder too is not ours: nothing recorded", () => {
  const { dir, done } = setup();
  try {
    // B (another session in the same project) lists the project's hidden folders, ours among them.
    put(dir, ID_B, "ls /p: .vibecodes-agy-aaaaaa .vibecodes-agy-bbbbbb");
    const mine = createAgyConversationFinder({ dir, marker: ".vibecodes-agy-aaaaaa", sinceMs: Date.now() - 60_000 });
    assert.equal(mine.find(), null);
    // Our own file turns up later, but it is itself clean only if it names no other folder.
    put(dir, ID_A, "workspace /p/.vibecodes-agy-aaaaaa");
    assert.equal(mine.find(), null, "two files name our folder: ambiguous");
  } finally { done(); }
});

test("two files naming our folder (and no other) give nothing", () => {
  const { dir, done } = setup();
  try {
    put(dir, ID_A, "x .vibecodes-agy-hhhhhh x");
    put(dir, ID_B, "y .vibecodes-agy-hhhhhh y");
    assert.equal(createAgyConversationFinder({ dir, marker: ".vibecodes-agy-hhhhhh", sinceMs: Date.now() - 60_000 }).find(), null);
  } finally { done(); }
});

test("our file that also names another session's folder gives nothing", () => {
  const { dir, done } = setup();
  try {
    put(dir, ID_C, "x .vibecodes-agy-iiiiii and .vibecodes-agy-jjjjjj");
    assert.equal(createAgyConversationFinder({ dir, marker: ".vibecodes-agy-iiiiii", sinceMs: Date.now() - 60_000 }).find(), null);
    // The other name may sit in the write-ahead file.
    put(dir, ID_A, "x .vibecodes-agy-kkkkkk");
    fs.writeFileSync(path.join(dir, `${ID_A}.db-wal`), "z vibecodes-agy-llllll");
    assert.equal(createAgyConversationFinder({ dir, marker: ".vibecodes-agy-kkkkkk", sinceMs: Date.now() - 60_000 }).find(), null);
  } finally { done(); }
});

test("one clean file naming only our folder (even twice) is found", () => {
  const { dir, done } = setup();
  try {
    put(dir, ID_A, "a .vibecodes-agy-mmmmmm b vibecodes-agy-mmmmmm c");
    put(dir, ID_B, "unrelated");
    assert.equal(createAgyConversationFinder({ dir, marker: ".vibecodes-agy-mmmmmm", sinceMs: Date.now() - 60_000 }).find(), ID_A);
  } finally { done(); }
});

test("the bridge starts the watch for a fresh Antigravity session and carries the id in the relay URL", () => {
  const src = fs.readFileSync(new URL("./index.js", import.meta.url), "utf8");
  assert.match(src, /createAgyConversationFinder\(/);
  assert.match(src, /startAgyConversationWatch\(spawnedAt\)/);
  assert.match(src, /stopAgyConversationWatch\(true\)/);
  assert.match(src, /AGY_WATCH_LIMIT_MS/);
  assert.match(src, /\(CONV \|\| discoveredConv\)/);
  // Never for a resume that already has its id, an explicit command or a setup run.
  assert.match(src, /AGENT !== "antigravity" \|\| explicitCmd \|\| SETUP \|\| CONV/);
});
