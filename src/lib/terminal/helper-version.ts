// In-app terminal — terminal-helper update nudge (release-gate rework 2a/2b).
//
// The bridge announces its own version at attach (terminal/bridge/src/index.js
// reads it — helper-injected env, falling back to its own package.json — and
// sends it as a `helperVersion` query param on its relay connect URL; the relay
// stores it durably and forwards it to the browser leg as a `bridge-version`
// TEXT control frame — see terminal/relay/src/index.js +
// terminal/shared/control-frames.mjs). This module is the PURE comparison/gating
// policy over whatever version string the dock ends up with, decoupled from the
// wire format so it can be fully unit-tested without a socket.
//
// Gating rule: EVERY currently-installed helper predates this feature and so
// never sends a version at all — a missing version must therefore nudge, not
// silently trust an old install. A malformed (non-semver) string is treated
// the same as missing, for the same reason: never silently trust garbage.

/** The minimum helper version we no longer nudge the user to update away from.
 *  Bump this in lockstep with terminal/helper/package.json's version — see
 *  that file's header comment and docs/release-process.md for the release
 *  checklist. 0.3.0 (card cc74a067) is the first release with the helper
 *  lifecycle rework — quit-when-idle, crash log-and-exit, and the "Keep
 *  helper ready" opt-in. 0.3.2 (card cbe60db5, sign-off change 2) adds the
 *  bridge's machine-identity (hostname) announcement. 0.3.3 (rework 5,
 *  exact-conversation Resume) adds the bridge's own conversation-id minting
 *  (`--session-id`/`--resume`) and its announcement alongside version/host.
 *  0.3.4 (Bug B, Nick's field test 2026-08-15) fixes a promptless/Resume
 *  launch's PTY spawning at a hardcoded 80x24 — it now spawns at the
 *  browser's real panel size, carried on the SAME launch deep link (see
 *  terminal/bridge/src/spawn-dims.js). 0.3.5 (Nick's field report
 *  2026-08-25: fresh sessions started on the machine's default model, not
 *  the configured one) is the first helper that actually ships the bridge's
 *  `--model` (task c4ca2d95) and `--permission-mode` auto-accept (task
 *  d3de150c) support — both landed in terminal/bridge on 22–24 Aug WITHOUT a
 *  helper release, so every 0.3.4 install silently ignored them. Lesson: a
 *  bridge/shared change the app relies on is not shipped until the helper is
 *  rebuilt, released, and this constant is bumped. 0.3.6 (same day):
 *  the auto-accept toggle now launches Claude Code's `auto` permission
 *  mode — what Nick actually asked for on card d3de150c — instead of the
 *  narrower `acceptEdits`; the bridge/shared whitelist accepts both for
 *  deploy skew. 0.3.7 (task e2420590): first helper that ships the
 *  bridge's `--worktree` flag (real, Claude-Code-enforced concurrent-
 *  session isolation) — an older helper silently ignores the new
 *  `worktree` deep-link param, same as every prior unshipped bridge
 *  change, so this bump is what actually nudges users to it. 0.3.8
 *  (task 6d7a50ab): first helper that speaks the PTY end-to-end
 *  encryption protocol — an older helper negotiates plaintext only.
 *  0.3.11 (task 5b8a3865, Nick 2026-09-05): a second session on a board
 *  whose project folder has no commits yet (or isn't a git repo) no longer
 *  dies with "Error creating worktree" — the bridge checks the folder before
 *  appending `--worktree`, falls back to the main folder, and prints a
 *  one-line note into the terminal. 0.3.13 (Codex support, task
 *  bde102c1): the first helper that can launch Codex as well as Claude Code —
 *  the bridge spawns the chosen agent (with a pre-flight install check for
 *  both), and a new `vibecodes://open-terminal` action opens Codex in a real
 *  Terminal.app window, gated on a relay-authenticated token. An older helper
 *  ignores the `agent` param (spawns Claude) and doesn't understand
 *  open-terminal at all, so this bump is what actually gives users the Codex
 *  option. (0.3.12 was an internal build superseded by 0.3.13's launch fixes:
 *  a desktop Codex launch no longer tears down a live in-browser session.)
 *  0.3.13 was ROLLED BACK on 2026-09-07: it broke ALL browser terminal launches
 *  (sessions would not start at all). ROOT CAUSE was a packaging omission, NOT
 *  the code — electron-builder.yml's `files:` list didn't include
 *  `control-url.mjs` (loaded on every control connection) + `open-terminal-gate.mjs`,
 *  so the helper hit a missing-module import → unhandledRejection → the crash
 *  handler's app.exit(1) → the whole helper died and no session could start.
 *  0.3.14 fixes it: electron-builder.yml now globs `*.mjs` (verified both
 *  modules present in the shipped app.asar), and Codex support is otherwise
 *  identical to 0.3.13. Re-bumped to 0.3.14 for Nick's live test.
 *  0.3.15 (7 Sep 2026): FR-4 — a fresh in-browser Codex launch opens on the
 *  Standard-tier Codex model + reasoning effort (`codex -m … -c
 *  model_reasoning_effort=…`). Old helpers degrade gracefully (Codex opens on
 *  its own default), so this stays a soft "update recommended" nudge.
 *  0.3.15 was BROKEN on install (7 Sep 2026): it was built from a fresh git
 *  worktree where `terminal/bridge/node_modules` had never been installed, so
 *  the extraResources copy shipped the bridge WITHOUT `ws` and `node-pty`.
 *  main.js require()s `ws` at startup → "Cannot find module …/bridge/
 *  node_modules/ws" → the helper crashed on every launch and no session could
 *  start. 0.3.16 is the same code rebuilt with the deps present; the helper's
 *  `predist` guard (scripts/check-bridge-deps.mjs) now refuses to build
 *  without them. Hard nudge: every 0.3.15 install is dead.
 *  0.3.17 (task 6366bcb1, 10 Sep 2026) shipped a `merge-worktree` control
 *  command behind an app "Merge into main" button — WITHDRAWN at Nick's
 *  request (he wanted better worktree *instructions*, not a UI merge
 *  mechanism); see the rewritten guidance in
 *  mcp-server/src/tools/project-paths.ts instead. 0.3.17's only helper-side
 *  change was that now-removed dispatch, so the recommended helper stayed
 *  0.3.16.
 *  0.3.18 (task 5511d877, 8 Oct 2026): a fresh in-browser Codex launch
 *  accepts Codex's full effort ladder (minimal/low/medium/high/xhigh, not just
 *  low/medium/high). An older helper drops a level it doesn't recognise and
 *  opens Codex on its own default model — soft nudge. Also ships the removal
 *  of the withdrawn merge-worktree code (#293).
 *  0.3.19 (task 59889027, 10 Oct 2026): a fresh in-browser Claude launch
 *  fetches the board's agents and passes them as `claude --agents`, so each
 *  workflow step's persona runs as a real subagent at its tier's model and
 *  effort. An older helper simply launches without them (steps fall back to
 *  the pasted-persona path) — soft nudge.
 *  0.3.20 (task 5c8969cc, 10 Oct 2026): first helper whose bridge understands
 *  the launch link's `remoteControl=1` and starts Claude Code with
 *  `--remote-control` (straight after `claude`; new and resumed sessions;
 *  never Codex). An older helper ignores it and starts without Remote
 *  Control — soft nudge.
 *  0.3.21 (task e16d69e8, 11 Oct 2026): first helper whose bridge gives a
 *  fresh Codex launch the board's agents too — written as temporary
 *  agent-role files in a private temp folder (removed when the session ends)
 *  and registered with `-c agents.<name>.config_file`. An older helper
 *  launches Codex without them (steps fall back to the pasted-persona path)
 *  — soft nudge.
 *  0.3.22 (task f4bbd75c, 11 Oct 2026): first helper whose bridge hands a
 *  RESUMED session the board's agents too (Claude `--resume`/`--continue`,
 *  Codex `resume <id>`/`resume --last`) — neither CLI keeps them across a
 *  resume, so after any pick-up (chooser Resume, a refresh, wake or
 *  reconnect) every workflow step silently fell back to a general helper.
 *  The resume now waits (≤5s) for the agents before starting the CLI. An
 *  older helper resumes without them — soft nudge.
 *  0.3.23 (task 472d5672, 12 Oct 2026): first helper whose bridge passes an
 *  agent's `disallowedTools` through to Claude Code, so a Read-only agent's
 *  Edit/Write/NotebookEdit tools are really switched off in the browser
 *  terminal. An older helper drops the field: the agent is only told not to
 *  edit files (the "## Tools" note) — soft nudge.
 *  0.3.24 (task 18a37612, 14 Oct 2026): first helper whose bridge starts
 *  Claude Code at the chosen effort (`--effort <level>`) on new and resumed
 *  sessions. An older helper ignores the field and Claude decides — soft
 *  nudge.
 *  0.3.25 (card 6b2cb8ac, 17 Oct 2026): first helper that finds the board's
 *  project folder on the Mac itself before the agent starts (this Mac's saved
 *  folder → an existing checkout → download it → a new folder), reports why
 *  an agent stopped (a clear ended screen instead of 90 seconds of
 *  "reconnecting"), and reports the Mac's fixed name so "Update now" closes
 *  only this Mac's helper. An older helper on a Mac with no folder of its own
 *  still starts in the wrong place — soft nudge.
 *  0.3.26 (card 5e654dd1, 24 Oct 2026): first helper whose bridge starts new
 *  and resumed sessions with the chosen memory limit (Claude
 *  `--autocompact <N>`, Codex `-c model_auto_compact_token_limit=<N>`), read
 *  from the agents answer it already fetches. An older helper ignores the
 *  value and the agent tidies up at its own size — soft nudge.
 *  0.3.27 (card 5e654dd1 stage 2b, 24 Oct 2026): the bridge saves the
 *  step-usage script the agents answer now carries, once, into
 *  `${CLAUDE_CONFIG_DIR:-~/.claude}/vibecodes/`, so a workflow hand-off can
 *  send a short line instead of the whole token-counting command. Made the
 *  minimum when STEP_USAGE_SHORT_COMMAND was switched on, so a Mac on an
 *  older helper is nudged to update (otherwise its step costs are left out:
 *  the short line prints NO_TRANSCRIPT) — soft nudge.
 *  0.3.28 (card 5e654dd1 stage 15, 26 Oct 2026): after the helper saves the
 *  project folder itself it drops the agent's own "record the folder" line from
 *  the start-up message, and a Reconnect/Resume of a session with no recorded
 *  folder finds the conversation in Claude's own transcript store and resumes it
 *  there (a clear "fresh session" line if it isn't on the Mac). An older helper
 *  still works (it keeps the redundant line and, with no folder, ends that
 *  resume with its usual message), so this is a soft nudge: it is the minimum
 *  only because the download link and the "Update now" prompt follow this
 *  constant, and without it nobody is offered the release.
 *  0.3.29 (card 24936814, 10 Nov 2026): the helper keeps the one http hook each
 *  board agent carries (it reports which agent made a board call, so a step
 *  shows whether it ran in its own agent) and drops any other hook. An older
 *  helper drops that hook too, so its review and testing steps show "not
 *  confirmed" and raise an alert: a firm nudge.
 *  0.3.30 (card 9efc01c3, 10 Nov 2026): security fix. The helper only accepts
 *  launch and open-terminal links for the account it belongs to, and another
 *  account's link can no longer change its saved connection. Adds "Sign out
 *  this Mac". An older helper still works, so this is a soft nudge (Nick's
 *  choice, 10 Nov 2026): prompted to update, not forced.
 *  0.3.31 (card 9efc01c3 stage 2, 11 Nov 2026): a link's new connection pass is
 *  saved only after the relay accepts it, so a forged link can't knock the
 *  always-on connection offline; reopened conversations wait for the relay.
 *  Same soft nudge.
 *  0.3.32 (card f2a563ca, 11 Nov 2026): reports main-window model usage, so the
 *  usage report covers whole sessions, not only workflow steps. An older
 *  helper still works but its main-window usage goes unreported. Same soft
 *  nudge.
 *  0.3.33 (cards f0a13bde and 63a60792, 11 Nov 2026): sessions can message
 *  each other, and the in-app setup screen can install and sign in Claude Code
 *  or Codex. An older helper still works; messaging tells the sender the
 *  helper is too old, and setup falls back to copy-the-command. Same soft
 *  nudge.
 *  0.3.36 (card f0a13bde follow-up, 12 Nov 2026): a session's start-up fetches
 *  (its key, the board's agents) retry and say so in the terminal if they
 *  still fail; each incoming session message is noted in the session record.
 *  Same soft nudge.
 *  0.3.37 (card f0a13bde, 12 Nov 2026): Codex sessions can receive session
 *  messages too. An older helper's Codex session answers "can't receive".
 *  Same soft nudge.
 *  0.3.40 (card e6a612b8, 24 Nov 2026): fills in the session proof for the
 *  workflow tools too, so the board shows the next-card bar itself. Same soft
 *  nudge.
 *  0.4.0 (card 51d424f7 release 1b, 24 Nov 2026): the first release with the
 *  Windows installers (x64 and ARM) next to the Mac files, under one version;
 *  the Mac app gets the VibeCodes logo. Nothing changes how an older Mac
 *  helper works: same soft nudge. The download link follows this constant,
 *  so it must only move once all 6 files are on the release
 *  (scripts/check-helper-release.mjs checks that).
 *  0.4.1 (card 9b5336c1, 26 Nov 2026): on Mac and Linux the board agents are
 *  passed to Claude in coded form, so another agent's `pkill -f` can no longer
 *  match words in them and end in-app sessions. An older helper still works but
 *  its sessions stay exposed: a firm nudge.
 *  0.4.2 (card 9b5336c1 stage 2, 27 Nov 2026): the session's messaging note
 *  and hook settings come off the readable launch line, the peer-hook secret
 *  is read from an owner-only file instead of the command line, and Windows
 *  sessions on big boards can start. An older helper still works but stays
 *  exposed to pattern kills and can't start big-board Windows sessions: same
 *  firm nudge.
 *  0.4.3 (card e19e0788, 28 Nov 2026): on Mac and Linux a fresh session's
 *  starting prompt goes to a private file instead of the agent's command line,
 *  and the helper hands the launch link (prompt and session key) to the bridge
 *  privately instead of on its command line. An older helper still works but
 *  its new sessions stay exposed to pattern kills: same firm nudge.
 *  0.4.4 (card e19e0788 stage 2, 28 Nov 2026): the desktop "open in Terminal"
 *  Codex launch also keeps its starting prompt in a private file instead of
 *  on the codex command line. Same firm nudge.
 *  0.4.7 (cards #1107 and #1109, 5 Dec 2026): Antigravity runs its commands in
 *  the project folder, and the helper adds Antigravity's board connector
 *  itself before launch. The site's Antigravity start-up text assumes both.
 *  0.4.8 (card #1114, 6 Dec 2026): Antigravity's private session folder moves
 *  out of the protected .git folder, so it no longer asks "Allow access to
 *  this file?" before reading its start instructions.
 *  0.4.16 (card #1158, 17 Dec 2026): chat messages reach the chosen open
 *  session, and Codex posts in the chat under its own name.
 *  0.4.17 (card #1162, 19 Dec 2026): `vibecodes-msg picture` posts a picture from
 *  an app tab into the team chat without a permission stop, and Codex tabs open
 *  chat pictures without asking.
 *  0.4.19 (card #1194): `vibecodes-msg name` lets a session name its own tab, and
 *  the bridge reminds it of the name as the work changes. An older helper simply
 *  leaves the start time showing.
 *  0.4.20 (card ea6519ad): Codex and Antigravity get their own copy, auto mode,
 *  Remote Control and (Antigravity) a chosen model and workflow tiers, and
 *  copies are cleared once their session ends. An older helper ignores all of
 *  it: see AGENT_EXTRAS_MIN_HELPER_VERSION for what the page says. Published
 *  but never offered.
 *  0.4.21 (card ea6519ad): Antigravity runs the message command outside its
 *  sandbox from the first try, so it names its tab on the first request.
 *  0.4.22 (card #1185): a large tool result (a picture, PDF or long file) no
 *  longer gets a 413 from the bridge's hook listener, which Claude printed in
 *  red. An older helper still works but keeps showing the errors: same soft
 *  nudge.
 *  0.4.23 (card ea6519ad): with Remote Control on, a new Antigravity session
 *  runs its starting task and names its tab on the first request. An older
 *  helper loses that task.
 *  0.4.24 (cards ea6519ad and #1194): a finished Claude session's copy is
 *  cleared, a reopened Antigravity session keeps its model, and a tab opened
 *  from a card keeps the card's title. An older helper does none of these. */
export const MINIMUM_RECOMMENDED_HELPER_VERSION = "0.4.24";

/**
 * The first helper whose bridge can run a setup session (card 63a60792): the
 * maker's own installer or the agent's own sign-in, started by the launch
 * link's `setup` word. An older helper ignores that word, so the app offers it
 * the "install it yourself" screen (with Update now) instead of a one-click
 * button the helper would silently drop. Set to the next helper release after
 * 0.3.32 (cards f2a563ca and f0a13bde ship first); the release that carries
 * this change must have this exact number, or be changed here to match.
 */
export const SETUP_MIN_HELPER_VERSION = "0.3.33";

/**
 * The first helper whose bridge understands the private carry-on request (card
 * 1145: approving a step carries the waiting session on by itself). An older
 * helper would TYPE that request into the terminal, so the page only sends it
 * to this version or newer and otherwise shows today's Carry on bar. The helper
 * release that carries this change must have this exact number.
 */
export const CARRY_ON_MIN_HELPER_VERSION = "0.4.15";

/** True when a connected helper (its reported version) can take a carry-on request. */
export function helperCanCarryOn(raw: string | null | undefined): boolean {
  const have = parseHelperVersion(raw);
  const min = parseHelperVersion(CARRY_ON_MIN_HELPER_VERSION);
  return have !== null && min !== null && compareHelperVersions(have, min) >= 0;
}

/**
 * The first helper that can take a chat message from the team chat and type it into a session
 * (card 1158, stage 2). Only a session that checked in with this version or newer is offered
 * for a hand-over; an older helper would never fetch the message. This is NOT the "latest
 * helper" the download button and update nudge use (MINIMUM_RECOMMENDED_HELPER_VERSION), so
 * merging the website cannot announce a release that does not exist yet. The helper release
 * that carries this change must have this exact number.
 */
export const CHAT_HANDOVER_MIN_HELPER_VERSION = "0.4.16";

/** True when a helper (its reported version) can take a chat hand-over. */
export function helperCanTakeChatHandover(raw: string | null | undefined): boolean {
  const have = parseHelperVersion(raw);
  const min = parseHelperVersion(CHAT_HANDOVER_MIN_HELPER_VERSION);
  return have !== null && min !== null && compareHelperVersions(have, min) >= 0;
}

/**
 * The first helper that gives Codex and Antigravity the extras Claude Code has
 * (card ea6519ad). Below it the page says what was left out. The helper release
 * that carries this change must have this exact number.
 */
export const AGENT_EXTRAS_MIN_HELPER_VERSION = "0.4.20";

export type HelperVersionParts = readonly [number, number, number];

/**
 * Parse a strict `x.y.z` (non-negative integers only) version string. Returns
 * null for anything else — missing, empty, pre-release/build suffixes, extra
 * segments, non-numeric parts, etc. Deliberately strict: the only versions
 * this ever needs to compare are ones WE mint (helper package.json), so a
 * loose semver parser would only invite ambiguity for no benefit.
 */
export function parseHelperVersion(raw: string | null | undefined): HelperVersionParts | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(trimmed);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])] as const;
}

/** Compare two parsed versions: negative if `a` < `b`, 0 if equal, positive if `a` > `b`. */
export function compareHelperVersions(a: HelperVersionParts, b: HelperVersionParts): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/**
 * Should the dock show the non-blocking "update your terminal helper" nudge?
 *
 *   - missing (null/undefined/empty)   -> true  (every pre-2a helper)
 *   - malformed (fails parse)          -> true  (never trust unparseable data)
 *   - older than the minimum           -> true
 *   - equal to the minimum            -> false
 *   - newer than the minimum           -> false
 *
 * A misconfigured `minVersion` (itself unparseable) fails OPEN — never nag the
 * user over our own config mistake.
 */
export function shouldShowHelperUpdateNudge(
  reportedVersion: string | null | undefined,
  minVersion: string = MINIMUM_RECOMMENDED_HELPER_VERSION,
): boolean {
  const min = parseHelperVersion(minVersion);
  if (!min) return false;
  const reported = parseHelperVersion(reportedVersion);
  if (!reported) return true;
  return compareHelperVersions(reported, min) < 0;
}

/**
 * Chooser-specific variant (card cbe60db5, rework 3 — Nick's field test: "I
 * click Open and there's no indication I need to update"). The chooser is now
 * the front door for EVERY entry, including a fresh account that has never
 * connected a helper at all — for that account "no version recorded" just
 * means "no data yet", not "an old helper". That's the opposite assumption
 * from `shouldShowHelperUpdateNudge` above, which is only ever evaluated once
 * a session/helper connection already exists (where a missing version safely
 * implies a pre-2a install and SHOULD nudge). This variant only nudges when a
 * version WAS reported and is provably older than the minimum — missing or
 * malformed data stays silent rather than assuming the worst.
 */
export function shouldShowChooserHelperNudge(
  reportedVersion: string | null | undefined,
  minVersion: string = MINIMUM_RECOMMENDED_HELPER_VERSION,
): boolean {
  const min = parseHelperVersion(minVersion);
  if (!min) return false;
  const reported = parseHelperVersion(reportedVersion);
  if (!reported) return false;
  return compareHelperVersions(reported, min) < 0;
}
