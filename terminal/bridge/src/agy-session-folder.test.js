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

const PROJECT = path.resolve(path.sep, "work", "projects", "app");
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
      const dir = placeAntigravitySessionFolder(root, pf, { gitExcludePath: () => (git === "none" ? null : excludePath) });
      assert.ok(dir && inside(dir, root), `${dir} must be under ${root}`);
      assert.equal(fs.existsSync(oldDir), false, "temp folder removed");
      assert.equal(fs.readFileSync(path.join(dir, ".agents/agents/x.md"), "utf8"), "agent", "agent files carried over");
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      const f = pf.write("start-prompt.md", "go");
      assert.equal(fs.statSync(f).mode & 0o777, 0o600);
      assert.ok(inside(f, root));
      assert.ok(inside(antigravityLaunchFlags(pf.pathFor(""))[3], root));
      if (git !== "dir") assert.ok(git === "none" ? !fs.existsSync(excludePath) : fs.readFileSync(excludePath, "utf8").includes(AGY_EXCLUDE_LINE));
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

test("sweep: leftovers older than a week are removed; recent ones and other folders stay", { skip: process.platform === "win32" }, () => {
  const root = scratchProject("dir");
  try {
    const oldGit = path.join(root, ".git", "vibecodes-agy-old");
    const newGit = path.join(root, ".git", "vibecodes-agy-new");
    const oldHidden = path.join(root, ".vibecodes-agy-old");
    const other = path.join(root, ".git", "hooks-old");
    for (const d of [oldGit, newGit, oldHidden, other]) fs.mkdirSync(d);
    const longAgo = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000);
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

// Card 1107 round 3: the hidden folder must never show up to git, wherever the
// project sits in a repo (real git, real filesystem, no injected helpers).
import { execFileSync } from "node:child_process";
const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
function realRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-repo-")));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "t@example.com"]);
  git(root, ["config", "user.name", "t"]);
  fs.mkdirSync(path.join(root, "app"));
  fs.writeFileSync(path.join(root, "app", "a.txt"), "a");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "init"]);
  return root;
}
function placeAndCheck(/** @type {string} */ project) {
  const pf = createPrivateFiles();
  pf.writeNested(".agents/agents/x.md", "secret agent prompt");
  const dir = placeAntigravitySessionFolder(project, pf);
  assert.ok(dir && inside(dir, project), `${dir} must be inside ${project}`);
  pf.write("start-prompt.md", "secret start prompt");
  assert.equal(git(project, ["status", "--porcelain", "-uall"]), "", "git must see nothing");
  git(project, ["add", "-A"]);
  assert.equal(git(project, ["status", "--porcelain", "-uall"]), "", "git add -A must stage nothing");
  pf.remove();
}

test("git never sees the session folder: project is a subfolder of a repo", { skip: process.platform === "win32" }, () => {
  const root = realRepo();
  try { placeAndCheck(path.join(root, "app")); } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("git never sees the session folder: project is a git worktree", { skip: process.platform === "win32" }, () => {
  const root = realRepo();
  const wt = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agy-wt-"))), "wt");
  try {
    git(root, ["worktree", "add", "-q", wt, "-b", "side"]);
    placeAndCheck(wt);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(path.dirname(wt), { recursive: true, force: true });
  }
});

test("git never sees the session folder: project is the repo top folder", { skip: process.platform === "win32" }, () => {
  const root = realRepo();
  try { placeAndCheck(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("inside a work tree, if the exclude entry can't be written the folder is NOT made in the project", { skip: process.platform === "win32" }, () => {
  const root = realRepo();
  try {
    const pf = createPrivateFiles();
    pf.write("a.txt", "x");
    const before = pf.dir;
    const logs = /** @type {string[]} */ ([]);
    const dir = placeAntigravitySessionFolder(path.join(root, "app"), pf, { gitExcludePath: () => path.join(root, "app", "a.txt", "nope", "exclude"), log: (_l, m) => logs.push(m) });
    assert.equal(dir, null);
    assert.equal(pf.dir, before);
    assert.equal(fs.readdirSync(path.join(root, "app")).some((n) => n.startsWith(".vibecodes-agy-")), false);
    assert.ok(logs.length > 0);
    pf.remove();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("sweep: 3-day-old leftovers stay (7-day cut-off) and links are never followed", { skip: process.platform === "win32" }, () => {
  const root = scratchProject("none");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "agy-outside-"));
  try {
    const d3 = path.join(root, ".vibecodes-agy-3d");
    const d9 = path.join(root, ".vibecodes-agy-9d");
    fs.mkdirSync(d3); fs.mkdirSync(d9);
    fs.utimesSync(d3, new Date(Date.now() - 3 * 864e5), new Date(Date.now() - 3 * 864e5));
    fs.utimesSync(d9, new Date(Date.now() - 9 * 864e5), new Date(Date.now() - 9 * 864e5));
    const link = path.join(root, ".vibecodes-agy-link");
    fs.symlinkSync(outside, link);
    fs.utimesSync(outside, new Date(Date.now() - 9 * 864e5), new Date(Date.now() - 9 * 864e5));
    assert.deepEqual(sweepStaleAntigravityFolders(root), [d9]);
    assert.ok(fs.existsSync(d3) && fs.existsSync(outside) && fs.lstatSync(link).isSymbolicLink());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
