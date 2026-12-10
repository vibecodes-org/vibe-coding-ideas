# ccbc3fb5 — Show the running sessions you can't see: on the limit screen and on each board

- Card: #1142 (task ccbc3fb5-e710-48ae-99f2-1a003a9ccfb6), Feature Development workflow, Plan step 8c4adc50.
- User-facing change: YES
- Mock: docs/terminal-hidden-sessions-mock.html (made-up board and card names; attached to the card).
- Nick's decision (on the card): option 3, both parts. (1) The limit screen lists what it is counting, grouped by board, with Reconnect and End. (2) Each board says what is running out of view and lets you bring it back as a tab, built on the existing "other sessions live here" note (card eaa55290), not a second mechanism.
- Stages: one change (two commits suggested: shared rows + limit screen; then board note).

## Facts checked (10 Dec 2026)
- Master at 47e14684. Live read-only query, 07:31 UTC: 10 active sessions across 3 boards (by id: 62e57071 x5, 93ba2a24 x2, d650f96a x3). No-card sessions have no card title; the agent column is filled; none renamed.
- The server already refuses with a list of the active sessions (`active: [{sid, idea_id, task_title, created_at}]`, src/app/api/terminal/session/route.ts ~340-365). The browser ignores it: the mint failure path in use-terminal-session.ts (~2855-2875) only keeps `refusal: "cap"` and `cap`.
- The limit screen (terminal-session-view.tsx error pane ~1736-1795) shows "You're at your session limit", "You already have N terminals running — end one to start another. End one from My sessions.", an emerald "View my sessions" button and an outline "Try again". Wording by Nick, 1 Sep 2026 (card 695c2c54).
- "Try again" (`beginBrowserLaunch`) re-runs the same launch (same card, agent, resume id), so the server's duplicate-conversation guard (card 0301fe8e) still applies.
- The board note is `otherLiveHere` in terminal-dock.tsx (~921), from `liveSessionsElsewhereOnThisBoard` (src/lib/terminal/chooser-data.ts ~579). It is a plain amber span in two places: folded bar (~3212) and the merged tab row from card 1140 (~3842), which shrinks to icon + number when crowded. It also feeds `sharesFolderWarning`.
- The dock's `registryRows` (list route) already carries board title, card title, agent, machine, folder, name and age for every session, and is refreshed on mount, tab focus, coming online and after each new own session.
- My sessions rows (terminal-my-sessions-panel.tsx): outline sky Reconnect (RefreshCw), outline rose End (Power, no confirm), agent chip, identity line, age, takeover line. Reconnect on another board routes to `/ideas/<id>/board?reconnect=<sid>`; same board calls `performReattach`, which never starts a new session.

## Decisions (recommendations; Nick to confirm at approval)
1. After End on the limit screen, no auto-start: Try again turns primary (emerald) with "There's room now" line. Why: he may want to end two, or reconnect instead; auto-start surprises.
2. "No card" + agent label for unnamed no-card sessions, only in the two new lists (My sessions keeps its "board · sid4" fallback). Why: the new lists are grouped by board already.
3. Rows already open as a tab in this window: "open in this window" in place of Reconnect; End still offered. Why: reconnecting would knock its own tab off.
4. Cross-board button says "Reconnect" (as My sessions), not the chooser's "Open board & reconnect".
5. Board note wording: "N more running here, not in this window"; short "N more here"; compact form unchanged (icon + number, full words on hover). Keep amber and the warning icon (it doubles as the shared-folder warning).
6. End offered in the board note's list too.
7. No "Reconnect all" now: a hidden session may be open in another browser tab and reconnecting takes it from there.

## Ruled out
- Using the 409 `active` list as the data source: it has no board title, agent, name, machine or folder. Use the dock's registry rows; refetch when a tab hits the limit. Fallback: today's "View my sessions" button if the list can't load. No server or database change.
- A second "what's hidden" mechanism: reuse `liveSessionsElsewhereOnThisBoard`.
- Auto-ending anything, or a confirm dialog on End (My sessions has none).
- Grouping My sessions by board: out of scope.

## Where things are
- Shared row: extract from terminal-my-sessions-panel.tsx into a small session-row component reused by My sessions, the limit screen and the board-note popover.
- New pure helper: src/lib/terminal/hidden-sessions.ts (group by board, this board first, open-here flag, label rule) + test.
- Guide page wording: src/app/guide/launching-claude-code/page.tsx (~285-372).
- Changelog entry in src/data/changelog/.
- Tests with old wording: terminal-session-view.test.tsx, terminal-dock.test.tsx, use-terminal-session.test.ts, chooser-data.test.ts.

## Build decisions (10 Dec 2026)
- Nick approved all 7 decisions as recommended.
- Built as one change: shared row (terminal-session-row.tsx), pure helper (hidden-sessions.ts), board note (terminal-hidden-here-note.tsx).
- Deviation: My sessions' own row markup was NOT refactored onto the shared row. Its rows carry the rename field and a different fallback label; touching it risked changing its look. The new row copies its button classes exactly. Worth a later tidy-up.
- Deviation: "room now" uses the client cap number (getTerminalSessionCap), because the tab summary does not carry the refusal's own cap.
- Reconnect from the limit list waits one tick after re-attach and only closes the failed limit tab if the re-attached tab exists and the failed tab has no session of its own.
- The My sessions badge is decremented locally after End (it otherwise only updates when the panel loads).
- 375px not browser-checked: rows use flex-wrap so buttons drop under the name; the list scrolls inside max-h-[min(300px,45vh)].

## Not done / owed
- Mock not checked in a browser in this step (starting a local server was refused); it is static HTML.
- These notes and the mock were written in the planning worktree, not the main checkout: writing to the main checkout was refused by the session's worktree isolation.

## Rework after review (10 Dec 2026)
- Limit-screen Reconnect: `performReattach` now returns true/false; the same-board path closes the failed limit tab only on true (and only if that tab still has no session). The old wait-a-tick-then-read-a-ref guess is gone.
- Folded bar on a phone: the note renders both wordings (`responsive` variant): long text from `sm` up, short "N more here" below it; screen readers keep the long text (hidden at `sm`+ where the long text is visible).
- The note's list now closes itself when the count reaches 0.
- Changelog title reworded.
- Tests added: limit Reconnect (same board, other board, failed re-attach), End from the note's list, short/compact/responsive wording.
- Not checked in a real browser at 375px (needs a signed-in board); the short form is narrower than the old long text, so the bar only gets narrower.
