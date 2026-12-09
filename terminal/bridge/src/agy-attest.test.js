// Run: cd terminal/bridge && node --test
// Card 1138: Antigravity's hook events name no agent, so the bridge works out
// which board agent made a board call from the parent's transcript and reports
// it to the app in the same shape Claude Code's own hook uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAgyAttestor } from "./agy-attest.js";

const ROOT = "11111111-aaaa-4bbb-8ccc-000000000001";
const CHILD = "22222222-aaaa-4bbb-8ccc-000000000002";
const STEP = "33333333-aaaa-4bbb-8ccc-000000000003";
const TYPE = "vc-atlas-37e8ffb2-standard";

const CHILD2 = "44444444-aaaa-4bbb-8ccc-000000000004";
const OTHER_TYPE = "general";

const invoke = (type) => ({ name: "invoke_subagent", args: { Prompt: '"go"', TypeName: JSON.stringify(type) } });
const turn = (...types) => ({ type: "PLANNER_RESPONSE", tool_calls: types.map(invoke) });
const created = (child) => ({ type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId":  "${child}",\n  "logAbsoluteUri": "x"\n}` });

function writeTranscript(dir, records) {
  const file = path.join(dir, "brain", ROOT, ".system_generated", "logs", "transcript.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

function rootTranscript(dir, { type = TYPE, child = CHILD } = {}) {
  return writeTranscript(dir, [turn(type), created(child)]);
}

const mcp = (conversationId, transcriptPath, tool = "save_step_output", args = { work_token: "wt_abc", step_id: STEP }) => ({
  hookEventName: "PostToolUse",
  conversationId,
  transcriptPath,
  toolCall: { name: "call_mcp_tool", args: { ServerName: '"vibecodes"', ToolName: JSON.stringify(tool), Arguments: JSON.stringify(args) } },
});

function setup(records) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-attest-"));
  const file = records ? writeTranscript(dir, records) : rootTranscript(dir);
  const posts = [];
  const a = createAgyAttestor({ post: (b) => posts.push(b), brainDir: path.join(dir, "brain") });
  a.handle({ hookEventName: "SessionStart", conversationId: ROOT, transcriptPath: file });
  return { a, posts, file };
}

test("a board call from a helper conversation is reported with the helper's agent type", () => {
  const { a, posts, file } = setup();
  a.handle(mcp(CHILD, "/child/transcript.jsonl"));
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0], {
    hook_event_name: "PreToolUse",
    agent_type: TYPE,
    agent_id: CHILD,
    tool_name: "mcp__vibecodes__save_step_output",
    tool_input: { work_token: "wt_abc", step_id: STEP },
  });
  assert.ok(file);
});

test("a board call from the main conversation reports nothing", () => {
  const { a, posts, file } = setup();
  a.handle(mcp(ROOT, file));
  assert.equal(posts.length, 0);
});

test("other tools, other servers and calls without a work token report nothing", () => {
  const { a, posts } = setup();
  a.handle(mcp(CHILD, "/c", "get_task", { work_token: "wt_abc", step_id: STEP }));
  a.handle(mcp(CHILD, "/c", "save_step_output", { step_id: STEP }));
  a.handle({ ...mcp(CHILD, "/c"), toolCall: { name: "read_file", args: {} } });
  a.handle({ ...mcp(CHILD, "/c"), hookEventName: "PreInvocation" });
  assert.equal(posts.length, 0);
});

test("a helper the parent transcript does not list reports nothing, and the same call is reported once", () => {
  const { a, posts } = setup();
  a.handle(mcp("99999999-aaaa-4bbb-8ccc-000000000009", "/c"));
  assert.equal(posts.length, 0);
  a.handle(mcp(CHILD, "/c"));
  a.handle(mcp(CHILD, "/c"));
  assert.equal(posts.length, 1);
});

test("two helpers of different types started in one turn report nothing", () => {
  const { a, posts } = setup([turn(TYPE, OTHER_TYPE), created(CHILD), created(CHILD2)]);
  a.handle(mcp(CHILD, "/c"));
  a.handle(mcp(CHILD2, "/c"));
  assert.equal(posts.length, 0);
});

test("two helpers of the same type started in one turn are both reported", () => {
  const { a, posts } = setup([turn(TYPE, TYPE), created(CHILD), created(CHILD2)]);
  a.handle(mcp(CHILD, "/c"));
  a.handle(mcp(CHILD2, "/c"));
  assert.deepEqual(posts.map((p) => [p.agent_id, p.agent_type]), [[CHILD, TYPE], [CHILD2, TYPE]]);
});

test("a Created line in a later turn does not take the earlier turn's type", () => {
  const { a, posts } = setup([turn(TYPE), created(CHILD), { type: "PLANNER_RESPONSE", tool_calls: [{ name: "read_file", args: {} }] }, created(CHILD2)]);
  a.handle(mcp(CHILD, "/c"));
  a.handle(mcp(CHILD2, "/c"));
  assert.deepEqual(posts.map((p) => p.agent_id), [CHILD]);
});

test("a transcript path outside the main conversation's brain folder is ignored", () => {
  const { a, posts, file } = setup();
  const outside = path.join(path.dirname(file), "..", "..", "..", "elsewhere.jsonl");
  fs.copyFileSync(file, outside);
  const b = createAgyAttestor({ post: (x) => posts.push(x), brainDir: path.join(path.dirname(file), "..", "..", "..") });
  b.handle({ hookEventName: "SessionStart", conversationId: ROOT, transcriptPath: outside });
  b.handle(mcp(CHILD, "/c"));
  assert.equal(posts.length, 0);
});
