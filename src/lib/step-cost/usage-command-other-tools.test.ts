import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { antigravityUsageCommand, codexUsageCommand } from "./usage-command-other-tools";
import { stepUsageSchema } from "./usage-schema";

// Card 1133: Codex and Antigravity steps used to record "usage never measured"
// because their claims carried no usage command. These run the real commands
// against fixture session files shaped like the two tools' own records.

const MARK = "vcu_0123456789abcdef01234567";
// A real-shaped claim token: ct_ and 48 hex digits.
const TOKEN = "ct_" + "0123456789abcdef".repeat(3);
// The command text exactly as agents receive and quote it. Fixtures must hold
// this verbatim: a shortened stand-in hid a bug where the command's own words
// matched the rule that spots the claim (card 1133, review round 3).
const CX_CMD = codexUsageCommand(MARK);
const AG_CMD = antigravityUsageCommand(MARK);

function run(command: string, env: Record<string, string>) {
  const r = spawnSync("sh", ["-c", command], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" as const, ...env } });
  return r.stdout.trim();
}

// ---- Codex ------------------------------------------------------------------
const cx = {
  meta: (parent?: string) => JSON.stringify({ timestamp: "2026-12-08T10:00:00.000Z", type: "session_meta", payload: { id: "x", ...(parent ? { parent_thread_id: parent } : {}) } }),
  turn: (model: string, ts = "2026-12-08T10:00:01.000Z") => JSON.stringify({ timestamp: ts, type: "turn_context", payload: { cwd: "/x", model, effort: "medium" } }),
  count: (ts: string, total: [number, number, number]) =>
    JSON.stringify({
      timestamp: ts, type: "event_msg",
      payload: { type: "token_count", info: { total_token_usage: { input_tokens: total[0], cached_input_tokens: total[1], cache_write_input_tokens: 0, output_tokens: total[2], reasoning_output_tokens: 1, total_tokens: total[0] + total[2] }, last_token_usage: { input_tokens: 5, cached_input_tokens: 0, output_tokens: 5 } } },
    }),
  claim: (ts: string) => JSON.stringify({ timestamp: ts, type: "response_item", payload: { type: "custom_tool_call_output", output: JSON.stringify({ claim_token: TOKEN, usage_command: CX_CMD }) } }),
  claimDup: (ts: string) => JSON.stringify({ timestamp: ts, type: "event_msg", payload: { type: "item_completed", text: CX_CMD } }),
  usageRun: (ts: string) => JSON.stringify({ timestamp: ts, type: "response_item", payload: { type: "custom_tool_call", name: "exec", input: codexUsageCommand(MARK, "child-1") } }),
  // The orchestrator asks a child to work and to run the command: the request quotes the whole command.
  spawn: (ts: string) => JSON.stringify({ timestamp: ts, type: "response_item", payload: { type: "function_call", name: "spawn_agent", namespace: "collaboration", arguments: JSON.stringify({ message: `Do the work, then run: ${CX_CMD}` }) } }),
};

function codexHome() {
  const home = mkdtempSync(join(tmpdir(), "codex-usage-"));
  const dir = join(home, "sessions", "2026", "12", "08");
  mkdirSync(dir, { recursive: true });
  const put = (name: string, lines: string[]) => writeFileSync(join(dir, name), lines.join("\n") + "\n");
  return { home, put };
}

describe("codexUsageCommand", () => {
  it("totals the parent's calls from the claim and the child's calls, per model, with cached input split out", () => {
    const { home, put } = codexHome();
    put("rollout-2026-12-08T10-00-00-parent-1.jsonl", [
      cx.meta(),
      cx.turn("gpt-test"),
      cx.count("2026-12-08T10:00:02.000Z", [1000, 800, 50]), // before the claim: not counted
      cx.claim("2026-12-08T10:01:00.000Z"),
      cx.claimDup("2026-12-08T10:01:00.001Z"),
      cx.count("2026-12-08T10:01:05.000Z", [1500, 1100, 70]), // +500 in, +300 cached, +20 out
      cx.spawn("2026-12-08T10:01:30.000Z"), // quotes the command: not the stop
      cx.count("2026-12-08T10:01:31.000Z", [1600, 1150, 75]), // still counted: +100, +50 cached, +5
      cx.usageRun("2026-12-08T10:05:00.000Z"),
      cx.count("2026-12-08T10:05:01.000Z", [2000, 1500, 90]), // the call that ran the command: +400, +350, +15
      cx.count("2026-12-08T10:09:00.000Z", [9000, 8000, 900]), // after the usage run: not counted
    ]);
    // The child started after the claim.
    put("rollout-2026-12-08T10-02-00-child-1.jsonl", [
      cx.meta("parent-1"),
      cx.turn("gpt-child", "2026-12-08T10:02:01.000Z"),
      cx.count("2026-12-08T10:02:10.000Z", [400, 100, 40]),
      cx.count("2026-12-08T10:03:10.000Z", [1000, 400, 100]),
      cx.count("2026-12-08T10:03:10.500Z", [1000, 400, 100]), // a repeated event adds nothing
    ]);
    // A reviewer's copy of the parent's record holds the marker too and must be ignored.
    put("rollout-2026-12-08T10-04-00-guardian-1.jsonl", [cx.meta("parent-1"), cx.claim("2026-12-08T10:04:00.000Z")]);

    const out = run(codexUsageCommand(MARK, "child-1"), { CODEX_HOME: home, HOME: join(home, "nohome") });
    const usage = stepUsageSchema.parse(JSON.parse(out));
    expect(usage.output_estimated).toBe(false);
    const parent = usage.models.find((m) => m.model === "gpt-test")!;
    expect(parent).toMatchObject({ calls: 3, input_tokens: 300, cache_read_tokens: 700, output_tokens: 40, helper_output_tokens: 0 });
    const child = usage.models.find((m) => m.model === "gpt-child")!;
    expect(child).toMatchObject({ calls: 2, input_tokens: 600, cache_read_tokens: 400, output_tokens: 100, helper_output_tokens: 100 });
  });

  it("a child's own record that quotes the command (marker) is counted as a child, never taken for the orchestrator's", () => {
    const { home, put } = codexHome();
    put("rollout-2026-12-08T10-00-00-parent-1.jsonl", [
      cx.meta(), cx.turn("gpt-test"), cx.claim("2026-12-08T10:01:00.000Z"),
      cx.count("2026-12-08T10:01:05.000Z", [100, 0, 10]),
      cx.usageRun("2026-12-08T10:05:00.000Z"),
      cx.count("2026-12-08T10:05:01.000Z", [200, 0, 20]),
    ]);
    put("rollout-2026-12-08T10-02-00-child-1.jsonl", [
      cx.meta("parent-1"), cx.turn("gpt-child", "2026-12-08T10:02:01.000Z"),
      cx.claimDup("2026-12-08T10:02:02.000Z"), cx.usageRun("2026-12-08T10:02:03.000Z"),
      cx.count("2026-12-08T10:02:10.000Z", [400, 100, 40]),
    ]);
    const out = run(codexUsageCommand(MARK, "child-1"), { CODEX_HOME: home, HOME: join(home, "nohome") });
    const usage = stepUsageSchema.parse(JSON.parse(out));
    expect(usage.models.find((m) => m.model === "gpt-test")).toMatchObject({ calls: 2, input_tokens: 200, output_tokens: 20, helper_output_tokens: 0 });
    expect(usage.models.find((m) => m.model === "gpt-child")).toMatchObject({ calls: 1, input_tokens: 300, cache_read_tokens: 100, output_tokens: 40, helper_output_tokens: 40 });
  });
  it("says NO_TRANSCRIPT <id> when a named child's record can't be found", () => {
    const { home, put } = codexHome();
    put("rollout-2026-12-08T10-00-00-parent-1.jsonl", [cx.meta(), cx.claim("2026-12-08T10:01:00.000Z")]);
    expect(run(codexUsageCommand(MARK, "nope-1"), { CODEX_HOME: home, HOME: home })).toBe("NO_TRANSCRIPT nope-1");
  });

  it("says NO_TRANSCRIPT when no record holds the claim", () => {
    const { home } = codexHome();
    expect(run(codexUsageCommand(MARK), { CODEX_HOME: home, HOME: home })).toBe("NO_TRANSCRIPT");
  });

  it("rejects a bad marker", () => {
    expect(() => codexUsageCommand("nope")).toThrow();
  });
});

// ---- Antigravity ------------------------------------------------------------
const ag = {
  call: (model: string, i: number, c: number, o: number, extra: object = {}) =>
    JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-08T10:00:00Z", model, input_tokens: i, cache_read_tokens: c, output_tokens: o, ...extra }),
  claim: () => JSON.stringify({ step_index: 2, source: "SYSTEM", type: "GENERIC", content: JSON.stringify({ claim_token: TOKEN, usage_command: AG_CMD }) }),
  usageRun: (i: number, c: number, o: number) =>
    ag.call("gemini-test", i, c, o, { tool_calls: [{ name: "run_command", args: { CommandLine: AG_CMD } }] }),
  // The orchestrator's request to a subagent: the whole command text inside.
  request: () => JSON.stringify({ step_index: 9, source: "USER_EXPLICIT", type: "USER_INPUT", content: `Do the work, then run: ${AG_CMD}` }),
  invoke: (i: number, c: number, o: number) =>
    ag.call("gemini-test", i, c, o, { tool_calls: [{ name: "invoke_subagent", args: { Prompt: `Do the work, then run: ${AG_CMD}` } }] }),
};

function agHome() {
  const app = mkdtempSync(join(tmpdir(), "agy-usage-"));
  const put = (id: string, lines: string[], file = "transcript_full.jsonl") => {
    const d = join(app, "brain", id, ".system_generated", "logs");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, file), lines.join("\n") + "\n");
  };
  return { app, put };
}

describe("antigravityUsageCommand", () => {
  it("totals the session's calls from the claim to its usage run, plus a readable subagent's whole record", () => {
    const { app, put } = agHome();
    put("parent-1", [
      ag.call("gemini-test", 9000, 9000, 900), // before the claim: not counted
      ag.claim(),
      ag.call("gemini-test", 100, 200, 10),
      ag.invoke(7, 8, 1), // asks a subagent to work and quotes the command: not the stop
      ag.call("gemini-test", 50, 60, 5, { tool_calls: [{ name: "x", args: { usage: { input_tokens: 777777, output_tokens: 777777 } } }] }),
      ag.usageRun(20, 30, 3),
      ag.call("gemini-test", 5000, 5000, 500), // after the usage run: not counted
    ]);
    put("child-1", [ag.call("gemini-child", 10, 20, 30), ag.call("gemini-child", 1, 2, 3)]);
    const out = run(antigravityUsageCommand(MARK, "child-1"), { ANTIGRAVITY_APP_DATA_DIR: app, ANTIGRAVITY_CONVERSATION_ID: "parent-1", HOME: app });
    const usage = stepUsageSchema.parse(JSON.parse(out));
    expect(usage.output_estimated).toBe(false);
    expect(usage.models.find((m) => m.model === "gemini-test")).toMatchObject({ calls: 4, input_tokens: 177, cache_read_tokens: 298, output_tokens: 19, helper_output_tokens: 0 });
    expect(usage.models.find((m) => m.model === "gemini-child")).toMatchObject({ calls: 2, input_tokens: 11, cache_read_tokens: 22, output_tokens: 33, helper_output_tokens: 33 });
  });

  it("run by the subagent itself: its record holds the orchestrator's request with the command (marker, no claim token); earlier work is counted", () => {
    const { app, put } = agHome();
    put("child-1", [
      ag.call("gemini-child", 2000, 6000, 300),
      ag.call("gemini-child", 2000, 6000, 300),
      ag.call("gemini-child", 2000, 6000, 300),
      // The orchestrator's request, with the whole usage command text inside (it holds the word claim_token twice), lands in the subagent's record.
      ag.request(),
      ag.call("gemini-child", 100, 200, 10, { tool_calls: [{ name: "run_command", args: { CommandLine: AG_CMD } }] }),
      ag.call("gemini-child", 5000, 5000, 500), // after the usage run: not counted
    ]);
    const out = run(antigravityUsageCommand(MARK), { ANTIGRAVITY_APP_DATA_DIR: app, ANTIGRAVITY_CONVERSATION_ID: "child-1", HOME: app });
    const m = JSON.parse(out).models[0];
    expect(m).toMatchObject({ model: "gemini-child", calls: 4, input_tokens: 6100, cache_read_tokens: 18200, output_tokens: 910, helper_output_tokens: 910 });
  });

  it("run by the subagent itself with no marker in its record, counts its whole record", () => {
    const { app, put } = agHome();
    put("child-1", [ag.call("gemini-child", 10, 20, 30), ag.call("gemini-child", 1, 2, 3)]);
    const out = run(antigravityUsageCommand(MARK), { ANTIGRAVITY_APP_DATA_DIR: app, ANTIGRAVITY_CONVERSATION_ID: "child-1", HOME: app });
    expect(JSON.parse(out).models[0]).toMatchObject({ model: "gemini-child", calls: 2, input_tokens: 11, cache_read_tokens: 22, output_tokens: 33 });
  });

  it("falls back to the compact transcript", () => {
    const { app, put } = agHome();
    put("child-1", [ag.call("gemini-child", 10, 20, 30)], "transcript.jsonl");
    const out = run(antigravityUsageCommand(MARK), { ANTIGRAVITY_APP_DATA_DIR: app, ANTIGRAVITY_CONVERSATION_ID: "child-1", HOME: app });
    expect(JSON.parse(out).models[0].calls).toBe(1);
  });

  it("says NO_TRANSCRIPT <id> for a subagent whose record can't be read", () => {
    const { app, put } = agHome();
    put("parent-1", [ag.claim(), ag.call("gemini-test", 1, 1, 1)]);
    const out = run(antigravityUsageCommand(MARK, "ghost-1"), { ANTIGRAVITY_APP_DATA_DIR: app, ANTIGRAVITY_CONVERSATION_ID: "parent-1", HOME: app });
    expect(out).toBe("NO_TRANSCRIPT ghost-1");
  });

  it("says NO_TRANSCRIPT when the session's own record is missing", () => {
    const { app } = agHome();
    expect(run(antigravityUsageCommand(MARK), { ANTIGRAVITY_APP_DATA_DIR: app, ANTIGRAVITY_CONVERSATION_ID: "none-1", HOME: app })).toBe("NO_TRANSCRIPT");
  });
});
