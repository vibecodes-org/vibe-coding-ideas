# ec2bde45: Phase B of the agent-voice retirement (remove `set_agent_identity`, drop `mcp_agent_sessions`)

Working notes. Planner step written 4 Dec 2026; the "Implement, deploy and check" step reads this and keeps it current.

## Where things are
- Branch: `notes/ec2bde45-phase-b-plan` (off `origin/master` at 15dbbca8). The builder carries on on this branch and opens ONE PR to `master`.
- Design: `docs/agent-voice-comments-design.html` §4.1 (sweep table), §4.3 (release order: Phase B code, then "Migration 2" = the drop).
- Card #772 (workflows E2E for the bot badge on a voiced step comment) is still in Backlog, no workflow.
- The full plan with health checks and rollback is the Plan step's saved output on the card; this file holds the decisions and the file list.

## Live evidence checked (read-only, production, 4 Dec 2026 ~21:30 UTC)
- `mcp_agent_sessions`: 0 rows. No function body, view, trigger, realtime publication or foreign key from another table depends on it (checked `pg_proc.prosrc`, `pg_depend`/`pg_rewrite`, `pg_trigger`, `pg_publication_tables`, `pg_constraint.confrelid`). Own objects: PK, FKs to `users` and `bot_profiles`, index `idx_mcp_agent_sessions_updated_at`, RLS policy "Users manage own agent sessions". Owner `postgres`.
- Cron job `cleanup-mcp-agent-sessions` (jobid 3, owner `postgres`, weekly Sunday 04:00) is active and has run 8 times in 60 days, all succeeded. It MUST be unscheduled in the same migration, or it fails every Sunday once the table is gone.
- `mcp_tool_log` (kept 30 days, oldest row 4 Nov): 22,110 calls, all `remote`; 0 calls to `set_agent_identity`; 0 `stdio` calls.
- Voiced comments work: last 30 days, 891 step comments and 223 card comments posted under agent accounts (6 distinct agents on steps); latest a few minutes before the check. Since 9 Aug: 2,563 agent-voiced step comments from 15 agents.
- No stored agent prompt, agent skill or workflow template mentions `set_agent_identity` (0 rows each).
- Production migrations: latest recorded is `00216_compass_prompt_drop_owner_name` (applied 4 Dec), whose file is on branch `fix/compass-prompt-owner-name`, not yet on master. So this card's migration is `00217_drop_mcp_agent_sessions` (re-check the next free number across branches and production before creating it).
- In the code on master, nothing in production reads or writes `mcp_agent_sessions`: `resolveActiveBotId` (the only reader) is called only from its own test; the Phase A stub never touches the database. So the table drop is safe even against the code that is live today, and a code rollback after the drop is safe too.

## Decisions (pending Nick's approval of the plan)
1. Gate: Phase A is verified in production (evidence above). Proceed.
2. Card #772 does NOT block this. It tests how agent comments look on screen; Phase B does not touch that screen or the data behind it, and 891 agent comments in the last 30 days show it working. Keep #772 as its own card.
3. One PR with code + migration file. Apply the migration by hand (Supabase MCP `apply_migration`, name = file stem) after the production deploy is READY and 30 minutes of normal MCP traffic have passed. No `.held` entry: a hold would need a second PR (a second paid build) just to remove the line, and nothing live reads the table.
4. Remove the now-useless `onIdentityChange` parameter from `registerTools` (it only existed for the tool being deleted). `attachmentContextProvider` moves from 4th to 3rd position; callers updated.
5. Keep `McpContext.sessionId`: it still feeds `mcp_tool_log.session_id`. Only its comment changes.
6. Keep `VIBECODES_BOT_ID` (stdio static identity) and the bot guard in `approve_step`, per the design.
7. README's "38 tools" (stale for months) becomes 90 in the same PR (recommended; Nick can say no).
8. Q1 (agent voice on plain, workflow-less cards): no new card. Nothing in live data shows a problem, and stored data cannot tell an agent-typed comment from a human-typed one on a plain card.

## Ruled out
- Holding the migration in `.held` across two PRs (extra build, no safety gain; see 3).
- `DROP TABLE ... CASCADE`: nothing depends on the table; a plain DROP fails loudly if that ever changes.
- Editing `.claude/settings.local.json` (its allow-list still names the tool). It is Nick's permission settings; a stale allow entry is harmless.
- Rewriting old migrations (00074, 00115-00120, 00146) or `docs/agent-voice-comments-design.html`: history, left as is.
- Rewording "Phase B" comments in the terminal E2EE code: a different project's Phase B.
- Updating `docs/release-process.md` / `.held` comment examples that mention `00176_drop_mcp_agent_sessions`: illustrative only.
- Fixing the old tool counts in `docs/vibecodes-overview.md`, `docs/remote-mcp-test-plan.md`, old test plans: historical documents, not shown in the app.

## File list for the builder
Delete:
- `mcp-server/src/bot-identity.ts`
- `mcp-server/src/tools/bots.test.ts` (whole file tests the stub)

Edit:
- `mcp-server/src/register-tools.ts`: remove the `set_agent_identity` registration, the `setBotIdentity`/`setBotIdentitySchema` imports, the `onIdentityChange` parameter; fix `getRegisteredToolNames` call.
- `mcp-server/src/tools/bots.ts`: delete `setBotIdentitySchema` and `setBotIdentity` (+ its doc comment).
- `mcp-server/src/index.ts`: drop the `() => {}` argument and its comment.
- `src/app/api/mcp/[[...transport]]/route.ts`: same.
- `mcp-server/src/context.ts`: `sessionId` comment now says it is the per-connection id written to `mcp_tool_log.session_id`.
- `mcp-server/src/instrument.ts` (~line 43): reword the `extractAgentId` comment without the tool name.
- `mcp-server/src/tools/workflows.ts` (~line 2934): reword the approve_step guard comment without the tool name.
- `mcp-server/src/tools/discussions.ts` (~line 137): `agent_id` description loses "the replacement for the retired set_agent_identity mention-reply flow (...)".
- `src/components/board/kanban-board.tsx` (~line 523): drop "AND on set_agent_identity mid-step (which doesn't change counts)".
- `mcp-server/src/bot-identity.test.ts`: delete the `resolveActiveBotId` block and import; `git mv` to `mcp-server/src/bot-context.test.ts` (the rest tests owner-vs-agent context, still valid).
- `mcp-server/src/register-tools.test.ts`: remove from the expected-names list; flip to `not.toContain("set_agent_identity")`; delete the two stub tests; the "no description mentions it" test drops its own-tool exclusion.
- `mcp-server/src/instrument.test.ts` (~line 194): use `get_agent_prompt` with `{ agent_id: "bot-7" }` instead.
- `src/app/api/mcp/two-eras.test.ts`: 91 -> 90 (better: `MCP_TOOL_COUNT`); new AC-9 tests on both eras (see plan).
- `src/lib/site-facts.ts`: `MCP_TOOL_COUNT = 90`.
- `src/app/guide/mcp-integration/page.tsx`: remove the row; "Agents & Identity" `toolCount={15}` -> 14.
- `src/app/guide/ai-agent-teams/page.tsx` (~line 526): remove the table row.
- `src/types/database.ts`: remove the `mcp_agent_sessions` block. `src/types/index.ts`: remove `McpAgentSession`.
- `.claude/rules/database.md` line 21 and `.claude/rules/workflows-mcp.md` line 45: say the tool and table are gone.
- `README.md` lines 17 and 42: 38 -> 90 (decision 7).

Add:
- `supabase/migrations/00218_drop_mcp_agent_sessions.sql` (number re-checked):
  ```sql
  -- Phase B of the agent-voice retirement (card ec2bde45): set_agent_identity is
  -- gone and nothing reads or writes mcp_agent_sessions. Drop its weekly cleanup
  -- job (00117) first, or the job fails every Sunday once the table is gone.
  -- SEQUENCING: apply only after the Phase B code deploy is live.
  SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'cleanup-mcp-agent-sessions';
  DROP TABLE IF EXISTS public.mcp_agent_sessions;
  ```

## Progress
- 4 Dec: plan written, awaiting Nick's approval.
- 4 Dec: plan approved by Nick (all 5 recommendations). Release coordination: Nick batches merges, so the builder opens the PR but does NOT merge and does NOT drop the table until told the deploy is in.
- 4 Dec (builder): code, tests, guide, types, rules, README done on branch `ec2bde45-phase-b` (rebased on master 15dbbca8).
  - Migration number is **00218**, not 00217: production already has 00216 (unmerged branch); card #712 takes 00217. Re-check production's applied list again before applying.
  - `supabase/migrations/.held` had no entries at 4 Dec.
  - Decision: `instrument.test.ts` keeps testing the "bot_id arg" fallback, now on `get_agent_prompt` with `{ bot_id }` (plan said `{ agent_id }`, but another test already covers agent_id; this one is the bot_id fallback).
  - Decision: tool-count test in `register-tools.test.ts` set to 90 literally; `two-eras.test.ts` uses `MCP_TOOL_COUNT`.
  - Local evidence: full unit suite 378 files / 6276 tests pass; typecheck clean; lint 0 errors; stdio smoke: 90 tools, no set_agent_identity, call returns `Tool set_agent_identity not found` (-32602).
- Still to do after Nick merges: confirm deploy READY, 30 min watch, rolled-back proof in production, apply 00218, health checks, close the auto-created migration issue/card.
