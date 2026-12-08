// Usage commands for Codex and Antigravity steps (card 1133).
//
// Until now only Claude claims carried a usage command, so every Codex and
// Antigravity step finished with "usage not measured". Both tools keep exact
// per-call token counts in plain files on the machine, so a command can total
// them, as stepUsageCommand does for Claude (./usage-command.ts). Both print
// the same one-line JSON (models[] with output_estimated:false: these counts
// are exact, not estimated) or a line starting NO_TRANSCRIPT, and complete_step
// / fail_step take that line as `usage` unchanged.
//
// Plain POSIX shell + awk, read-only, no network.
//
// CODEX: ${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/rollout-*-<thread id>.jsonl.
// Each model call writes an event_msg token_count line carrying the running
// total_token_usage of that thread (input_tokens includes cached_input_tokens;
// output_tokens includes reasoning). A turn_context line names the model. The
// step's cost is the growth of that running total: the orchestrator's own
// growth from the claim (the first line holding the marker) to the call that
// runs this command, plus each child's whole record from the claim on (a child
// is a thread with its own rollout file; AGENT_ID is the child's id). A
// rollout whose first line names a parent_thread_id (a child, or the reviewer
// Codex starts for approvals, which copies the parent's text) is never taken
// for the orchestrator's own.
//
// ANTIGRAVITY: $ANTIGRAVITY_APP_DATA_DIR/brain/<conversation id>/
// .system_generated/logs/transcript_full.jsonl (or transcript.jsonl). One
// PLANNER_RESPONSE line per model call with model, input_tokens (not cached),
// cache_read_tokens and output_tokens. A session's sandbox lets it read only
// its own conversation folder, so a subagent's file may be unreadable to the
// parent: the command then prints NO_TRANSCRIPT <id>, and the subagent runs the
// same command itself (no ids) as its last act. A record is the orchestrator's
// only when the marker sits on a line that also holds a real claim token (ct_
// and exactly 48 hex digits; the claim result; the same rule as Claude's
// command). Never match a word the command's own text contains (it holds
// "claim_token" itself, and the orchestrator's request to a subagent carries
// the whole command): counting starts there. Any other
// record is a subagent's: the orchestrator's request, with the command text and
// the marker, is written into it, so it is counted from its first line. Either
// way counting stops at the model call whose run_command tool call holds the
// marker (an invoke_subagent or send_message call quotes the command too and
// is not the stop; in Codex, calls in the collaboration namespace are not).
// Both lines go to complete_step as usage, one per line, and the server adds them up (mergeUsageLines in mcp-server/src/lib/step-usage.ts).
//
// Not counted: Codex's approval reviewer threads; calls the orchestrator makes
// while another step is open (Claude's command splits those; these two count
// them in full). Neither tool's models are in pricing.ts, so the tokens are
// stored and the cost shows as unpriced until a price is added.

const MARKER = /^vcu_[0-9a-f]+$/;
const ID_PLACEHOLDER = "AGENT_ID";

// Kept free of single quotes: it is passed to awk inside '...'.
const CODEX_AWK = String.raw`
function ts(s) { if (match(s, /"timestamp":"[^"]+"/)) return substr(s, RSTART + 13, RLENGTH - 14); return "" }
function num(s, key,   p) { p = "\"" key "\":[0-9]+"; if (match(s, p)) return substr(s, RSTART + length(key) + 3, RLENGTH - length(key) - 3) + 0; return 0 }
function q(x) { return int(x + 0.5) }
FNR == 1 { cur = "unknown"; pi = 0; pc = 0; po = 0 }
FILENAME == main {
  if (!on) { if (index($0, mark)) { on = 1; t0 = ts($0) } }
  else if (!fin && index($0, mark) && /"type":"(custom_tool|function)_call"/ && !/"namespace":"collaboration"/) fin = 1
}
/"type":"turn_context"/ { if (match($0, /"model":"[^"]+"/)) cur = substr($0, RSTART + 9, RLENGTH - 10); next }
/"type":"token_count"/ && /"total_token_usage":[{]/ {
  u = substr($0, index($0, "\"total_token_usage\":{")); u = substr(u, 1, index(u, "}"))
  i = num(u, "input_tokens"); c = num(u, "cached_input_tokens"); o = num(u, "output_tokens")
  if (i >= pi && o >= po && (i > pi || o > po)) {
    if (FILENAME == main) ok = on && !done; else ok = (t0 == "" || ts($0) >= t0)
    if (ok) {
      dc = c - pc; if (dc < 0) dc = 0
      C[cur]++; I[cur] += (i - pi) - dc; R[cur] += dc; O[cur] += o - po
      if (FILENAME != main) HO[cur] += o - po
      if (FILENAME == main && fin) done = 1
    }
  }
  if (i >= pi) { pi = i; pc = c; po = o }
}
END {
  n = 0; body = ""
  for (m in C) {
    if (n++) body = body ","
    body = body sprintf("{\"model\":\"%s\",\"calls\":%d,\"input_tokens\":%d,\"output_tokens\":%d,\"cache_read_tokens\":%d,\"cache_write_5m_tokens\":0,\"cache_write_1h_tokens\":0,\"helper_output_tokens\":%d}", m, q(C[m]), q(I[m]), q(O[m]), q(R[m]), q(HO[m]))
  }
  if (n == 0) { print "NO_TRANSCRIPT"; exit }
  printf "{\"models\":[%s],\"output_estimated\":false}\n", body
}`;

// A PLANNER_RESPONSE line's own counts sit before its content, thinking and
// tool_calls; a tool call can carry a usage object of its own, so only that
// leading part is read.
const ANTIGRAVITY_AWK = String.raw`
function num(s, key,   p) { p = "\"" key "\":[0-9]+"; if (match(s, p)) return substr(s, RSTART + length(key) + 3, RLENGTH - length(key) - 3) + 0; return 0 }
function q(x) { return int(x + 0.5) }
function hasct(s) { while (match(s, /ct_[0-9a-f]+/)) { if (RLENGTH == 51) return 1; s = substr(s, RSTART + RLENGTH) } return 0 }
FILENAME == own && done { next }
FILENAME == main && !on { if (index($0, mark) && hasct($0)) on = 1; next }
/"type":"PLANNER_RESPONSE"/ {
  cut = length($0)
  split(",\"content\":|,\"thinking\":|,\"tool_calls\":|,\"truncated_fields\":", keys, "|")
  for (k = 1; k <= 4; k++) { x = index($0, keys[k]); if (x > 0 && x < cut) cut = x }
  s = substr($0, 1, cut)
  m = "unknown"; if (match(s, /"model":"[^"]+"/)) m = substr(s, RSTART + 9, RLENGTH - 10)
  i = num(s, "input_tokens"); r = num(s, "cache_read_tokens"); o = num(s, "output_tokens")
  C[m]++; I[m] += i; R[m] += r; O[m] += o
  if (FILENAME != main) HO[m] += o
  x = index($0, ",\"tool_calls\":")
  if (FILENAME == own && x > 0 && index(substr($0, x), mark) && index(substr($0, x), "\"name\":\"run_command\"")) done = 1
}
END {
  n = 0; body = ""
  for (m in C) {
    if (n++) body = body ","
    body = body sprintf("{\"model\":\"%s\",\"calls\":%d,\"input_tokens\":%d,\"output_tokens\":%d,\"cache_read_tokens\":%d,\"cache_write_5m_tokens\":0,\"cache_write_1h_tokens\":0,\"helper_output_tokens\":%d}", m, q(C[m]), q(I[m]), q(O[m]), q(R[m]), q(HO[m]))
  }
  if (n == 0) { print "NO_TRANSCRIPT"; exit }
  printf "{\"models\":[%s],\"output_estimated\":false}\n", body
}`;

function checkMarker(marker: string): void {
  if (!MARKER.test(marker)) throw new Error("bad usage marker");
}

/**
 * Codex's usage command. The session swaps AGENT_ID for the thread id(s) of
 * the child(ren) that did the work (space-separated).
 */
export function codexUsageCommand(marker: string, childIds: string = ID_PLACEHOLDER): string {
  checkMarker(marker);
  return `(
ids='${childIds}'
mark='${marker}'
case "$ids" in AGENT_I[D]) ids='';; esac
root="\${CODEX_HOME:-$HOME/.codex}/sessions"
main=$(find "$root" -type f -name 'rollout-*.jsonl' -mmin -720 -exec grep -lF "$mark" {} + 2>/dev/null |
  { m=''; while IFS= read -r f; do if head -n 1 "$f" | grep -q '"parent_thread_id"'; then continue; fi; if [ -z "$m" ] || [ "$f" -nt "$m" ]; then m=$f; fi; done; printf '%s' "$m"; })
set --
[ -n "$main" ] && set -- "$main"
for id in $(printf '%s\\n' "$ids"); do
  case "$id" in *[!A-Za-z0-9_-]*) echo "NO_TRANSCRIPT $id"; exit 0;; esac
  f=$(find "$root" -type f -name "rollout-*-$id.jsonl" 2>/dev/null | head -n 1)
  if [ -z "$f" ]; then echo "NO_TRANSCRIPT $id"; exit 0; fi
  set -- "$@" "$f"
done
[ $# -gt 0 ] || { echo "NO_TRANSCRIPT"; exit 0; }
LC_ALL=C awk -v mark="$mark" -v main="$main" '${CODEX_AWK}' "$@"
)`;
}

/**
 * Antigravity's usage command. The orchestrator swaps AGENT_ID for the
 * conversation id(s) of its subagent(s); a subagent runs it with AGENT_ID left
 * as it is.
 */
export function antigravityUsageCommand(marker: string, childIds: string = ID_PLACEHOLDER): string {
  checkMarker(marker);
  return `(
ids='${childIds}'
mark='${marker}'
case "$ids" in AGENT_I[D]) ids='';; esac
base="\${ANTIGRAVITY_APP_DATA_DIR:-$HOME/.gemini/antigravity-cli}/brain"
pick() { for n in transcript_full.jsonl transcript.jsonl; do if head -c 1 "$base/$1/.system_generated/logs/$n" >/dev/null 2>&1; then printf '%s' "$base/$1/.system_generated/logs/$n"; return 0; fi; done; return 1; }
own="$ANTIGRAVITY_CONVERSATION_ID"
case "$own" in ''|*[!A-Za-z0-9_-]*) echo "NO_TRANSCRIPT"; exit 0;; esac
f=$(pick "$own") || { echo "NO_TRANSCRIPT"; exit 0; }
main=''
grep -F "$mark" "$f" 2>/dev/null | grep -qE 'ct_[0-9a-f]{48}([^0-9a-f]|$)' && main=$f
set -- "$f"
for id in $(printf '%s\\n' "$ids"); do
  case "$id" in *[!A-Za-z0-9_-]*) echo "NO_TRANSCRIPT $id"; exit 0;; esac
  c=$(pick "$id") || { echo "NO_TRANSCRIPT $id"; exit 0; }
  set -- "$@" "$c"
done
LC_ALL=C awk -v mark="$mark" -v main="$main" -v own="$f" '${ANTIGRAVITY_AWK}' "$@"
)`;
}
