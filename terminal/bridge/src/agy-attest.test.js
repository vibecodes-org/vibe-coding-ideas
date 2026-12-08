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

function rootTranscript(dir, { type = TYPE, child = CHILD } = {}) {
  const file = path.join(dir, "transcript.jsonl");
  const lines = [
    { step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "invoke_subagent", args: { Prompt: '"go"', TypeName: JSON.stringify(type) } }] },
    { step_index: 2, type: "GENERIC", content: `Created the following subagent:\n{\n  "conversationId":  "${child}",\n  "logAbsoluteUri": "x"\n}` },
  ];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

const mcp = (conversationId, transcriptPath, tool = "save_step_output", args = { work_token: "wt_abc", step_id: STEP }) => ({
  hookEventName: "PostToolUse",
  conversationId,
  transcriptPath,
  toolCall: { name: "call_mcp_tool", args: { ServerName: '"vibecodes"', ToolName: JSON.stringify(tool), Arguments: JSON.stringify(args) } },
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-attest-"));
  const file = rootTranscript(dir);
  const posts = [];
  const a = createAgyAttestor({ post: (b) => posts.push(b) });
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
