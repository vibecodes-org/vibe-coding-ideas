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

const TOOLS = new Set(["save_step_output", "add_step_comment", "add_task_comment"]);

/** Antigravity wraps argument strings in JSON quotes ("\"vibecodes\""); unwrap up to twice. */
function unwrap(v) {
  let cur = v;
  for (let i = 0; i < 2 && typeof cur === "string"; i++) {
    try { cur = JSON.parse(cur); } catch { break; }
  }
  return cur;
}

/** The agent type the main conversation spawned for `childId`, or null. */
export function agentTypeForChild(transcriptText, childId) {
  let pendingType = null;
  for (const line of transcriptText.split("\n")) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    for (const c of Array.isArray(d?.tool_calls) ? d.tool_calls : []) {
      if (c?.name === "invoke_subagent") {
        const t = unwrap(c.args?.TypeName);
        pendingType = typeof t === "string" ? t : null;
      }
    }
    if (pendingType && typeof d?.content === "string" && d.content.includes("Created the following subagent") && d.content.includes(childId)) {
      return pendingType;
    }
  }
  return null;
}

/**
 * @param {{ post: (body: object) => void, readFile?: (p: string) => string }} deps
 */
export function createAgyAttestor({ post, readFile = (p) => fs.readFileSync(p, "utf8") }) {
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
        const agentType = agentTypeForChild(readFile(rootTranscript), conv);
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
