# Card 1174 working notes: AI Team page spins 15+ seconds

Status: built, tests passing, PR open (see PR).

## Reproduction (proved live on production by the lead session, 21 Dec 2026)
1. Open any board, then the AI Team tab.
2. The browser sends ~17-19 Next.js server-action POSTs to the board URL. Next runs a client's server actions strictly one at a time, ~0.5s each, so ~12s in total.
3. `getRoleCoverage` (the Workflow Roles match) joins the back of that queue. `AgentsTab` kept the whole page on one spinner until it returned, so the agent cards (fast direct database reads) waited too. If any earlier call stalls, the cards never show.

## Root cause
- `src/components/board/agents-tab.tsx`, `fetchData` effect: `setLoading(false)` ran only after `await getRoleCoverage(...)`. A throw from the Promise.all of reads also left `loading` true forever.
- `src/hooks/use-viewer-*.ts`, `use-platform-*.ts`: each hook had its own module-level `fetchOnce()` calling its own server action, so one board open queued ~14 separate actions.

## Decisions
1. Cards first: `loading` clears as soon as the stats reads finish. New `coverageLoading` state shows a small "Finding matches..." line (same Loader2 pattern as "Updating matches...") inside a Workflow Roles box, shown only when some agent has a role. Reads wrapped in try/catch: toast.error and clear loading on failure.
2. One call: new `getViewerTerminalSettings()` (`src/actions/viewer-terminal-settings.ts`) does one sign-in check, one `users` read for the 8 viewer columns, and the platform default reads in parallel (reusing the existing `getPlatform*` helpers). Each field is `{ok:true,value}|{ok:false}` so one failed read only affects its own hook. Client side, `src/lib/viewer-terminal-settings-client.ts` `readSharedSetting(key)` shares one in-flight promise and REJECTS on failure, so every hook's existing `.catch` fallback is unchanged. Hook public API and the `set...Cache` functions are untouched.
   - Folded in (15 values): viewer tier map (flat and agent-aware), model, effort, auto-compact, auto-accept, remote-control, agent; platform model defaults (flat and agent-aware), terminal model, effort, auto-compact (Claude, Codex), Codex model.
3. Existing hook tests mocked the individual actions; they now mock the shared action (same assertions).

## Left alone (not safe to fold in or not read lookups)
- `migrateLaunchPathPin` (use-launch-path-pin-migration): a write.
- `getTerminalAgentToastSeen` / `markTerminalAgentToastSeen` / `updateTerminalAgent`: click-time, not on load.
- Team chat, terminal and notification calls from the board: different areas, not per-viewer settings. Still in the queue; if the board is still slow, look at those next.
- `getPlatform*ForAdmin` and settings screens: unchanged.

## Tests
- Failed before, pass after: `agents-tab.test.tsx` "shows the cards and stats while role coverage is still pending..." and "stops the spinner and shows an error when a stats read throws" (both failed on the old file).
- New: `src/hooks/viewer-terminal-settings-shared.test.ts` (one call shared by 11 hooks; whole-fetch failure gives each hook its fallback; one failed setting falls back alone), `src/actions/viewer-terminal-settings.test.ts`.

## Stage 2 (combine the rest of the board's load-time reads)

### Reproduction
Live check (unauthenticated-neutral, new tab, plain board load): 8 server-action POSTs, strictly one after another, ~0.6s each, finishing ~6.1s after navigation. Role coverage joins the back of this queue. A unit test counts calls instead (below).

### Root cause
Same as stage 1: Next runs a client's server actions one at a time. After stage 1 the board still fired these separately on load: `getTeamChatSummary`, `listMyChatSessions`, `getMyChatAppGuess` (team-chat-provider mount effects), `getUserRecentBoards` (board-switcher), and the one viewer-settings call. See "Every load-time call, identified" below for the full list.

### Decisions
1. New read-only action `getBoardLoadReads(ideaId)` (`src/actions/board-load-reads.ts`) just calls those five existing actions in parallel, each settled alone as `{ok,value}|{ok:false}`. No auth change: every inner action keeps its own sign-in check and reads only what the viewer can already read.
2. Client `src/lib/board-load-reads-client.ts`: one shared promise per board id; the board id is read from the URL path (`/ideas/<id>/board`) because the viewer-settings hooks have no board id. Off a board page, nothing changes (each caller keeps its own call).
3. One-shot slices (chat summary, sessions, app guess, recent boards) answer only the FIRST lookup; later refreshes (heartbeat, 60s timer, picker opening) still call the server directly, so values stay fresh. The viewer settings are cached as in stage 1.
4. A failed slice rejects, so each caller's existing catch/fallback applies. Board switcher also falls back to a direct call if its slice failed.
5. Left alone: `touchTeamChat` (write), launch-path pin migration (write), Telegram lines (only when the chat panel opens), `listRecordedProjectPaths` and other click-time calls, `pingAppVersion` (focus-triggered), role coverage itself.

### Tests
- Failed before, pass after: `team-chat-provider-board-load.test.tsx` "makes no server call of its own for the summary, sessions or app guess" (failed on the old provider).
- New: `src/lib/board-load-reads-client.test.ts` (one call serves every slice, one-shot behaviour, failure handling, viewer settings ride along).
- Live before/after numbers to be re-measured after deploy.

### Every load-time call, identified (live, by Next-Action id, mapped from the production chunks)
Method: wrapped `fetch` to log the `next-action` header ids, loaded the board in a same-origin frame (patched before hydration) and separately fired focus/visibility events in the top window, then matched each id to its function in the production JS chunks.
- Plain board load, exactly 5 calls, all now folded into the one call: `getUserRecentBoards`, `getViewerTerminalSettings`, `getTeamChatSummary`, `listMyChatSessions`, `getMyChatAppGuess`.
- The earlier live count of 8 included 3 more calls that fire when the tab gets focus or becomes visible, which a freshly opened tab does at once: `pingAppVersion`, `touchTeamChat`, and a second `getTeamChatSummary` (the chat's here-now beat).
- Why those 3 stay separate:
  - `touchTeamChat` is a write (saves "here now" and the read time).
  - `pingAppVersion` is a deliberate no-op probe: it exists to see whether this tab can still reach the server's actions at all, so it must be its own plain call.
  - The beat's `getTeamChatSummary` is a repeat of the read already made at mount (for a chat that is closed) and runs right before the `touchTeamChat` write in the same step; folding it would mean changing the heartbeat's write logic, which this stage does not touch.
- Role coverage is requested only when the AI Team tab opens, after the load calls above have drained, so it now queues behind at most those 3 focus-triggered calls.

## Stage 2 rework (code review send-back)

### Blocker: a failed part of the combined call was never "used up"
`readBoardLoad` threw for a `{ok:false}` part without marking it, and the cached bundle stayed, so every later read of that part rejected from the cache for the rest of the visit (chat summary heartbeat stuck on "Could not check who is here"; viewer settings never retried).
Decision: a failed part counts as handed out. First read rejects (caller's existing fallback runs once); later reads resolve `undefined` so the caller asks the server directly. Applied to every key, not just the two named. `viewer-terminal-settings-client` `loadAll` now does `readBoardLoad(...).then(v => v ?? getViewerTerminalSettings())`.
Other consumers checked: team-chat-provider (`takeFirstLoad` callers all use `?? direct call`; sessions and app guess return `{ok:false}` inside an ok part so never hit this) and board-switcher (already catches and calls directly). No other users of `readBoardLoad`.
Tests (failed before, pass after): board-load-reads-client "treats a failed slice as used..." and "viewer settings after a failed part ... first lookup falls back, a later one calls the plain settings action".

### Extra change (approved by Nick): drop the repeat summary read on tab focus
The heartbeat, when the chat is closed, read the chat summary again right after load because the tab-focus beat fires at once on a fresh tab. Decision: the closed-chat beat skips its summary read when one was asked for in the last 15s (`SUMMARY_FRESH_MS`, tracked in `summaryAskedAtRef`, reset to 0 on failure so the next beat retries). Not removed outright: the 60s timer, live-message events, closing the panel and reconnects still refresh it, so presence and the unread count stay current; only the immediate duplicate is gone. `touchTeamChat` and `pingAppVersion` untouched. The open-chat path is untouched.
Existing test "the here-now beat refreshes the unread number while the chat is closed" assumed an instant repeat after mount; it now simulates the tab returning 20s later.
Tests (failed before, pass after): team-chat-provider-board-load "does not read the summary a second time when the tab becomes visible right after load"; plus "still refreshes the summary on a beat once the last read is old".
