// Run: cd terminal/bridge && node --test
// Card 377f98b6: the bridge learns which Antigravity conversation its session
// is, by finding the conversation file that names this session's own private
// folder. Concurrent sessions each have their own folder, so each finds its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agyConversationsDir, agyResumeModel, createAgyConversationFinder } from "./agy-conversation.js";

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

// Card 1187: `agy --conversation` without `--model` reopens on Antigravity's own
// default, so the bridge reads which model the conversation last answered with.
const answer = (model) => JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", model, content: "ok" });
const asked = JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: 'use "model": "gemini-9-typed-low"' });

/** A home folder holding Antigravity's records; `folder` is the project a session runs in. */
function agyHome() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-home-")));
  const state = path.join(root, ".gemini", "antigravity-cli");
  const folder = path.join(root, "project");
  fs.mkdirSync(folder);
  return {
    home: root,
    folder,
    transcript(id, lines) {
      const dir = path.join(state, "brain", id, ".system_generated", "logs");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "transcript.jsonl"), `${lines.join("\n")}\n`);
    },
    lastIn(map) {
      fs.mkdirSync(path.join(state, "cache"), { recursive: true });
      fs.writeFileSync(path.join(state, "cache", "last_conversations.json"), typeof map === "string" ? map : JSON.stringify(map));
    },
    done: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test("resume by id: the model the conversation last answered with, including one changed inside it", () => {
  const h = agyHome();
  try {
    h.transcript(ID_A, [asked, answer("gemini-4-hydrogen-low")]);
    assert.equal(agyResumeModel({ resumeId: ID_A, cwd: h.folder, homedir: h.home }), "gemini-4-hydrogen-low");
    h.transcript(ID_A, [asked, answer("gemini-4-hydrogen-low"), asked, answer("gemini-helium-medium"), asked, '{"half a li']);
    assert.equal(agyResumeModel({ resumeId: ID_A, cwd: h.folder, homedir: h.home }), "gemini-helium-medium");
  } finally { h.done(); }
});

test("most recent resume: the conversation Antigravity would continue in this folder, never another folder's", () => {
  const h = agyHome();
  try {
    h.transcript(ID_A, [answer("gemini-helium-medium")]);
    h.transcript(ID_B, [answer("gemini-4-neon-low")]);
    h.lastIn({ [h.folder]: ID_A, "/somewhere/else": ID_B });
    assert.equal(agyResumeModel({ resumeId: null, cwd: h.folder, homedir: h.home }), "gemini-helium-medium");
    // The bridge may hold a symlinked path; Antigravity records the real one.
    const link = path.join(h.home, "link");
    fs.symlinkSync(h.folder, link);
    assert.equal(agyResumeModel({ resumeId: null, cwd: link, homedir: h.home }), "gemini-helium-medium");
    // A folder Antigravity has no last conversation for.
    assert.equal(agyResumeModel({ resumeId: null, cwd: h.home, homedir: h.home }), null);
  } finally { h.done(); }
});

test("an unknown model is null, never a guess and never a throw", () => {
  const h = agyHome();
  try {
    const of = (resumeId) => agyResumeModel({ resumeId, cwd: h.folder, homedir: h.home });
    assert.equal(of(ID_A), null, "no record at all");
    assert.equal(of(null), null, "no last-conversation file");
    h.transcript(ID_A, [asked, "not json"]);
    assert.equal(of(ID_A), null, "nothing answered yet");
    h.transcript(ID_A, [answer("gemini x; rm -rf"), answer("")]);
    assert.equal(of(ID_A), null, "nothing that is not a model id");
    for (const broken of ["{", "null", "[]", JSON.stringify({ [h.folder]: "../../x" }), JSON.stringify({ [h.folder]: 7 })]) {
      h.lastIn(broken);
      assert.equal(of(null), null, broken);
    }
    assert.equal(agyResumeModel({ resumeId: null, cwd: null, homedir: h.home }), null);
  } finally { h.done(); }
});
