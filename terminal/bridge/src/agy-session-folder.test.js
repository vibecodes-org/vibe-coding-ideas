// Run: cd terminal/bridge && node --test
// Card 1107: Antigravity runs shell commands in the FIRST workspace folder of
// its list. The session folder (--add-dir) must therefore sit INSIDE the
// project, whose path it then starts with. These tests fail if it goes back to
// the system temp folder, for a fresh launch or a resume.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPrivateFiles } from "./private-files.js";
import { antigravityLaunchFlags } from "./session-agents.js";
import {
  AGY_EXCLUDE_LINE,
  antigravitySessionFolderPlan,
  ensureExcludeEntry,
  placeAntigravitySessionFolder,
  sweepStaleAntigravityFolders,
} from "./agy-session-folder.js";

const PROJECT = path.join(path.sep, "work", "projects", "app");
const inside = (/** @type {string} */ child, /** @type {string} */ project) => path.resolve(child).startsWith(project + path.sep);

for (const [label, kind] of /** @type {const} */ ([["a .git folder", "dir"], ["a .git file (worktree)", "file"], ["no git", "none"]])) {
  test(`plan: with ${label} the session folder is inside the project, not the temp folder`, () => {
    const plan = antigravitySessionFolderPlan(PROJECT, { kindOfGit: () => kind });
    assert.ok(inside(path.join(plan.parent, plan.prefix + "x"), PROJECT), `${plan.parent} must be under ${PROJECT}`);
    assert.ok(!path.join(plan.parent, plan.prefix).startsWith(os.tmpdir()));
  });
}

test("plan: a .git folder holds it inside .git; a worktree or non-git folder gets a hidden folder", () => {
  assert.deepEqual(antigravitySessionFolderPlan(PROJECT, { kindOfGit: () => "dir" }), { parent: path.join(PROJECT, ".git"), prefix: "vibecodes-agy-", hidden: false, gitIsFile: false });
  assert.deepEqual(antigravitySessionFolderPlan(PROJECT, { kindOfGit: () => "file" }), { parent: PROJECT, prefix: ".vibecodes-agy-", hidden: true, gitIsFile: true });
  assert.deepEqual(antigravitySessionFolderPlan(PROJECT, { kindOfGit: () => "none" }), { parent: PROJECT, prefix: ".vibecodes-agy-", hidden: true, gitIsFile: false });
});

test("plan: a relative project path still gives an absolute folder (fresh and resume use the same rule)", () => {
  const plan = antigravitySessionFolderPlan("some/rel", { kindOfGit: () => "none" });
  assert.ok(path.isAbsolute(plan.parent));
});

test("--add-dir is always absolute (a relative one loses the board's agents)", () => {
  const flags = antigravityLaunchFlags(path.join(PROJECT, ".git", "vibecodes-agy-abc"));
  assert.ok(path.isAbsolute(flags[flags.indexOf("--add-dir") + 1]));
  const rel = antigravityLaunchFlags(".git/vibecodes-agy-abc");
  assert.ok(path.isAbsolute(rel[rel.indexOf("--add-dir") + 1]));
});

function scratchProject(/** @type {"dir" | "file" | "none"} */ git) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-proj-")));
  if (git === "dir") fs.mkdirSync(path.join(root, ".git", "info"), { recursive: true });
  if (git === "file") fs.writeFileSync(path.join(root, ".git"), "gitdir: /elsewhere\n");
  return root;
}

for (const git of /** @type {const} */ (["dir", "file", "none"])) {
  test(`placing: with ${git === "dir" ? "a .git folder" : git === "file" ? "a worktree" : "no git"} the real folder is inside the project, private, and removed on exit`, { skip: process.platform === "win32" }, () => {
    const root = scratchProject(git);
    const excludePath = path.join(root, "exclude-file");
    try {
      const pf = createPrivateFiles();
      pf.writeNested(".agents/agents/x.md", "agent"); // written BEFORE the folder is known (fresh launch)
      const oldDir = /** @type {string} */ (pf.dir);
      assert.ok(oldDir.startsWith(os.tmpdir()));
      const dir = placeAntigravitySessionFolder(root, pf, { gitExcludePath: () => excludePath });
      assert.ok(dir && inside(dir, root), `${dir} must be under ${root}`);
      assert.equal(fs.existsSync(oldDir), false, "temp folder removed");
      assert.equal(fs.readFileSync(path.join(dir, ".agents/agents/x.md"), "utf8"), "agent", "agent files carried over");
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      const f = pf.write("start-prompt.md", "go");
      assert.equal(fs.statSync(f).mode & 0o777, 0o600);
      assert.ok(inside(f, root));
      assert.ok(inside(antigravityLaunchFlags(pf.pathFor(""))[3], root));
      if (git === "file") assert.ok(fs.readFileSync(excludePath, "utf8").includes(AGY_EXCLUDE_LINE));
      else assert.equal(fs.existsSync(excludePath), false);
      pf.remove();
      assert.equal(fs.existsSync(dir), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test("placing: a resume (nothing written yet) uses the same folder rule", { skip: process.platform === "win32" }, () => {
  const root = scratchProject("dir");
  try {
    const pf = createPrivateFiles();
    const dir = placeAntigravitySessionFolder(root, pf);
    assert.ok(dir && dir.startsWith(path.join(root, ".git", "vibecodes-agy-")));
    pf.remove();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("placing: when the project can't hold the folder it says so and keeps the old folder (never silent)", { skip: process.platform === "win32" }, () => {
  const pf = createPrivateFiles();
  pf.write("a.txt", "x");
  const before = pf.dir;
  /** @type {string[]} */
  const logs = [];
  const dir = placeAntigravitySessionFolder(path.join(os.tmpdir(), "no-such-project-xyz"), pf, { log: (_level, m) => logs.push(m) });
  assert.equal(dir, null);
  assert.equal(pf.dir, before);
  assert.ok(logs.some((m) => /couldn't make/.test(m)));
  pf.remove();
});

test("sweep: leftovers older than a day are removed; recent ones and other folders stay", { skip: process.platform === "win32" }, () => {
  const root = scratchProject("dir");
  try {
    const oldGit = path.join(root, ".git", "vibecodes-agy-old");
    const newGit = path.join(root, ".git", "vibecodes-agy-new");
    const oldHidden = path.join(root, ".vibecodes-agy-old");
    const other = path.join(root, ".git", "hooks-old");
    for (const d of [oldGit, newGit, oldHidden, other]) fs.mkdirSync(d);
    const longAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    for (const d of [oldGit, oldHidden, other]) fs.utimesSync(d, longAgo, longAgo);
    const removed = sweepStaleAntigravityFolders(root);
    assert.deepEqual(removed.sort(), [oldGit, oldHidden].sort());
    assert.ok(fs.existsSync(newGit) && fs.existsSync(other));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("exclude entry is added once", () => {
  const root = scratchProject("none");
  try {
    const f = path.join(root, "info", "exclude");
    assert.equal(ensureExcludeEntry(f), true);
    assert.equal(ensureExcludeEntry(f), true);
    assert.equal(fs.readFileSync(f, "utf8").split("\n").filter((l) => l === AGY_EXCLUDE_LINE).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
