// Card 1187: an option Codex or Antigravity can't be given is left out and
// reported, never passed. Run: cd terminal/bridge && node --test src/agent-abilities.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { antigravityModelOffered, checkAgentOptions, programRunner } from "./agent-abilities.js";

// Cut down from the real `--help` text of codex-cli 0.180.0 and agy 1.6.4.
const CODEX_HELP = `      --remote <ADDR>
          Connect the TUI to a remote app server
      --remote-auth-token-env <ENV_VAR>
      --approve-for-me
          Route approvals through the automatic reviewer
      --no-alt-screen`;
const AGY_HELP = `  --effort                        Reasoning effort for the current CLI session
  --mode                          Set the agent execution mode for this session (accept-edits, auto, plan)
  --model                         Model for the current CLI session
  --remote-control                Create a remote connection for the CLI session on start up`;
const AGY_MODELS = "gemini-4-neon-high\tGemini Neon (High)\ngemini-4-carbon-low\tGemini Carbon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\n";

/** A program that answers `--help` and `models`, remembering what it was asked. */
function program({ help = null, models = null } = {}) {
  const asked = [];
  const run = async (args) => {
    asked.push(args.join(" "));
    return args[0] === "--help" ? help : models;
  };
  return { run, asked };
}

test("Claude is never checked: nothing is run and nothing is dropped", async () => {
  const p = program();
  const got = await checkAgentOptions({ agent: "claude", auto: true, remoteControl: true, model: "opus", run: p.run });
  assert.deepEqual(got, { auto: true, remoteControl: true, model: true, dropped: [] });
  assert.deepEqual(p.asked, []);
});

test("nothing asked for: the program is not run", async () => {
  const p = program();
  await checkAgentOptions({ agent: "codex", run: p.run });
  await checkAgentOptions({ agent: "antigravity", run: p.run });
  assert.deepEqual(p.asked, []);
});

test("Codex with the flags in its help keeps both; its model is not checked here", async () => {
  const p = program({ help: CODEX_HELP });
  const got = await checkAgentOptions({ agent: "codex", auto: true, remoteControl: true, model: "gpt-x", run: p.run });
  assert.deepEqual(got, { auto: true, remoteControl: true, model: true, dropped: [] });
  assert.deepEqual(p.asked, ["--help"]);
});

test("an older Codex without the flags drops each and says which", async () => {
  // `--remote-auth-token-env` alone must not count as `--remote`.
  const p = program({ help: "      --remote-auth-token-env <ENV_VAR>\n      --no-alt-screen" });
  const got = await checkAgentOptions({ agent: "codex", auto: true, remoteControl: true, run: p.run });
  assert.deepEqual(got, { auto: false, remoteControl: false, model: false, dropped: ["auto", "remote-control"], inline: true });
});

test("Antigravity with the flags and the model keeps all three", async () => {
  const p = program({ help: AGY_HELP, models: AGY_MODELS });
  const got = await checkAgentOptions({ agent: "antigravity", auto: true, remoteControl: true, model: "gemini-4-neon", effort: "high", run: p.run });
  assert.deepEqual(got, { auto: true, remoteControl: true, model: true, dropped: [] });
});

test("Antigravity: a --mode without auto, and no --remote-control, drop both", async () => {
  const p = program({ help: "  --mode   Set the mode (accept-edits, plan)\n  --model  Model, or auto" });
  const got = await checkAgentOptions({ agent: "antigravity", auto: true, remoteControl: true, run: p.run });
  assert.deepEqual(got.dropped, ["auto", "remote-control"]);
});

test("Antigravity: a model or level this Mac doesn't list is dropped", async () => {
  for (const [model, effort] of [["gemini-4-neon", "xhigh"], ["gemini-4-boron", "high"]]) {
    const p = program({ models: AGY_MODELS });
    const got = await checkAgentOptions({ agent: "antigravity", model, effort, run: p.run });
    assert.deepEqual(got, { auto: false, remoteControl: false, model: false, dropped: ["model"] }, `${model} ${effort}`);
  }
});

test("a program that can't be run, or fails, drops what was asked rather than passing it", async () => {
  for (const run of [async () => null, async () => { throw new Error("no"); }]) {
    const got = await checkAgentOptions({ agent: "antigravity", auto: true, remoteControl: true, model: "gemini-4-neon", effort: "high", run });
    assert.deepEqual(got.dropped, ["auto", "remote-control", "model"]);
  }
});

test("a listed model is matched on the whole name", () => {
  assert.equal(antigravityModelOffered(AGY_MODELS, "gemini-4-carbon", "low"), true);
  assert.equal(antigravityModelOffered(AGY_MODELS, "gemini-4-carbon", "lo"), false);
  assert.equal(antigravityModelOffered(AGY_MODELS, "gemini-pro-orchestrator", null), true);
  assert.equal(antigravityModelOffered(null, "gemini-4-carbon", "low"), false);
});

/** A stand-in program: `node -e <script>`, with the asked arguments after it. */
function runner(script) {
  return programRunner({ execFile, env: process.env, target: (args) => ({ file: process.execPath, args: ["-e", script, "--", ...args] }) });
}

test("help printed to stderr is read, as agy does, whatever the exit code", async () => {
  assert.match(await runner('process.stderr.write("  --model  x"); process.exit(2)')(["--help"], 5000), /--model/);
});

test("a program that hangs, or isn't there, answers nothing", async () => {
  assert.equal(await runner("setInterval(() => {}, 1000)")(["--help"], 200), null);
  const missing = programRunner({ execFile, env: process.env, target: (args) => ({ file: "/nope/agy", args }) });
  assert.equal(await missing(["--help"], 5000), null);
});
