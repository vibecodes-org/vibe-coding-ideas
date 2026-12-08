# Card 1133 notes: Codex and Antigravity steps record no usage

## Root cause (confirmed in code and data)
- `claim_next_step` returned `usage_command` only for Claude (`workflows.ts`, was `claimingAgent === "claude" ? usageCommandFields(...) : {}`). The Codex and Antigravity hand-off text never mentioned usage either (`claim-instruction.ts`).
- So `complete_step` / `fail_step` arrived with no `usage`, and `recordStepUsage` (`mcp-server/src/lib/step-usage.ts`) logs those as `workflow_step_unmeasured` kind `codex` / `antigravity`. That is designed behaviour ("this tool can't report usage"), written before anyone had checked that the tools keep usable counts. They do.
- Same cause, same fix: both agents (Codex and Antigravity) and both outcomes (complete and fail).

## What was verified on this machine (not just taken from the research)
- Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-*-<thread id>.jsonl`. `event_msg` `token_count` lines carry a running `total_token_usage` (input includes cached; output includes reasoning); `turn_context` names the model. Children and the approval reviewer are separate rollouts whose first line has `parent_thread_id`. The reviewer's rollout copies the parent's text (so it holds the claim marker): it must be excluded when finding the parent's own file. Codex's sandbox grants root read, so the files can be read from inside a session.
- Antigravity: `PLANNER_RESPONSE` lines in `brain/<conversation>/.system_generated/logs/transcript_full.jsonl` with `model`, `input_tokens`, `cache_read_tokens`, `output_tokens`. Summing a real conversation by hand matched the command exactly (585310 / 13575948 / 94989).
- Codex child run through the command: input 338437 - cached 308352 = 30085, matched the file's own last total.
- NOT verified: the Antigravity sandbox rule (parent cannot read a child's folder). Taken from the research card comment; the design handles both outcomes.

## What was built
- `src/lib/step-cost/usage-command-other-tools.ts`: `codexUsageCommand`, `antigravityUsageCommand` (POSIX sh + awk, read-only, same output line as Claude's, `output_estimated:false`).
- Claims for both tools now carry `usage_command` (`usageFieldsForClaim` in `step-usage-delivery.ts`); hand-off text tells the orchestrator to run it before completing.
- `mergeUsageLines` in `step-usage.ts`: several usage lines (Antigravity orchestrator + subagent) are added per model, NO_TRANSCRIPT lines ignored when one line is real.
- Admin "unmeasured" labels no longer say the tool "doesn't report its cost"; guide page and rules doc updated.

## Decisions
- Usage stays OPTIONAL for Codex and Antigravity (no refusal). A refusal could trap a session whose sandbox cannot read its own records; a skipped one is still recorded as unmeasured (with the new wording).
- Long command only (no saved script / short form): nothing for the Mac helper to ship, no helper release needed.
- Children counted whole from the claim on; a resumed-for-rework child keeps its earlier rounds in its file, so Codex children subtract totals from before the claim (done), Antigravity children count whole (a rework resume over-counts: noted).
- Antigravity child unreadable from the parent: command prints `NO_TRANSCRIPT <id>`, the subagent runs it itself and both lines are passed. Parent-only share is still recorded if the subagent never reports.

## For Nick (decisions / not done)
1. Prices: no Codex (`gpt-*`) or Gemini (`gemini-*`) model is in `pricing.ts`, so tokens are stored but money shows as unpriced. I did not invent prices; supply the rates (or say subscription-only means they stay unpriced).
2. Antigravity subagents rely on the subagent running the command itself when its folder is out of the parent's reach. If that proves flaky in live use, the proper fix is the Mac bridge reading all folders (bigger, touches the bridge/hook code that card 1138 is also changing). Not built.
3. Concurrent steps in one Codex/Antigravity orchestrator are counted in full (Claude's command splits shared calls). Small, since the orchestrator's own calls are few.
4. Codex approval-reviewer threads are not counted.

## Overlaps
- `mcp-server/src/tools/workflows.ts`: one line in the claim response and one import (not the step-finishing code of #1135). `claim-instruction.ts` item 5 text for both tools (near #1131's persona wording in `agent-tool-access.ts`, different file). No bridge/hook files touched (#1138).

## Live proof still owed
Run one real Codex step and one real Antigravity step after release and check the card shows usage.

## Rework after code review (Antigravity subagent counted ~1 call)
- Bug: the command took ANY record holding the marker as the orchestrator's and counted only after it. A subagent that runs the command itself has the orchestrator's request (with the command text and marker) in its own record, so counting began after all the real work.
- Fix: a record is the orchestrator's only when the marker is on a line that also holds `claim_token` (the claim result), the rule Claude's command already uses. Any other record is counted from its first line, up to the model call whose tool call holds the marker (the marker is looked for only inside tool_calls, so a call that merely quotes it is not the stop). The stop now applies to the command-running session's own file, orchestrator or subagent.
- Chose this over an explicit SELF form: it needs no change to hand-off text or what the orchestrator tells subagents, so a subagent that forgets a flag cannot silently under-count.
- Codex checked: a rollout whose first line names a parent_thread_id is never taken as the orchestrator's, and child records are only read by id from the claim time on, so a child quoting the marker is safe. Added a test for it (passed before and after).
- Test that failed then passed: "run by the subagent itself: its record holds the orchestrator's request with the command ..." (calls 1 before; 4, helper output 910 after). The old marker-free subagent test is kept, renamed.
- #581 (Codex keep-going) was still open at the time: no merge done; when it lands, merge master, keep both wordings of Codex hand-off item 5 and regenerate the instruction-text fingerprints.

## Merge of master after #581 landed
- Codex hand-off item 5 now carries both: wait for the child inside the same turn (wait_agent), run the usage command (swap AGENT_ID for the child's thread id) before complete_step, then complete; item 6 (approval check, then claim_next_step) kept as is from #581.
- Instruction-text fingerprints regenerated: the two Codex hashes changed (both cards changed that text), the Antigravity hashes are as before the merge.

## Rework round 3 (the command's own text matched its own rule)
- Bug: the Antigravity claim check looked for the literal word `claim_token` on the marker line. The command's own text contains that word twice, so the orchestrator's request to a subagent (which carries the whole command) and the subagent's own run call both looked like the orchestrator's claim; the subagent's earlier work was dropped (reviewer got calls 1, expected 4). The previous test used a shortened stand-in for the command, so it never saw this.
- Fix: a claim is a line with the marker and a real-shaped token, `ct_` plus exactly 48 hex digits (awk loop on RLENGTH == 51, as Claude's `ctok()`; `grep -E 'ct_[0-9a-f]{48}([^0-9a-f]|$)'` in the pre-check). Neither pattern can match its own text.
- Same kind of problem, other places: (1) Antigravity stop rule: the orchestrator's `invoke_subagent` call quotes the command inside tool_calls, so the stop fired at the hand-off; it now needs a `run_command` tool call (tool names seen in real Antigravity transcripts). (2) Codex stop rule: a `spawn_agent` function_call (namespace `collaboration`, seen in real rollouts) quotes the command, so counting stopped at the hand-off; collaboration-namespace calls are no longer the stop. Known limit: a spawn made from inside an `exec` script still looks like a run.
- Codex "child quotes the command": checked, safe (a child has parent_thread_id, so it is never the main file); its fixtures now hold the verbatim command too.
- Tests now put codexUsageCommand(MARK) / antigravityUsageCommand(MARK) verbatim in every request, claim and run fixture, claims carry a ct_+48-hex token, and the orchestrator fixtures include a spawn / invoke_subagent call quoting the command. On the previous code 3 tests fail (Codex totals, Antigravity totals, subagent-run: calls 1); with the fix all 11 pass.
- Command text changed, but the instruction-text fingerprints cover the agent hand-off text, not this command, so none needed regenerating.
