// Run: cd terminal/bridge && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { countAgentSessionsInFolder, decideWorktree, isAgentCommand, isInsideFolder, lsofEnv, parseLsofCwds, parsePsList } from "./folder-peers.js";

const F = "/p/my app";
function run(procs, { platform = "darwin", selfPid = 1, ps, lsof, realpath = (p) => p } = {}) {
  const psOut = procs.map((p) => `${p.pid} ${p.comm}`).join("\n");
  const lsOut = procs.map((p) => `p${p.pid}\nfcwd\nn${p.cwd}`).join("\n");
  return countAgentSessionsInFolder(F, {
    platform, selfPid, realpath,
    runPs: ps || (() => ({ stdout: psOut, status: 0 })),
    runLsof: lsof || (() => ({ stdout: lsOut, status: 0 })),
  });
}

test("exact folder and subfolder count", () => {
  assert.equal(run([{ pid: 5, comm: "claude", cwd: F }]).count, 1);
  assert.equal(run([{ pid: 5, comm: "claude", cwd: `${F}/src` }]).count, 1);
});
test("worktree copies, parents and prefix siblings do not count", () => {
  assert.equal(run([{ pid: 5, comm: "claude", cwd: `${F}/.claude/worktrees/x` }]).count, 0);
  assert.equal(run([{ pid: 5, comm: "claude", cwd: "/p" }]).count, 0);
  assert.equal(run([{ pid: 5, comm: "claude", cwd: "/p/my app-2" }]).count, 0);
});
test("non-agent processes and the desktop app do not count", () => {
  for (const comm of ["zsh", "node", "python", "Claude"]) assert.equal(run([{ pid: 5, comm, cwd: F }]).count, 0);
});
test("agent command shapes", () => {
  assert.ok(isAgentCommand("/Users/x/.local/bin/claude"));
  assert.ok(isAgentCommand("/Users/x/.local/share/claude/versions/2.1.0"));
  assert.ok(isAgentCommand("codex"));
  assert.ok(isAgentCommand("agy"));
  assert.ok(!isAgentCommand("Claude"));
  assert.equal(run([{ pid: 5, comm: "codex", cwd: F }, { pid: 6, comm: "agy", cwd: F }]).count, 2);
});
test("own pid is excluded", () => {
  assert.equal(run([{ pid: 9, comm: "claude", cwd: F }], { selfPid: 9 }).count, 0);
});
test("lsof parsing: several pids, partial output, spaces", () => {
  const m = parseLsofCwds("p5\nfcwd\nn/p/my app\np7\nfcwd\nn/q\n");
  assert.equal(m.get(5), "/p/my app");
  assert.equal(m.get(7), "/q");
  const r = run([{ pid: 5, comm: "claude", cwd: F }, { pid: 6, comm: "claude", cwd: F }],
    { lsof: () => ({ stdout: `p5\nfcwd\nn${F}\n`, status: 1 }) });
  assert.equal(r.count, 1);
  assert.deepEqual(parsePsList("  12 claude\n13 /a b/codex\n"), [{ pid: 12, comm: "claude" }, { pid: 13, comm: "/a b/codex" }]);
});
test("failures give null, never a count", () => {
  assert.equal(run([], { ps: () => { throw new Error("x"); } }).reason, "ps-failed");
  assert.equal(run([], { ps: () => ({ error: new Error("ETIMEDOUT") }) }).count, null);
  assert.equal(run([], { ps: () => ({ stdout: "" }) }).count, null);
  assert.equal(run([{ pid: 5, comm: "claude", cwd: F }], { lsof: () => ({ stdout: "" }) }).reason, "lsof-failed");
  assert.equal(run([{ pid: 5, comm: "claude", cwd: F }], { lsof: () => { throw new Error("x"); } }).count, null);
  assert.deepEqual(run([], { platform: "win32" }), { count: null, reason: "unsupported-platform" });
});
test("no agent processes: zero without calling lsof", () => {
  let called = false;
  const r = run([{ pid: 5, comm: "zsh", cwd: F }], { lsof: () => { called = true; return {}; } });
  assert.equal(r.count, 0);
  assert.equal(called, false);
});
test("symlinked folder compares by real path", () => {
  const realpath = (p) => (p === "/link" ? "/real" : p);
  const r = countAgentSessionsInFolder("/link", {
    platform: "linux", selfPid: 1, realpath,
    runPs: () => ({ stdout: "5 claude" }),
    runLsof: () => ({ stdout: "p5\nfcwd\nn/real\n" }),
  });
  assert.equal(r.count, 1);
  assert.ok(isInsideFolder("/real/a", "/real"));
});
test("decideWorktree table", () => {
  const d = (requested, isolateHere, localPeers, explicitCmd = false) => decideWorktree({ requested, isolateHere, localPeers, explicitCmd });
  assert.equal(d(false, false, 1), true);
  assert.equal(d(true, false, 0), false);
  assert.equal(d(true, true, 0), true);
  assert.equal(d(false, false, null), false);
  assert.equal(d(true, true, null), true);
  assert.equal(d(true, true, 1, true), false);
  assert.equal(d(true, false, null), false);
});

test("card 1187: lsof is asked for readable names, so a folder with an accent is still found", { skip: process.platform === "win32" }, async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { spawn, spawnSync } = await import("node:child_process");
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lsof é ")));
  const child = spawn(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)"], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
  try {
    await new Promise((r) => child.stdout.once("data", r));
    // The helper is started with no language set, which is what broke this.
    const env = lsofEnv({ PATH: process.env.PATH });
    const out = spawnSync("lsof", ["-a", "-p", String(child.pid), "-d", "cwd", "-Fpn"], { env, encoding: "utf8" });
    assert.equal(parseLsofCwds(out.stdout).get(child.pid), dir);
  } finally {
    child.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
