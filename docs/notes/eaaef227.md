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
