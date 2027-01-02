// Unit tests for the bridge's folder progress / failure lines (card 6b2cb8ac).
// The strings come from the approved mock, docs/terminal-fresh-mac-folder-mock.html.
// Run: cd terminal/bridge && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  local,
  displayPath,
  progressLine,
  failureLines,
  earlyExitLine,
  agentEndLine,
  promptFolderNote,
  copyMadeLines,
  copyRestoredLine,
  copyGoneLine,
  ownCopyNote,
  codexRemoteLine,
  optionLeftOutLine,
  resumeModelUnknownLine,
} from "./bridge-copy.js";

const HOME = "/Users/you";
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
const REPO = { owner: "vibecodes-org", name: "vibe-coding-ideas", cloneUrl: "https://github.com/vibecodes-org/vibe-coding-ideas.git" };

test("displayPath shortens the home folder to ~", () => {
  assert.equal(displayPath("/Users/you/code/x", HOME), "~/code/x");
  assert.equal(displayPath("/Users/you", HOME), "~");
  assert.equal(displayPath("/Users/younger/x", HOME), "/Users/younger/x");
  assert.equal(displayPath("/opt/x", HOME), "/opt/x");
});

test("progress lines match the mock (section 1)", { skip: process.platform === "win32" && "asserts the Mac wording; the PC wording is covered in windows-paths.test.js" }, () => {
  const ctx = { home: HOME, agent: "claude", repoName: "vibe-coding-ideas" };
  assert.equal(strip(progressLine({ kind: "looking", repoName: "vibe-coding-ideas" }, ctx)), "VibeCodes  Looking for vibe-coding-ideas on this Mac…\r\n");
  assert.equal(
    strip(progressLine({ kind: "found", path: "/Users/you/code/vibe-coding-ideas", alsoFound: [] }, ctx)),
    "VibeCodes  Found it: ~/code/vibe-coding-ideas\r\nVibeCodes  Starting Claude Code there.\r\n",
  );
  assert.equal(
    strip(progressLine({ kind: "found", path: "/Users/you/projects/vibe-coding-ideas", alsoFound: ["/Users/you/old/vibe-coding-ideas"] }, ctx)),
    "VibeCodes  Found 2 copies. Using the one you used most recently: ~/projects/vibe-coding-ideas\r\n" +
      "VibeCodes  (The other one is ~/old/vibe-coding-ideas.)\r\n" +
      "VibeCodes  Starting Claude Code there.\r\n",
  );
  assert.equal(
    strip(progressLine({ kind: "found", path: "/Users/you/a/x", alsoFound: ["/Users/you/b/x", "/Users/you/c/x"] }, ctx)),
    "VibeCodes  Found 3 copies. Using the one you used most recently: ~/a/x\r\n" +
      "VibeCodes  (The others are ~/b/x and ~/c/x.)\r\n" +
      "VibeCodes  Starting Claude Code there.\r\n",
  );
  assert.equal(
    strip(progressLine({ kind: "clone-start", repo: REPO, dest: "/Users/you/projects/vibe-coding-ideas" }, ctx)),
    "VibeCodes  It isn't on this Mac yet, so it's being downloaded from GitHub (vibecodes-org/vibe-coding-ideas) into ~/projects/vibe-coding-ideas.\r\n" +
      "VibeCodes  If your Mac asks to use your GitHub sign-in from the keychain, click Always Allow.\r\n",
  );
  assert.equal(strip(progressLine({ kind: "clone-progress", pct: 45 }, ctx)), "\rVibeCodes  Downloading… 45%");
  assert.equal(strip(progressLine({ kind: "clone-done" }, ctx)), "\r\nVibeCodes  Downloaded. Starting Claude Code there.\r\n");
  assert.equal(
    strip(progressLine({ kind: "created", path: "/Users/you/projects/my-new-idea" }, { ...ctx, agent: "codex" })),
    "VibeCodes  This board has no GitHub project yet, so it gets a new folder: ~/projects/my-new-idea\r\nVibeCodes  Starting Codex there.\r\n",
  );
});

test("the VibeCodes tag is teal (cyan); failure lines are yellow", () => {
  assert.ok(progressLine({ kind: "looking", repoName: "x" }, { home: HOME, agent: "claude" }).includes("\x1b[1;36mVibeCodes\x1b[0m"));
  for (const line of failureLines({ reason: "clone-failed", detail: "x" }, { home: HOME, agent: "claude", repo: REPO })) {
    assert.ok(line.startsWith("\x1b[33m"), JSON.stringify(line));
  }
});

test("failure lines name the cause in plain English", { skip: process.platform === "win32" && "asserts the Mac wording; the PC wording is covered in windows-paths.test.js" }, () => {
  const ctx = { home: HOME, agent: "claude", repo: REPO, folder: "/Users/you/projects/vibe-coding-ideas", newFolder: "/Users/you/projects/my-new-idea" };
  const text = (f) => failureLines(f, ctx).map(strip).join("");
  assert.equal(text({ reason: "folder-missing" }), "The project folder ~/projects/vibe-coding-ideas isn't on this Mac, so this conversation can't be reopened here.\r\n");
  assert.equal(text({ reason: "clone-no-access", detail: "remote: Repository not found." }), "GitHub said: remote: Repository not found.\r\n");
  assert.equal(text({ reason: "clone-failed", detail: "fatal: Could not resolve host: github.com" }), "GitHub said: fatal: Could not resolve host: github.com\r\n");
  assert.equal(text({ reason: "clone-failed", detail: "stalled" }), "The download from GitHub stopped before it finished.\r\n");
  assert.equal(
    text({ reason: "git-missing" }),
    "Git isn't installed yet, so the project can't be downloaded. Your Mac is showing Apple's installer now: click Install (it takes a few minutes), then start again.\r\n",
  );
  assert.equal(text({ reason: "folder-unavailable" }), "~/projects/my-new-idea couldn't be created on this Mac.\r\n");
  assert.equal(text({ reason: "folder-lookup-failed" }), "The helper on this Mac couldn't reach VibeCodes to look up this project's folder.\r\n");
  assert.equal(text({ reason: "folder-not-allowed" }), "This session won't start in that folder: it isn't a project folder.\r\n");
});

test("no line ever says token, relay or port", () => {
  const ctx = { home: HOME, agent: "claude", repo: REPO, folder: "/Users/you/p", newFolder: "/Users/you/projects/n" };
  const all = [
    ...["folder-missing", "clone-no-access", "clone-failed", "git-missing", "folder-unavailable", "folder-lookup-failed", "folder-not-allowed"].flatMap((reason) =>
      failureLines({ reason, detail: null }, ctx),
    ),
    earlyExitLine("claude", 1),
    promptFolderNote({ path: "/Users/you/p", how: "found" }),
  ].join("");
  assert.ok(!/\btoken\b|\brelay\b|\bport\b/i.test(all), all);
});

test("the early-exit line names the agent and the exit code", () => {
  assert.equal(strip(earlyExitLine("claude", 1)), "Claude Code stopped straight away (exit code 1).\r\n");
  assert.equal(strip(earlyExitLine("antigravity", 1)), "Antigravity stopped straight away (exit code 1).\r\n");
  assert.equal(strip(earlyExitLine("codex", 127)), "Codex stopped straight away (exit code 127).\r\n");
});

test("card 4cd8270f: the end line says when the agent was force-stopped or quit with an error, and nothing on a clean quit", { skip: process.platform === "win32" && "asserts the Mac wording; the PC wording is covered in windows-paths.test.js" }, () => {
  assert.equal(strip(agentEndLine("claude", { exitCode: 0, signal: 9 })), "Claude Code was force-stopped by something else on this Mac (signal 9).\r\n");
  assert.equal(strip(agentEndLine("claude", { exitCode: 0, signal: 15 })), "Claude Code was force-stopped by something else on this Mac (signal 15).\r\n");
  for (const signal of [1, 6, 11]) {
    assert.equal(strip(agentEndLine("claude", { exitCode: 0, signal })), `Claude Code stopped suddenly (signal ${signal}).\r\n`);
  }
  assert.equal(strip(agentEndLine("codex", { exitCode: 0, signal: 6 })), "Codex stopped suddenly (signal 6).\r\n");
  assert.equal(strip(agentEndLine("codex", { exitCode: 1, signal: 0 })), "Codex stopped with an error (exit code 1).\r\n");
  assert.equal(agentEndLine("claude", { exitCode: 0, signal: 0 }), null);
  assert.equal(agentEndLine("claude", { exitCode: 0 }), null);
  assert.equal(agentEndLine("claude", {}), null);
});

test("the prompt note tells the agent it is already in the folder", { skip: process.platform === "win32" && "asserts the Mac wording; the PC wording is covered in windows-paths.test.js" }, () => {
  assert.equal(
    promptFolderNote({ path: "/Users/you/code/x", how: "found" }),
    "VibeCodes note: you are already in this board's project folder on this Mac: /Users/you/code/x (found an existing copy). Work here. Ignore any other folder or clone instruction below, and don't cd elsewhere.",
  );
  assert.match(promptFolderNote({ path: "/p/x", how: "cloned" }), /\(downloaded it\)/);
  assert.match(promptFolderNote({ path: "/p/x", how: "created" }), /\(created it\)/);
  assert.match(promptFolderNote({ path: "/p/x", how: "saved" }), /\(this Mac's saved folder\)/);
});

test("card 1187: a session in its own copy is told where it is, on screen and in its start prompt", () => {
  assert.equal(
    strip(copyMadeLines({ id: "abc", branch: "worktree-abc" })),
    "Another session is working in this project, so this one has its own copy of the files:\r\n.claude/worktrees/abc  (branch worktree-abc)\r\n",
  );
  const note = ownCopyNote({ copy: "/p/x/.claude/worktrees/abc", branch: "worktree-abc", project: "/p/x" });
  assert.match(note, /your own copy of its files/);
  assert.match(note, /\/p\/x\/\.claude\/worktrees\/abc \(branch worktree-abc\)/);
  assert.match(note, /Don't edit the main folder at \/p\/x/);
  assert.match(strip(copyRestoredLine({ lost: false })), /set up again\. Its saved work is all here\./);
  assert.match(strip(copyRestoredLine({ lost: true })), /couldn't be brought back/);
  assert.doesNotMatch(strip(copyRestoredLine({ lost: true })), /all here/);
  assert.match(strip(copyGoneLine()), /couldn't be set up again, so it is running in the project folder/);
});

test("card 1187: the phone code is shown only when there is one to show", () => {
  assert.equal(
    strip(codexRemoteLine({ kind: "code", code: "ABCD-EFGH" })),
    "Remote Control is on. To link your phone: open ChatGPT on it, choose Codex, add a computer and enter ABCD-EFGH.\r\n",
  );
  for (const kind of ["linked", "unknown"]) {
    assert.equal(strip(codexRemoteLine({ kind })), "Remote Control is on. To carry on from your phone, open ChatGPT and choose Codex.\r\n");
  }
  assert.match(strip(codexRemoteLine({ kind: "no-code" })), /couldn't be made/);
});

test("card 1187: an option that can't be given is said, naming the right agent", () => {
  assert.match(strip(optionLeftOutLine("auto", { agent: "codex" })), /version of Codex doesn't have auto mode.*Update Codex/);
  assert.match(strip(optionLeftOutLine("auto", { agent: "antigravity" })), /version of Antigravity doesn't have auto mode/);
  assert.match(strip(optionLeftOutLine("remote-control", { agent: "codex" })), /signed in with your ChatGPT account/);
  assert.match(strip(optionLeftOutLine("remote-control", { agent: "antigravity" })), /version of Antigravity doesn't have Remote Control/);
  assert.equal(
    strip(optionLeftOutLine("model", { agent: "antigravity", model: "Gemini Neon", effort: "X-High" })),
    local("Note: Antigravity doesn't offer Gemini Neon at X-High on this Mac, so it started on its own default model. You can pick another in Settings → Model Tiers.\r\n"),
  );
  assert.match(strip(optionLeftOutLine("model", { agent: "antigravity", model: "Orchestrator (Neon)" })), /offer Orchestrator \(Neon\) on this (Mac|PC)/);
});

test("card 1187: a resumed session says when it couldn't keep the conversation's model", () => {
  assert.equal(
    strip(optionLeftOutLine("model", { agent: "antigravity", model: "gemini-9-low", resumed: true })),
    "Note: couldn't confirm Antigravity still offers gemini-9-low, the model this conversation was using, so it reopened on its own default model. Type /model to pick another.\r\n",
  );
  assert.equal(
    strip(resumeModelUnknownLine()),
    "Note: couldn't tell which model this conversation was using, so Antigravity picked its own default. Type /model to change it.\r\n",
  );
});
