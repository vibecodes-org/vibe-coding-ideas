# Terminal — bridge ↔ relay ↔ browser (slices 1–2)

- **Slice 1** — the byte round-trip through a local relay.
- **Slice 2** — **auth + ownership**: the VibeCodes app mints short-lived,
  owner-bound session tokens; the relay verifies them and refuses any leg that
  isn't the owning user. The in-app panel is still a later slice.

```
 sentinel / claude --[node-pty PTY]--> BRIDGE --ws--> RELAY (CF DO) --ws--> BROWSER leg
                                       (local Node)   (opaque forward)       (xterm.js)
```

- **`bridge/`** — Node process: runs a command in a `node-pty` PTY and pipes it
  opaquely over an outbound WebSocket to the relay. Forwards PTY output → ws
  (binary), ws → PTY stdin (binary), and resize control frames (text/JSON) →
  `pty.resize`. On macOS it `chmod +x`'s node-pty's `spawn-helper` first.
- **`relay/`** — Cloudflare Worker + Durable Object (one DO per `session`). Pairs
  one `bridge` leg with one `browser` leg and forwards bytes verbatim, never
  parsing stream content (metadata only). Enforces single-attach.
- **`test/`** — automated round-trip proof, a plain-ws stand-in relay, a manual
  xterm.js page, and unit tests.

## Prerequisites

```bash
cd terminal/bridge && npm install   # node-pty + ws
cd terminal/relay  && npm install   # wrangler (Cloudflare local dev)
cd terminal/test   && npm install   # ws
```

### Session token secret (slice 2)

Both the app and the relay sign/verify with one shared secret,
`TERMINAL_SESSION_SECRET` (HMAC-SHA256). It NEVER lives in code.

- **App:** set `TERMINAL_SESSION_SECRET` in `.env.local` (see `.env.example`).
- **Relay (local):** put it in `terminal/relay/.dev.vars` (gitignored), which
  `wrangler dev` loads automatically:
  ```
  TERMINAL_SESSION_SECRET=<same-value-as-the-app>
  ```
- **Relay (prod):** `wrangler secret put TERMINAL_SESSION_SECRET`.

## Auth model (slice 2)

The app endpoint `POST /api/terminal/session` (authenticated VibeCodes user) mints
**two** short-lived (~5 min) tokens for one session id — one per leg — via the
shared module `terminal/shared/session-token.mjs`:

```
token = base64url(JSON{sub,sid,idea,role,iat,exp}) . base64url(HMAC-SHA256(payload, secret))
```

Both legs carry the same `sub` (Supabase user id) and `sid`. Each leg passes its
token to the relay as the **`token` query param**
(`/?session=<sid>&role=<bridge|browser>&token=<jwt>`). The relay (same shared
`authorizeAttach`) verifies signature + expiry + that `sid`/`role` match, then
**owner-binds** the session to `sub`: the bridge and browser legs must share the
same `sub`, or the second leg is closed. Close codes: `4005` owner-mismatch,
`4006` invalid/tampered/expired token (in addition to slice-1 `4001`/`4002`
single-attach).

## Run the automated proof (no Cloudflare needed)

Uses the Node stand-in relay, which shares the exact pairing/single-attach logic
with the real Durable Object. Fully hermetic, hard timeouts, exits non-zero on
failure.

```bash
cd terminal/test && npm test          # roundtrip.test.mjs
```

Unit tests for the pure bits:

```bash
cd terminal/relay  && npm test        # pairing / single-attach state machine
cd terminal/bridge && npm test        # framing (control vs data, resize)
```

## Verify against the REAL Cloudflare DO (`wrangler dev`, offline)

Terminal 1 — start the relay (local workerd, no Cloudflare account):

```bash
cd terminal/relay && npx wrangler dev          # serves http://127.0.0.1:8787
```

Terminal 2 — run the assertions against it (mints owner-bound tokens with the
SAME secret as the relay's `.dev.vars`):

```bash
cd terminal/test && TERMINAL_SESSION_SECRET=<same-as-.dev.vars> \
  RELAY_URL=ws://127.0.0.1:8787 node verify-against-relay.mjs
```

Proves: (a) PTY output reaches the browser, (b) keystroke round-trip, (c)
single-attach, (d) owner-mismatch rejected (4005), (e) expired token rejected
(4006) — all through the real Durable Object.

Reconnecting over a STUCK old leg (board task b829d62d) — same setup, then:

```bash
cd terminal/test && TERMINAL_SESSION_SECRET=<same-as-.dev.vars> \
  RELAY_URL=ws://127.0.0.1:8787 node verify-stuck-leg-reconnect.mjs
```

Freezes the old legs' network path without closing it (laptop sleep, Wi-Fi
change, a frozen background tab) and reconnects. Typing must get through. The
Node stand-in relay can't show this bug — only the real DO kept routing to a
leg it had already replaced.

## Manual visual check (xterm.js)

With `wrangler dev` running, mint a token pair, start a bridge with the bridge
token, then open the page with the browser token:

```bash
# Terminal 2 — mint owner-bound tokens for session "a3f9" (stands in for the app)
cd terminal/test && TERMINAL_SESSION_SECRET=<same-as-.dev.vars> \
  node mint-token.mjs --session a3f9        # prints bridgeToken + browserToken

# Terminal 2 — bridge running a cheap interactive shell on session "a3f9"
cd terminal/bridge && RELAY_URL=ws://127.0.0.1:8787 SESSION_ID=a3f9 \
  BRIDGE_TOKEN=<bridgeToken> node src/index.js --cmd "bash"

# Terminal 3 — serve the page and open it
cd terminal/test && python3 -m http.server 5500
#   then open http://127.0.0.1:5500/page.html , set session = a3f9 ,
#   paste the browserToken, click Connect
```

> The `page.html` from slice 1 has no token field yet (the real token UI is the
> slice-3 in-app panel). For a quick manual check, append `&token=<browserToken>`
> to the ws URL it builds, or use `verify-against-relay.mjs` which is fully wired.

Type in the page → it reaches the PTY → output streams back. Resize the window →
the PTY resizes.

## End-to-end with REAL `claude` (manual)

The bridge defaults to running `claude`. Point it at a real project and attach
the browser leg:

```bash
cd terminal/relay && npx wrangler dev                                  # terminal 1
# mint a token pair (see above), then:
cd terminal/bridge && RELAY_URL=ws://127.0.0.1:8787 SESSION_ID=a3f9 \
  BRIDGE_TOKEN=<bridgeToken> node src/index.js --cwd ~/path/to/your/project   # terminal 2 (runs `claude`)
# open the page with the browserToken (see note above)                  # terminal 3
```

> Automated tests deliberately use a cheap non-interactive sentinel command, not
> interactive `claude`, so CI never hangs.

## Bridge flags

| flag | env | default | meaning |
|---|---|---|---|
| `--relay <ws-url>` | `RELAY_URL` | `ws://localhost:8787` | relay base URL |
| `--session <id>` | `SESSION_ID` | random | session id to pair on |
| `--token <jwt>` | `BRIDGE_TOKEN` | — | **required** app-minted `bridge`-role token |
| `--cmd <command…>` | `BRIDGE_CMD` | `claude` | command to run in the PTY |
| `--cwd <dir>` | `BRIDGE_CWD` | cwd | PTY working directory |
| — (via `--launch-url`'s `model` param) | `BRIDGE_MODEL` | — | appended as `--model <value>` on a FRESH spawn only (task c4ca2d95); never on `--resume`/`--continue`/`--cmd` — see resume-cmd.js |
| — (via `--launch-url`'s `worktree` param) | `BRIDGE_WORKTREE` | — | when set (`worktree=1` / `BRIDGE_WORKTREE=1`), appends `--worktree <session-id>` on a FRESH spawn only (concurrent-terminal isolation, Claude Code's native worktree flag); never on `--resume`/`--continue`/`--cmd` — see resume-cmd.js. **Gated on the folder being able to host a worktree** (a git repo with ≥1 commit — `--worktree` branches off HEAD): a no-commits repo or a non-repo folder launches in the main folder WITHOUT the flag and writes a one-line plain-English note into the terminal ahead of Claude's output (task 5b8a3865; see worktree-eligibility.js + test/worktree-fallback.test.mjs) |
| — (via `--launch-url`'s `remoteControl` param) | `BRIDGE_REMOTE_CONTROL` | — | when `1`, inserts `--remote-control` immediately after `claude` on fresh, `--resume` and `--continue` spawns; never `--cmd` (task 5c8969cc). Antigravity takes it at the end of its command; Codex joins the Mac's shared server instead (below) |
| `--max-seconds <n>` | `BRIDGE_MAX_SECONDS` | `90000` (25h) | hard self-kill safety cap — 1h above the relay's 24h backstop |
| `--connect-timeout-ms <n>` | — | `30000` | fail if relay never opens |

## Session lifecycle limits (slice 6)

The relay now ends forgotten sessions itself. It uses the **WebSocket Hibernation
API** (so an idle DO is evicted from memory and stops billing duration) plus DO
**alarms** for two caps:

- **idle** — no traffic for `TERMINAL_IDLE_MS` (default 2 h) → both legs close
  `1000` with reason `idle-timeout: …`. This is the mechanism that ends a
  forgotten session — it's the one that slides on activity.
- **max-duration** — total session age ≥ `TERMINAL_MAX_MS` (default 24 h) → both
  legs close `1000` with reason `max-duration: …`. A backstop against a session
  that never goes idle (e.g. runaway output), not a bound on a normal working
  day — it does not slide on activity, unlike the idle cap.

**Long-hold sessions (card f4be2981, helper 0.3.34+).** A bridge that attaches
with `hold=1` keeps its agent alive and reconnects for as long as it runs, so the
relay holds such a session with **no 90 s grace and no idle cap** when a leg or
both legs vanish (the Mac slept, Wi-Fi dropped). Only the 24 h max-duration
backstop, an explicit end, or the bridge reporting its agent exited ends it. Old
bridges send no `hold` and keep the 90 s grace and the idle cap. The helper holds
the macOS prevent-idle-sleep lock while any agent printed something in the last
2 minutes.

Both reasons are classified by the dock (`src/lib/terminal/connection.ts`) into the
calm idle / max-duration copy. Override the caps via env (`[vars]` in
`wrangler.toml`, or `--var KEY:VALUE` for a quick local run). The stand-in relay
enforces the same caps with plain timers, so the lifecycle is testable hermetically:

```bash
cd terminal/test && node --test lifecycle.test.mjs     # idle + max, both legs, code 1000
```

Prove the REAL DO's idle alarm against `wrangler dev` (short idle for speed):

```bash
cd terminal/relay && npx wrangler dev --port 8787 --var TERMINAL_IDLE_MS:3000   # terminal 1
cd terminal/test  && TERMINAL_SESSION_SECRET=<same-as-.dev.vars> \
  RELAY_URL=ws://127.0.0.1:8787 EXPECT_IDLE_MS=3000 node verify-lifecycle.mjs    # terminal 2
```

The DO logs `session ended … why:idle-timeout` and closes both legs. Note: local
`wrangler dev` does NOT forward server-initiated close frames to clients (known
wrangler bug workers-sdk#1812/#10307); production delivers them. Deploy steps:
`relay/DEPLOY.md`.

## Fresh Mac: the bridge resolves the project folder (card 6b2cb8ac)

Before the agent starts, the bridge works out the project folder on the Mac
itself (`bridge/src/folder-resolve.js`, `bridge/src/git-clone.js`):

1. Resume: the conversation's own folder must exist, else the session ends
   with `folder-missing` (no search: the conversation belongs to that folder).
2. The page's `cwd=` hint, then this Mac's saved folders (from the app), each
   only if it is a real directory and, for a repo board, a checkout of that
   repo (matched by a remote in `.git/config`).
3. A search of the usual code folders (`~/projects`, `~/code`, `~/dev`,
   `~/src`, `~/Developer`, `~/repos`, `~/git`, `~/GitHub`, … plus the top of
   home), two levels deep, about 2s. Never Documents/Desktop/Downloads, never
   `.claude/worktrees`, never through a symlink.
4. A clone into `~/projects/<repo>` (`-2`…`-9` if taken), into a temp folder
   then renamed; `GIT_TERMINAL_PROMPT=0`, then `gh`, then SSH, only after an
   access failure. Git missing → `xcode-select --install` and `git-missing`.
5. A repo-less board → `~/projects/<board>` (created, or reused as is).

Never `/`, never home. Progress and failure lines go into the terminal stream.

Bridge ↔ app (bridge-token auth, like `/session/key`):

| route | body | reply |
|---|---|---|
| `POST /api/terminal/session/workspace` | `{sid, token, machineNames}` | `{workspace: {repo, repoFolderName, newFolderName, savedFolders, otherLiveSessionsOnThisMac} \| null}` |
| `POST /api/terminal/session/folder` | `{sid, token, machineNames, path, how}` | `{ok: true}` or 400 `not-a-project-folder` |

`machineNames` = the Mac's fixed name (`scutil --get LocalHostName` + ".local")
first, then `os.hostname()` (`shared/machine-name.mjs`). The folder is saved
under every name. The bridge also sends the browser a TEXT frame
`{"t":"bridge-cwd","cwd":"/abs"}` with the folder it chose.

Ending: a bridge that stops on purpose closes 1000 with a reason token
(`shared/control-frames.mjs` lists them, e.g. `pty-exit`,
`agent-stopped-early:<code>`, `folder-missing`, `clone-no-access`,
`git-missing`). The relay ends the session at once (closed callback
`bridge_ended`), forwards the reason to the browser, and keeps a 10-minute
tombstone (`TERMINAL_TOMBSTONE_MS`) so a late browser attach gets the same
reason. Only an abnormal close (1006, errors) gets a reconnect hold (90s for old bridges, no limit for hold=1 bridges).
An agent that ran and then was killed or quit with an error ends with
`pty-exit:signal-<n>` / `pty-exit:code-<n>` (card 4cd8270f): the bridge writes
one plain line into the terminal, the relay adds `detail` ("signal 9",
"code 1") to the `bridge_ended` callback, and the app saves it in
`terminal_sessions.end_detail`.

Helper control legs are per Mac: the helper connects with `machineLabel`
(fixed name) and `machineAliases`; `/helper/status?machines=` and
`/helper/command {machines}` target one Mac's leg(s).

Tests: `terminal/test/fresh-mac-folder.test.mjs` (real bridge process, temp
HOME, stand-in app), `bridge/src/folder-resolve.test.js`,
`bridge/src/git-clone.test.js`, and the relay's bridge-end / helper-leg tests.

## Copies, Codex Remote Control and the other agents (card 1187)

- **Copies.** A second session in a busy folder gets its own copy for all three
  agents. Claude makes its own (`--worktree`); the bridge makes Codex's and
  Antigravity's. Each has a record in `~/.vibecodes/copies`.
- **Removal** is a separate run, `bridge/src/copy-tidy-run.js`, which the
  helper starts at start-up, after each session ends and every six hours. It
  only touches recorded copies and keeps one on any doubt. A helper run from
  source does not start it unless `VIBECODES_COPY_TIDY=1`.
- **Codex Remote Control** uses one `codex app-server` per Mac, shared by the
  sessions that have it on, each behind its own pass-through
  (`codex-server.js`, `codex-passthrough.js`, `codex-watch.js`). With it off,
  no server is used. Start any hand trial with
  `-c check_for_update_on_startup=false`.
- **Antigravity Remote Control with a starting task.** `agy -i <task>
  --remote-control` drops the task (1.6.7), so the flag is left off and the
  bridge types `/remote-control` once, after the conversation finder has found
  the task's conversation and only into an empty input box
  (`agy-remote-control.js`). The session record says `antigravity remote control
  on`, `... waiting to be typed`, `... left off` or `... left to the person`.
  Reopening and a start with no task still use the flag. A command pasted but
  not recognised counts as unsent text, so nothing else is typed until the box
  is cleared.
- **Options** a program doesn't list in its `--help` are left out, with a line
  in the terminal (`agent-abilities.js`). Auto mode is `--approve-for-me`
  (Codex) or `--mode auto` (Antigravity), on new sessions only.
- **Before testing** `terminal/` from inside a helper session, unset
  `VIBECODES_PACKAGED`.

## Stubbed for later slices

- **Helper code-signing / notarization**, registering the **`vibecodes://`** URL
  scheme with the OS, and the **real signed download** of the bridge helper
  (slice 7) — still to come.
