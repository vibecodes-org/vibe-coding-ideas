// Unit tests for the exact-conversation Resume launch decision (rework 5).
// Run: cd terminal/bridge && node --test   (or: npm test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveClaudeLaunch, resolveAgentLaunch } from "./resume-cmd.js";

const MINTED = "11111111-2222-3333-4444-555555555555";
const RESUME_ID = "99999999-8888-7777-6666-555555555555";

test("an explicit --cmd/BRIDGE_CMD override is never touched — no id minted or injected", () => {
  let minted = false;
  const result = resolveClaudeLaunch({
    explicitCmd: "bash",
    resumeId: RESUME_ID, // even if somehow also present, explicitCmd wins
    resume: true,
    mintId: () => {
      minted = true;
      return MINTED;
    },
  });
  assert.deepEqual(result, { cmd: "bash", conv: null });
  assert.equal(minted, false, "mintId must never be called on the explicit-cmd path");
});

test("a resumeId spawns `claude --resume <id>` and announces that SAME id", () => {
  const result = resolveClaudeLaunch({ resumeId: RESUME_ID, resume: false, mintId: () => MINTED });
  assert.deepEqual(result, { cmd: `claude --resume ${RESUME_ID}`, conv: RESUME_ID });
});

test("resumeId wins over the legacy resume flag when both are somehow set", () => {
  const result = resolveClaudeLaunch({ resumeId: RESUME_ID, resume: true, mintId: () => MINTED });
  assert.equal(result.cmd, `claude --resume ${RESUME_ID}`);
  assert.equal(result.conv, RESUME_ID);
});

test("the legacy resume flag (no tracked id) spawns `claude --continue` and announces nothing", () => {
  let minted = false;
  const result = resolveClaudeLaunch({
    resume: true,
    mintId: () => {
      minted = true;
      return MINTED;
    },
  });
  assert.deepEqual(result, { cmd: "claude --continue", conv: null });
  assert.equal(minted, false, "mintId must never be called on the legacy --continue path");
});

test("a brand-new session mints an id and spawns `claude --session-id <id>`", () => {
  const result = resolveClaudeLaunch({ mintId: () => MINTED });
  assert.deepEqual(result, { cmd: `claude --session-id ${MINTED}`, conv: MINTED });
});

test("falsy resumeId/resume (undefined, empty string, false) all fall through to the mint path", () => {
  for (const resumeId of [undefined, null, ""]) {
    for (const resume of [undefined, false]) {
      const result = resolveClaudeLaunch({ resumeId, resume, mintId: () => MINTED });
      assert.deepEqual(result, { cmd: `claude --session-id ${MINTED}`, conv: MINTED });
    }
  }
});

// ── terminal starting model (task c4ca2d95) — model only ever applies to a
// fresh mint (branch 4); branches 1-3 must never append --model. ───────────

test("a fresh mint with a model appends --model <value> after --session-id", () => {
  const result = resolveClaudeLaunch({ model: "opus", mintId: () => MINTED });
  assert.deepEqual(result, { cmd: `claude --session-id ${MINTED} --model opus`, conv: MINTED });
});

test("a fresh mint with no model spawns exactly today's command — no trailing space, no flag", () => {
  const result = resolveClaudeLaunch({ mintId: () => MINTED });
  assert.equal(result.cmd, `claude --session-id ${MINTED}`);
});

test("a novel/custom model id is carried verbatim", () => {
  const result = resolveClaudeLaunch({ model: "claude-opus-5-20260101", mintId: () => MINTED });
  assert.equal(result.cmd, `claude --session-id ${MINTED} --model claude-opus-5-20260101`);
});

test("resumeId NEVER receives --model, even if one is somehow passed (AC-8)", () => {
  const result = resolveClaudeLaunch({ resumeId: RESUME_ID, model: "opus", mintId: () => MINTED });
  assert.equal(result.cmd, `claude --resume ${RESUME_ID}`);
  assert.ok(!result.cmd.includes("--model"));
});

test("the legacy --continue resume NEVER receives --model, even if one is somehow passed (AC-8)", () => {
  const result = resolveClaudeLaunch({ resume: true, model: "opus", mintId: () => MINTED });
  assert.equal(result.cmd, "claude --continue");
  assert.ok(!result.cmd.includes("--model"));
});

test("an explicit --cmd override NEVER receives --model, even if one is somehow passed", () => {
  const result = resolveClaudeLaunch({ explicitCmd: "bash", model: "opus", mintId: () => MINTED });
  assert.deepEqual(result, { cmd: "bash", conv: null });
});

// ── terminal auto-accept mode (task d3de150c) — permissionMode only ever
// applies to a fresh mint (branch 4); branches 1-3 must never append
// --permission-mode, and only the literal "auto" is ever appended. ──

test("a fresh mint with permissionMode auto appends --permission-mode auto", () => {
  const result = resolveClaudeLaunch({ permissionMode: "auto", mintId: () => MINTED });
  assert.deepEqual(result, { cmd: `claude --session-id ${MINTED} --permission-mode auto`, conv: MINTED });
});

test("a fresh mint with no permissionMode spawns exactly today's command — no trailing space, no flag", () => {
  const result = resolveClaudeLaunch({ mintId: () => MINTED });
  assert.equal(result.cmd, `claude --session-id ${MINTED}`);
});

test("model and permissionMode append together, model first, on a fresh mint", () => {
  const result = resolveClaudeLaunch({ model: "opus", permissionMode: "auto", mintId: () => MINTED });
  assert.equal(result.cmd, `claude --session-id ${MINTED} --model opus --permission-mode auto`);
});

test("hard safety requirement: any permissionMode value other than the literal 'auto' is dropped, never appended", () => {
  for (const bad of ["bypassPermissions", "plan", "default", "AcceptEdits", " auto", ""]) {
    const result = resolveClaudeLaunch({ permissionMode: bad, mintId: () => MINTED });
    assert.equal(result.cmd, `claude --session-id ${MINTED}`, `permissionMode=${JSON.stringify(bad)} must be dropped`);
    assert.ok(!result.cmd.includes("--permission-mode"));
  }
});

test("resumeId NEVER receives --permission-mode, even if one is somehow passed (fresh-launch-only rule)", () => {
  const result = resolveClaudeLaunch({ resumeId: RESUME_ID, permissionMode: "auto", mintId: () => MINTED });
  assert.equal(result.cmd, `claude --resume ${RESUME_ID}`);
  assert.ok(!result.cmd.includes("--permission-mode"));
});

test("the legacy --continue resume NEVER receives --permission-mode, even if one is somehow passed", () => {
  const result = resolveClaudeLaunch({ resume: true, permissionMode: "auto", mintId: () => MINTED });
  assert.equal(result.cmd, "claude --continue");
  assert.ok(!result.cmd.includes("--permission-mode"));
});

test("an explicit --cmd override NEVER receives --permission-mode, even if one is somehow passed", () => {
  const result = resolveClaudeLaunch({ explicitCmd: "bash", permissionMode: "auto", mintId: () => MINTED });
  assert.deepEqual(result, { cmd: "bash", conv: null });
});

// ── concurrent-terminal isolation (native --worktree flag) — worktree only
// ever applies to a fresh mint (branch 4); branches 1-3 must never append
// --worktree, and it reuses the SAME id minted for --session-id. ──

test("a fresh mint with worktree true appends --worktree <the minted id> after model/permission-mode", () => {
  const result = resolveClaudeLaunch({ worktree: true, mintId: () => MINTED });
  assert.deepEqual(result, { cmd: `claude --session-id ${MINTED} --worktree ${MINTED}`, conv: MINTED });
});

test("a fresh mint with worktree false/undefined spawns exactly today's command — no trailing space, no flag", () => {
  for (const worktree of [false, undefined]) {
    const result = resolveClaudeLaunch({ worktree, mintId: () => MINTED });
    assert.equal(result.cmd, `claude --session-id ${MINTED}`);
    assert.ok(!result.cmd.includes("--worktree"));
  }
});

test("model, permissionMode and worktree all append together, in that order, on a fresh mint", () => {
  const result = resolveClaudeLaunch({
    model: "opus",
    permissionMode: "auto",
    worktree: true,
    mintId: () => MINTED,
  });
  assert.equal(
    result.cmd,
    `claude --session-id ${MINTED} --model opus --permission-mode auto --worktree ${MINTED}`
  );
});

test("resumeId NEVER receives --worktree, even if one is somehow passed — Claude Code's own --resume already reopens the original worktree", () => {
  const result = resolveClaudeLaunch({ resumeId: RESUME_ID, worktree: true, mintId: () => MINTED });
  assert.equal(result.cmd, `claude --resume ${RESUME_ID}`);
  assert.ok(!result.cmd.includes("--worktree"));
});

test("the legacy --continue resume NEVER receives --worktree, even if one is somehow passed", () => {
  const result = resolveClaudeLaunch({ resume: true, worktree: true, mintId: () => MINTED });
  assert.equal(result.cmd, "claude --continue");
  assert.ok(!result.cmd.includes("--worktree"));
});

test("an explicit --cmd override NEVER receives --worktree, even if one is somehow passed", () => {
  const result = resolveClaudeLaunch({ explicitCmd: "bash", worktree: true, mintId: () => MINTED });
  assert.deepEqual(result, { cmd: "bash", conv: null });
});

// ── Codex support (docs/codex-terminal-requirements.md FR-2, AC-3) ──────────

test("agent absent/anything but the exact literal 'codex' delegates to resolveClaudeLaunch unchanged", () => {
  for (const agent of [undefined, null, "claude", "chatgpt", "CODEX", ""]) {
    const result = resolveAgentLaunch({ agent, mintId: () => MINTED });
    assert.deepEqual(result, { cmd: `claude --session-id ${MINTED}`, conv: MINTED });
  }
});

test("AC-3: {agent:'codex'} -> plain `codex`, conv null", () => {
  const result = resolveAgentLaunch({ agent: "codex", mintId: () => MINTED });
  assert.deepEqual(result, { cmd: "codex", conv: null });
});

test("AC-3: {agent:'codex', resume:true} -> `codex resume --last`, conv null", () => {
  const result = resolveAgentLaunch({ agent: "codex", resume: true, mintId: () => MINTED });
  assert.deepEqual(result, { cmd: "codex resume --last", conv: null });
});

test("AC-3: {agent:'codex', resumeId} -> `codex resume <uuid>`, conv is that same id", () => {
  const result = resolveAgentLaunch({ agent: "codex", resumeId: RESUME_ID, mintId: () => MINTED });
  assert.deepEqual(result, { cmd: `codex resume ${RESUME_ID}`, conv: RESUME_ID });
});

test("resumeId wins over the legacy resume flag for codex too", () => {
  const result = resolveAgentLaunch({ agent: "codex", resumeId: RESUME_ID, resume: true, mintId: () => MINTED });
  assert.equal(result.cmd, `codex resume ${RESUME_ID}`);
});

test("AC-3: a fresh codex launch with model/permissionMode/worktree emits NONE of the Claude flags", () => {
  const result = resolveAgentLaunch({
    agent: "codex",
    model: "claude-x",
    permissionMode: "auto",
    worktree: true,
    mintId: () => MINTED,
  });
  // Auto mode is Codex's own flag for it, never Claude's.
  assert.equal(result.cmd, "codex --approve-for-me");
  for (const flag of ["--model", "--permission-mode", "--session-id", "--worktree"]) {
    assert.ok(!result.cmd.includes(flag), `must not contain ${flag}`);
  }
  assert.equal(result.conv, null, "a fresh codex launch never knows its conversation id");
});

// FR-4: a fresh Codex launch opens on the chosen Codex model + effort.
test("FR-4: fresh codex with valid codexModel + codexEffort emits `-m <model> -c model_reasoning_effort=<effort>`", () => {
  const result = resolveAgentLaunch({ agent: "codex", codexModel: "gpt-6-astra", codexEffort: "high", mintId: () => MINTED });
  assert.deepEqual(result, { cmd: "codex -m gpt-6-astra -c model_reasoning_effort=high", conv: null });
});

test("FR-4: emits NEITHER flag when only one of codexModel/codexEffort is present", () => {
  assert.equal(resolveAgentLaunch({ agent: "codex", codexModel: "gpt-6-astra", mintId: () => MINTED }).cmd, "codex");
  assert.equal(resolveAgentLaunch({ agent: "codex", codexEffort: "high", mintId: () => MINTED }).cmd, "codex");
});

test("FR-4: accepts every Codex effort level, minimal through xhigh", () => {
  for (const effort of ["minimal", "low", "medium", "high", "xhigh"]) {
    assert.equal(
      resolveAgentLaunch({ agent: "codex", codexModel: "gpt-6-astra", codexEffort: effort, mintId: () => MINTED }).cmd,
      `codex -m gpt-6-astra -c model_reasoning_effort=${effort}`
    );
  }
});

test("FR-4: drops an invalid effort (incl. Claude-only \"max\") -> bare codex", () => {
  assert.equal(resolveAgentLaunch({ agent: "codex", codexModel: "gpt-6-astra", codexEffort: "turbo", mintId: () => MINTED }).cmd, "codex");
  assert.equal(resolveAgentLaunch({ agent: "codex", codexModel: "gpt-6-astra", codexEffort: "max", mintId: () => MINTED }).cmd, "codex");
});

test("FR-4: drops a model with whitespace/shell metacharacters -> bare codex (never interpolated)", () => {
  for (const bad of ["gpt; rm -rf /", "gpt $(whoami)", "gpt 6", "gpt`x`", "gpt|y"]) {
    assert.equal(resolveAgentLaunch({ agent: "codex", codexModel: bad, codexEffort: "high", mintId: () => MINTED }).cmd, "codex");
  }
});

test("FR-4: never emits the Codex model/effort on a resume", () => {
  assert.equal(
    resolveAgentLaunch({ agent: "codex", resumeId: RESUME_ID, codexModel: "gpt-6-astra", codexEffort: "high", mintId: () => MINTED }).cmd,
    `codex resume ${RESUME_ID}`
  );
  assert.equal(
    resolveAgentLaunch({ agent: "codex", resume: true, codexModel: "gpt-6-astra", codexEffort: "high", mintId: () => MINTED }).cmd,
    "codex resume --last"
  );
});

test("FR-4: never emits the Codex model/effort for a Claude launch", () => {
  const result = resolveAgentLaunch({ agent: "claude", codexModel: "gpt-6-astra", codexEffort: "high", mintId: () => MINTED });
  assert.ok(!result.cmd.includes("gpt-6-astra"));
  assert.ok(!result.cmd.includes("model_reasoning_effort"));
});

test("codex resume/resumeId branches also never receive Claude-only flags", () => {
  const resumed = resolveAgentLaunch({ agent: "codex", resume: true, model: "opus", worktree: true, mintId: () => MINTED });
  assert.equal(resumed.cmd, "codex resume --last");
  const exact = resolveAgentLaunch({
    agent: "codex",
    resumeId: RESUME_ID,
    permissionMode: "auto",
    worktree: true,
    mintId: () => MINTED,
  });
  assert.equal(exact.cmd, `codex resume ${RESUME_ID}`);
});

test("an explicit --cmd override wins for codex too, and mintId is never called", () => {
  let minted = false;
  const result = resolveAgentLaunch({
    agent: "codex",
    explicitCmd: "bash",
    resumeId: RESUME_ID,
    resume: true,
    mintId: () => {
      minted = true;
      return MINTED;
    },
  });
  assert.deepEqual(result, { cmd: "bash", conv: null });
  assert.equal(minted, false);
});

// ── Remote Control (task 5c8969cc) ──────────────────────────────────────────
// `--remote-control [name]` takes an OPTIONAL name, so the flag must sit
// IMMEDIATELY after `claude` (index.js appends the bootstrap prompt as the next
// bare argv element; anywhere later it would become the session name).

test("fresh + remoteControl -> `claude --remote-control --session-id <id>`", () => {
  const result = resolveClaudeLaunch({ remoteControl: true, mintId: () => MINTED });
  assert.deepEqual(result, { cmd: `claude --remote-control --session-id ${MINTED}`, conv: MINTED });
});

test("every flag together, in order: --remote-control first, then session-id/model/permission-mode/worktree", () => {
  const result = resolveClaudeLaunch({
    remoteControl: true,
    model: "opus",
    permissionMode: "auto",
    worktree: true,
    mintId: () => MINTED,
  });
  assert.equal(
    result.cmd,
    `claude --remote-control --session-id ${MINTED} --model opus --permission-mode auto --worktree ${MINTED}`
  );
});

test("resumeId + remoteControl -> `claude --remote-control --resume <id>`", () => {
  const result = resolveClaudeLaunch({ resumeId: RESUME_ID, remoteControl: true, mintId: () => MINTED });
  assert.deepEqual(result, { cmd: `claude --remote-control --resume ${RESUME_ID}`, conv: RESUME_ID });
});

test("legacy resume + remoteControl -> `claude --remote-control --continue`", () => {
  const result = resolveClaudeLaunch({ resume: true, remoteControl: true, mintId: () => MINTED });
  assert.deepEqual(result, { cmd: "claude --remote-control --continue", conv: null });
});

test("--remote-control is token[1], immediately after `claude`, in all three Claude branches", () => {
  for (const extra of [{}, { resumeId: RESUME_ID }, { resume: true }]) {
    const tokens = resolveClaudeLaunch({ ...extra, remoteControl: true, model: "opus", mintId: () => MINTED }).cmd.split(" ");
    assert.equal(tokens[0], "claude");
    assert.equal(tokens[1], "--remote-control");
    assert.equal(tokens.filter((t) => t === "--remote-control").length, 1);
  }
});

test("remoteControl false/undefined/'1'/'true'/1 -> byte-identical to today's commands (strict true only)", () => {
  for (const remoteControl of [false, undefined, "1", "true", 1]) {
    assert.equal(resolveClaudeLaunch({ remoteControl, mintId: () => MINTED }).cmd, `claude --session-id ${MINTED}`);
    assert.equal(resolveClaudeLaunch({ remoteControl, resumeId: RESUME_ID, mintId: () => MINTED }).cmd, `claude --resume ${RESUME_ID}`);
    assert.equal(resolveClaudeLaunch({ remoteControl, resume: true, mintId: () => MINTED }).cmd, "claude --continue");
  }
});

test("an explicit --cmd override is never touched by remoteControl", () => {
  assert.deepEqual(resolveClaudeLaunch({ explicitCmd: "bash", remoteControl: true, mintId: () => MINTED }), {
    cmd: "bash",
    conv: null,
  });
  assert.deepEqual(
    resolveAgentLaunch({ agent: "codex", explicitCmd: "bash", remoteControl: true, mintId: () => MINTED }),
    { cmd: "bash", conv: null }
  );
});

test("codex fresh/resume/resumeId with remoteControl:true never contains --remote-control", () => {
  for (const extra of [{}, { resume: true }, { resumeId: RESUME_ID }]) {
    const { cmd } = resolveAgentLaunch({ agent: "codex", ...extra, remoteControl: true, mintId: () => MINTED });
    assert.ok(!cmd.includes("--remote-control"), cmd);
    assert.ok(cmd.startsWith("codex"), cmd);
  }
});

test("resolveAgentLaunch passes remoteControl through to the Claude branch", () => {
  assert.equal(
    resolveAgentLaunch({ remoteControl: true, mintId: () => MINTED }).cmd,
    `claude --remote-control --session-id ${MINTED}`
  );
});

// ── Task 18a37612: Claude starting effort (`--effort <level>`) ──────────────

test("fresh + effort -> `--effort <level>` after --model, before --permission-mode/--worktree", () => {
  assert.equal(
    resolveAgentLaunch({ effort: "high", mintId: () => MINTED }).cmd,
    `claude --session-id ${MINTED} --effort high`
  );
  assert.equal(
    resolveAgentLaunch({
      remoteControl: true,
      model: "opus",
      effort: "xhigh",
      permissionMode: "auto",
      worktree: true,
      mintId: () => MINTED,
    }).cmd,
    `claude --remote-control --session-id ${MINTED} --model opus --effort xhigh --permission-mode auto --worktree ${MINTED}`
  );
});

test("effort is applied to resume by id and to legacy --continue (a resume does not keep its effort)", () => {
  assert.equal(
    resolveAgentLaunch({ resumeId: RESUME_ID, effort: "max", mintId: () => MINTED }).cmd,
    `claude --resume ${RESUME_ID} --effort max`
  );
  assert.equal(
    resolveAgentLaunch({ resume: true, effort: "low", remoteControl: true, mintId: () => MINTED }).cmd,
    "claude --remote-control --continue --effort low"
  );
});

test("every Claude level is accepted", () => {
  for (const effort of ["low", "medium", "high", "xhigh", "max"]) {
    assert.ok(resolveClaudeLaunch({ effort, mintId: () => MINTED }).cmd.endsWith(` --effort ${effort}`));
  }
});

test("absent or invalid effort -> byte-identical to today's commands", () => {
  for (const effort of [undefined, null, "", "ultracode", "minimal", "High", "high; rm -rf /", "high --x", 1, true]) {
    assert.equal(resolveAgentLaunch({ effort, mintId: () => MINTED }).cmd, `claude --session-id ${MINTED}`);
    assert.equal(resolveAgentLaunch({ effort, resumeId: RESUME_ID, mintId: () => MINTED }).cmd, `claude --resume ${RESUME_ID}`);
    assert.equal(resolveAgentLaunch({ effort, resume: true, mintId: () => MINTED }).cmd, "claude --continue");
  }
});

test("an explicit --cmd override never gets --effort", () => {
  assert.deepEqual(resolveAgentLaunch({ explicitCmd: "bash", effort: "high", mintId: () => MINTED }), { cmd: "bash", conv: null });
});

test("a Codex launch never carries the Claude --effort, and keeps its own pair", () => {
  assert.equal(
    resolveAgentLaunch({ agent: "codex", effort: "high", mintId: () => MINTED }).cmd,
    "codex"
  );
  assert.equal(
    resolveAgentLaunch({ agent: "codex", effort: "max", codexModel: "gpt-5.6-terra", codexEffort: "medium", mintId: () => MINTED }).cmd,
    "codex -m gpt-5.6-terra -c model_reasoning_effort=medium"
  );
  for (const extra of [{ resume: true }, { resumeId: RESUME_ID }]) {
    assert.ok(!resolveAgentLaunch({ agent: "codex", effort: "high", ...extra, mintId: () => MINTED }).cmd.includes("--effort"));
  }
});

test("antigravity: fresh, resume and exact resume use agy and never carry Claude or Codex flags", () => {
  const base = { agent: "antigravity", model: "opus", codexModel: "gpt-5", codexEffort: "high", permissionMode: "auto", worktree: true, remoteControl: true, effort: "high", mintId: () => MINTED };
  const tail = ["--remote-control"];
  // Auto mode and Remote Control are Antigravity's own flags; nothing of Claude's or Codex's.
  assert.deepEqual(resolveAgentLaunch(base), { cmd: "agy --mode auto", conv: null, tail });
  assert.deepEqual(resolveAgentLaunch({ ...base, resume: true }), { cmd: "agy -c", conv: null, tail });
  assert.deepEqual(resolveAgentLaunch({ ...base, resumeId: RESUME_ID }), { cmd: `agy --conversation ${RESUME_ID}`, conv: RESUME_ID, tail });
  assert.deepEqual(resolveAgentLaunch({ ...base, explicitCmd: "bash" }), { cmd: "bash", conv: null });
});

// ── Auto mode, model and Remote Control for Codex and Antigravity (card ea6519ad) ──

const NEVER = /dangerously|yolo|danger-full-access|always-proceed|bypass|--full-auto/;
const launchFor = (opts) => resolveAgentLaunch({ ...opts, mintId: () => MINTED });

test("fresh codex in auto mode adds --approve-for-me, after the model pair", () => {
  assert.equal(
    launchFor({ agent: "codex", permissionMode: "auto", codexModel: "gpt-6.1-terra", codexEffort: "medium" }).cmd,
    "codex -m gpt-6.1-terra -c model_reasoning_effort=medium --approve-for-me"
  );
});

test("codex gets no auto flag for any other permission mode", () => {
  for (const permissionMode of [undefined, "acceptEdits", "bypassPermissions", "plan"]) {
    assert.equal(launchFor({ agent: "codex", permissionMode }).cmd, "codex", String(permissionMode));
  }
});

test("codex never gets a Remote Control flag (on hold)", () => {
  for (const extra of [{}, { resume: true }, { resumeId: RESUME_ID }]) {
    const result = launchFor({ agent: "codex", remoteControl: true, ...extra });
    assert.ok(!result.cmd.includes("remote"), result.cmd);
    assert.equal(result.tail, undefined);
  }
});

test("fresh antigravity takes its model, effort and auto mode", () => {
  assert.equal(
    launchFor({ agent: "antigravity", antigravityModel: "gemini-4-neon", antigravityEffort: "xhigh", permissionMode: "auto" }).cmd,
    "agy --model gemini-4-neon --effort xhigh --mode auto"
  );
});

test("an Antigravity model with no effort levels goes without --effort", () => {
  assert.equal(launchFor({ agent: "antigravity", antigravityModel: "gemini-pro-orchestrator" }).cmd, "agy --model gemini-pro-orchestrator");
});

test("an unsafe Antigravity model or effort is never put on the command line", () => {
  for (const antigravityModel of ["two words", "x;rm", "--dangerously-skip-permissions", "$(x)", "a".repeat(101)]) {
    assert.equal(launchFor({ agent: "antigravity", antigravityModel, antigravityEffort: "high" }).cmd, "agy", antigravityModel);
  }
  for (const antigravityEffort of ["max", "minimal", "ultra", "high --mode auto"]) {
    assert.equal(launchFor({ agent: "antigravity", antigravityModel: "gemini-4-neon", antigravityEffort }).cmd, "agy", antigravityEffort);
  }
  assert.equal(launchFor({ agent: "antigravity", antigravityEffort: "high" }).cmd, "agy", "an effort alone is not sent");
});

test("antigravity never reads Claude's or Codex's model", () => {
  assert.equal(launchFor({ agent: "antigravity", model: "opus", effort: "high", codexModel: "gpt-6.1-terra", codexEffort: "high", worktree: true }).cmd, "agy");
});

test("a resumed antigravity session is given the model it used, and never its mode", () => {
  const extras = { antigravityModel: "gemini-4-hydrogen-low", permissionMode: "auto" };
  assert.equal(launchFor({ agent: "antigravity", resumeId: RESUME_ID, ...extras }).cmd, `agy --conversation ${RESUME_ID} --model gemini-4-hydrogen-low`);
  assert.equal(launchFor({ agent: "antigravity", resume: true, ...extras }).cmd, "agy -c --model gemini-4-hydrogen-low");
});

test("a resumed antigravity session with no usable model opens without one", () => {
  for (const antigravityModel of [undefined, null, "", "x;rm", "--dangerously-skip-permissions"]) {
    assert.equal(launchFor({ agent: "antigravity", resumeId: RESUME_ID, antigravityModel }).cmd, `agy --conversation ${RESUME_ID}`, String(antigravityModel));
    assert.equal(launchFor({ agent: "antigravity", resume: true, antigravityModel }).cmd, "agy -c", String(antigravityModel));
  }
});

test("antigravity Remote Control rides fresh and resumed launches, as the very last argument", () => {
  for (const extra of [{}, { resume: true }, { resumeId: RESUME_ID }]) {
    const result = launchFor({ agent: "antigravity", remoteControl: true, ...extra });
    assert.deepEqual(result.tail, ["--remote-control"]);
    assert.ok(!result.cmd.includes("--remote-control"), "kept out of cmd, which the prompt is appended to");
  }
  assert.equal(launchFor({ agent: "antigravity", remoteControl: false }).tail, undefined);
});

test("no launch of any agent ever carries a bypass option", () => {
  for (const agent of ["claude", "codex", "antigravity"]) {
    for (const permissionMode of ["auto", "bypassPermissions", "dangerously-skip-permissions", "yolo"]) {
      const result = launchFor({ agent, permissionMode, remoteControl: true, antigravityModel: "gemini-4-neon", antigravityEffort: "high" });
      assert.ok(!NEVER.test([result.cmd, ...(result.tail ?? [])].join(" ")), `${agent} ${permissionMode}: ${result.cmd}`);
    }
  }
});

test("an explicit --cmd override gets none of the Antigravity options", () => {
  const result = launchFor({ agent: "antigravity", explicitCmd: "bash", remoteControl: true, permissionMode: "auto", antigravityModel: "gemini-4-neon", antigravityEffort: "high" });
  assert.deepEqual(result, { cmd: "bash", conv: null });
});
