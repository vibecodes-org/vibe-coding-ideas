// Which board agent made this board call? (card 1138)
//
// Claude Code names the agent in its own hook. Antigravity's hook events do not:
// they carry only the conversation id, and a helper runs in its own conversation.
// So the bridge works it out: a board call that carries a work token, from a
// conversation that is not the session's main one, belongs to a helper, and the
// main conversation's transcript records which agent type it spawned for which
// conversation id. The bridge then reports it to the app in the same shape the
// Claude hook uses (src/app/api/workflow/attest), so the app needs no new path.
//
// Evidence, not proof (like the Claude report): it needs a live work token.
// Never logs tokens or tool input. Reads the transcript only, never writes.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TOOLS = new Set(["save_step_output", "add_step_comment", "add_task_comment"]);

/** Antigravity wraps argument strings in JSON quotes ("\"vibecodes\""); unwrap up to twice. */
function unwrap(v) {
  let cur = v;
  for (let i = 0; i < 2 && typeof cur === "string"; i++) {
    try { cur = JSON.parse(cur); } catch { break; }
  }
  return cur;
}

/**
 * The agent type the main conversation spawned for `childId`, or null.
 * Calls carry no id, so the only safe match is when every helper started in the
 * same turn has the same type; mixed types report nothing. A new turn clears the
 * types collected so far, so a later "Created" line can't take an old type.
 */
export function agentTypeForChild(transcriptText, childId) {
  let pendingTypes = [];
  for (const line of transcriptText.split("\n")) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (Array.isArray(d?.tool_calls)) {
      // The main conversation's next turn: forget the previous turn's helpers.
      pendingTypes = [];
      for (const c of d.tool_calls) {
        if (c?.name === "invoke_subagent") {
          const t = unwrap(c.args?.TypeName);
          pendingTypes.push(typeof t === "string" && t ? t : null);
        }
      }
    }
    if (pendingTypes.length && typeof d?.content === "string" && d.content.includes("Created the following subagent") && d.content.includes(childId)) {
      const first = pendingTypes[0];
      return first && pendingTypes.every((t) => t === first) ? first : null;
    }
  }
  return null;
}

const MAX_TRANSCRIPT_BYTES = 8 * 1024 * 1024;

/** Read at most the last 8 MB of a file (dropping a cut first line). */
function readTail(p) {
  const fd = fs.openSync(p, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, MAX_TRANSCRIPT_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const text = buf.toString("utf8");
    return size > len ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    fs.closeSync(fd);
  }
}

const DEFAULT_BRAIN_DIR = path.join(os.homedir(), ".gemini", "antigravity-cli", "brain");

/** The path only if it is a regular file inside brainDir/<rootId>/; else null. */
function safeTranscriptPath(p, rootId, brainDir) {
  try {
    const real = fs.realpathSync(p);
    const allowed = path.join(fs.realpathSync(brainDir), rootId) + path.sep;
    if (!real.startsWith(allowed)) return null;
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

/**
 * @param {{ post: (body: object) => void, readFile?: (p: string) => string, brainDir?: string }} deps
 */
export function createAgyAttestor({ post, readFile = readTail, brainDir = DEFAULT_BRAIN_DIR }) {
  let rootId = null;
  let rootTranscript = null;
  const sent = new Set();

  return {
    handle(json) {
      try {
        const conv = typeof json?.conversationId === "string" ? json.conversationId : "";
        if (!conv) return;
        // The bridge starts before Antigravity does: the first conversation seen is the main one.
        if (!rootId) rootId = conv;
        if (conv === rootId && typeof json.transcriptPath === "string") rootTranscript = json.transcriptPath;
        if (conv === rootId || json.hookEventName !== "PostToolUse") return;

        const call = json.toolCall;
        if (call?.name !== "call_mcp_tool") return;
        const tool = unwrap(call.args?.ToolName);
        if (typeof tool !== "string" || !TOOLS.has(tool)) return;
        const input = unwrap(call.args?.Arguments);
        if (!input || typeof input !== "object" || Array.isArray(input)) return;
        const token = input.work_token;
        if (typeof token !== "string" || !token.startsWith("wt_")) return;
        if (!rootTranscript) return;

        const key = `${conv}:${token}`;
        if (sent.has(key)) return;
        const safe = safeTranscriptPath(rootTranscript, rootId, brainDir);
        if (!safe) return;
        const agentType = agentTypeForChild(readFile(safe), conv);
        if (!agentType) return;
        sent.add(key);
        post({
          hook_event_name: "PreToolUse",
          agent_type: agentType,
          agent_id: conv,
          tool_name: `mcp__vibecodes__${tool}`,
          tool_input: input,
        });
      } catch {
        /* best effort: a failed report only leaves the line at "not confirmed" */
      }
    },
  };
}
