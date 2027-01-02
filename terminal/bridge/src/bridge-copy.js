// The lines the bridge writes into the terminal while it gets the project
// folder ready on this Mac, and when it can't (card 6b2cb8ac). Strings come
// from the approved mock, docs/terminal-fresh-mac-folder-mock.html (sections 1
// and 3). Pure, so every line is unit-tested without a PTY or relay.
//
// Progress lines carry a teal "VibeCodes" tag (information); failure lines are
// yellow like the bridge's existing notes (agent-copy.js, worktree-eligibility.js).
// Paths are shown with `~` for the home folder. The screens the page shows on
// top (titles, Start again) live in the app: src/lib/terminal/ended-copy.ts.

const TAG = "\x1b[1;36mVibeCodes\x1b[0m";
const YELLOW = "\x1b[33m";
const GREY = "\x1b[90m";
const RESET = "\x1b[0m";
const NL = "\r\n";

/** @type {Record<string, string>} */
const AGENT_NAMES = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };

/** @param {string} agent */
function agentName(agent) {
  return AGENT_NAMES[agent] || "Claude Code";
}

/**
 * `/Users/you/code/x` → `~/code/x` when it's under `home`.
 * @param {string} p @param {string} home
 */
export function displayPath(p, home) {
  if (!home || home === "/") return p;
  // Windows home (`C:\Users\you`): same idea with backslashes, case-insensitive.
  if (/^[A-Za-z]:[\\/]/.test(home) || home.startsWith("\\\\")) {
    const wh = home.replace(/[\\/]+$/, "");
    const lower = p.toLowerCase();
    const lowerHome = wh.toLowerCase();
    if (lower === lowerHome) return "~";
    if (lower.startsWith(`${lowerHome}\\`) || lower.startsWith(`${lowerHome}/`)) return `~${p.slice(wh.length)}`;
    return p;
  }
  const h = home.replace(/\/+$/, "");
  if (p === h) return "~";
  if (p.startsWith(`${h}/`)) return `~${p.slice(h.length)}`;
  return p;
}

/** @param {string} text */
function tagged(text) {
  return `${TAG}  ${local(text)}${NL}`;
}

/**
 * The words for "this computer": every line here was written for a Mac, so on
 * Windows say "this PC" (same sentence, right noun). Mac text is untouched.
 * @param {string} text @param {string} [platform]
 */
export function local(text, platform = process.platform) {
  if (platform !== "win32") return text;
  return text.replace(/\b(this|your|the) Mac('s)?\b/g, (_m, det, poss) => `${det} PC${poss || ""}`);
}

/** @param {string[]} paths @param {string} home */
function listPaths(paths, home) {
  const shown = paths.map((p) => displayPath(p, home));
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/**
 * One progress event (from folder-resolve.js / git-clone.js) as terminal text.
 * `clone-progress` redraws its own line in place (`\r`, no newline);
 * `clone-done` ends that line first.
 * @param {{ kind: string, [k: string]: any }} event
 * @param {{ home: string, agent: string }} ctx
 * @returns {string}
 */
export function progressLine(event, ctx) {
  const starting = `Starting ${agentName(ctx.agent)} there.`;
  switch (event.kind) {
    case "looking":
      return tagged(`Looking for ${event.repoName} on this Mac…`);
    case "found": {
      const others = event.alsoFound ?? [];
      if (others.length === 0) {
        return tagged(`Found it: ${displayPath(event.path, ctx.home)}`) + tagged(starting);
      }
      const otherLine =
        others.length === 1
          ? `(The other one is ${displayPath(others[0], ctx.home)}.)`
          : `(The others are ${listPaths(others, ctx.home)}.)`;
      return (
        tagged(`Found ${others.length + 1} copies. Using the one you used most recently: ${displayPath(event.path, ctx.home)}`) +
        tagged(otherLine) +
        tagged(starting)
      );
    }
    case "clone-start":
      return (
        tagged(
          `It isn't on this Mac yet, so it's being downloaded from GitHub (${event.repo.owner}/${event.repo.name}) into ${displayPath(event.dest, ctx.home)}.`,
        ) + (process.platform === "win32" ? "" : tagged("If your Mac asks to use your GitHub sign-in from the keychain, click Always Allow."))
      );
    case "clone-progress":
      return `\r${TAG}  Downloading… ${event.pct}%`;
    case "clone-done":
      return `${NL}${tagged(`Downloaded. ${starting}`)}`;
    case "created":
      return tagged(`This board has no GitHub project yet, so it gets a new folder: ${displayPath(event.path, ctx.home)}`) + tagged(starting);
    default:
      return "";
  }
}

/** @param {string} text */
function yellow(text) {
  return `${YELLOW}${local(text)}${RESET}${NL}`;
}

/**
 * The line(s) written before the bridge stops because the folder couldn't be
 * got ready. `detail` (GitHub's own last error line) goes only into the
 * terminal stream, never into the close reason.
 * @param {{ reason: string, detail?: string | null }} failure
 * @param {{ home: string, agent: string, folder?: string | null, newFolder?: string | null }} ctx
 * @returns {string[]}
 */
export function failureLines(failure, ctx) {
  const { reason, detail } = failure;
  switch (reason) {
    case "folder-missing":
      return [
        yellow(
          `The project folder ${ctx.folder ? displayPath(ctx.folder, ctx.home) : "for this conversation"} isn't on this Mac, so this conversation can't be reopened here.`,
        ),
      ];
    case "clone-no-access":
    case "clone-failed":
      if (detail && detail !== "stalled") return [yellow(`GitHub said: ${detail}`)];
      return [yellow("The download from GitHub stopped before it finished.")];
    case "git-missing":
      if ((ctx.platform || process.platform) === "win32") {
        return [
          yellow(
            "Git isn't installed yet, so the project can't be downloaded. Install Git for Windows from https://git-scm.com/download/win, then start again.",
          ),
        ];
      }
      return [
        yellow(
          "Git isn't installed yet, so the project can't be downloaded. Your Mac is showing Apple's installer now: click Install (it takes a few minutes), then start again.",
        ),
      ];
    case "folder-unavailable":
      return [yellow(`${ctx.newFolder ? displayPath(ctx.newFolder, ctx.home) : "The project folder"} couldn't be created on this Mac.`)];
    case "folder-lookup-failed":
      return [yellow("The helper on this Mac couldn't reach VibeCodes to look up this project's folder.")];
    case "folder-not-allowed":
      return [yellow("This session won't start in that folder: it isn't a project folder.")];
    default:
      return [yellow("This session couldn't get the project folder ready on this Mac.")];
  }
}

/**
 * The agent quit within seconds of starting, without saying why on screen.
 * @param {string} agent @param {number} exitCode
 */
export function earlyExitLine(agent, exitCode) {
  return yellow(`${agentName(agent)} stopped straight away (exit code ${exitCode}).`);
}

/**
 * Card 4cd8270f: the agent ran for a while, then ended in a way worth saying
 * out loud. Killed by a signal (something outside VibeCodes stopped it) or a
 * non-zero exit code → one plain line; a clean quit (code 0) → null.
 * @param {string} agent @param {{ exitCode?: unknown, signal?: unknown }} exit
 * @returns {string | null}
 */
export function agentEndLine(agent, { exitCode, signal } = {}) {
  if (Number.isInteger(signal) && /** @type {number} */ (signal) > 0) {
    // Only SIGKILL (9) and SIGTERM (15) are a deliberate stop from outside;
    // any other signal (a hang-up, a crash) gets neutral wording.
    if (signal === 9 || signal === 15) {
      return yellow(`${agentName(agent)} was force-stopped by something else on this Mac (signal ${signal}).`);
    }
    return yellow(`${agentName(agent)} stopped suddenly (signal ${signal}).`);
  }
  if (Number.isInteger(exitCode) && exitCode !== 0) {
    return yellow(`${agentName(agent)} stopped with an error (exit code ${exitCode}).`);
  }
  return null;
}

/** @type {Record<string, string>} */
const HOW_WORDS = {
  found: "found an existing copy",
  cloned: "downloaded it",
  created: "created it",
  saved: "this Mac's saved folder",
};

/**
 * Prepended to the launch prompt (locally, never in the launch link) when the
 * bridge chose a folder other than the one the page suggested, so the agent
 * doesn't follow the prompt's own "cd into your clone / git clone" step.
 * @param {{ path: string, how: string }} folder
 */
export function promptFolderNote({ path, how }) {
  return local(
    `VibeCodes note: you are already in this board's project folder on this Mac: ${path} (${HOW_WORDS[how] || HOW_WORDS.saved}). ` +
      "Work here. Ignore any other folder or clone instruction below, and don't cd elsewhere.",
  );
}

/**
 * Written into the terminal when a resume asked for a conversation that isn't
 * stored on this Mac and a fresh session starts instead (never silent).
 * @param {string} agent
 */
export function freshInsteadOfResumeLine(agent) {
  return tagged(
    `Couldn't find your earlier conversation on this Mac, so this is a fresh ${agentName(agent)} session.`
  );
}

// Card 1187: a session's own copy of the files, and the options Codex and
// Antigravity now have. Strings from docs/codex-antigravity-extras-mock.html,
// section "What the terminal says".

/** @param {string} text */
function grey(text) {
  return `${GREY}${local(text)}${RESET}${NL}`;
}

/** @param {{ id: string, branch: string }} copy */
export function copyMadeLines({ id, branch }) {
  return (
    grey("Another session is working in this project, so this one has its own copy of the files:") +
    grey(`.claude/worktrees/${id}  (branch ${branch})`)
  );
}

/** A tidied copy was set up again for a reopened session. @param {{ lost: boolean }} copy */
export function copyRestoredLine({ lost }) {
  const work = lost ? "Its last saved work couldn't be brought back, so check what's there." : "Its saved work is all here.";
  return grey(`This session's copy of the files had been tidied away, so it has been set up again. ${work} Installed packages may need installing again.`);
}

export function copyGoneLine() {
  return yellow("Note: this session's own copy of the files is gone and couldn't be set up again, so it is running in the project folder.");
}

/** Put ahead of the start prompt (locally) for an agent working in its own copy. */
export function ownCopyNote({ copy, branch, project }) {
  return local(
    `VibeCodes note: another session is working in this project, so you are in your own copy of its files on this Mac: ${copy} (branch ${branch}). ` +
      `Work and commit here. Don't edit the main folder at ${project}, and don't cd elsewhere. Ignore any other folder or clone instruction below.`,
  );
}

/**
 * Codex Remote Control is on. A code is shown only while no phone is linked.
 * @param {{ kind: "linked" | "code" | "no-code" | "unknown", code?: string }} link
 */
export function codexRemoteLine(link) {
  if (link.kind === "code") {
    return grey(`Remote Control is on. To link your phone: open ChatGPT on it, choose Codex, add a computer and enter ${link.code}.`);
  }
  if (link.kind === "no-code") {
    return grey("Remote Control is on, but a code to link your phone couldn't be made. Start another session to try again.");
  }
  return grey("Remote Control is on. To carry on from your phone, open ChatGPT and choose Codex.");
}

/**
 * An option that was asked for and couldn't be given: said, never silent.
 * @param {"auto" | "remote-control" | "model"} option
 * @param {{ agent: string, model?: string, effort?: string | null, resumed?: boolean }} ctx
 *   `resumed`: the model is the one the reopened conversation was using.
 */
export function optionLeftOutLine(option, { agent, model, effort, resumed = false }) {
  const name = agentName(agent);
  if (option === "model" && resumed) {
    return yellow(`Note: couldn't confirm Antigravity still offers ${model}, the model this conversation was using, so it reopened on its own default model. Type /model to pick another.`);
  }
  if (option === "model") {
    const what = effort ? `${model} at ${effort}` : model;
    return yellow(`Note: Antigravity doesn't offer ${what} on this Mac, so it started on its own default model. You can pick another in Settings → Model Tiers.`);
  }
  if (option === "auto") return yellow(`Note: this version of ${name} doesn't have auto mode, so this session started without it. Update ${name} to use it.`);
  if (agent === "codex") {
    return yellow("Note: Codex couldn't turn on Remote Control, so this session started without it. Check that Codex is signed in with your ChatGPT account.");
  }
  return yellow(`Note: this version of ${name} doesn't have Remote Control, so this session started without it. Update ${name} to use it.`);
}

/** A resumed Antigravity conversation with no record of its model. */
export function resumeModelUnknownLine() {
  return yellow("Note: couldn't tell which model this conversation was using, so Antigravity picked its own default. Type /model to change it.");
}

export function codexRemoteStoppedLine() {
  return yellow("Codex's Remote Control stopped, so this session has ended. Resume it to carry on.");
}
