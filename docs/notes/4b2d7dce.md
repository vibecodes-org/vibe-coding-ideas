# Card 1177: review workflow and agent instructions for the 5.6 models

Full plan, verdicts, quotes and proposed wording: the Plan step's write-up on the card. No instruction text belongs in this file (public repo).

## The rule for this card
Every verdict follows from Anthropic's current official guidance only. Past decisions, our usage figures and opinions are not reasons. Where Anthropic says nothing, say so.

## Decided (Nick has settled all of these; do not reopen)
- Levels: top = Opus medium (stays). Standard = Sonnet medium (was high). Cheap = Haiku medium (was Sonnet low).
- Feature build, infrastructure implementation and Quick Fix stay at the standard level. Bug fixing moves to top, with effort high on the step. Why: an approved plan makes the build a well-scoped task, and Claude Code's `opusplan` setting plans on Opus and builds on Sonnet. Anthropic also says to start with Opus for most coding, so watch how often features are sent back.
- Structure (Nick agreed it): at most one independent check per workflow, only where the work is hard enough. Feature = plan, build, check. Bug Fix = fix, check. Quick Fix = one step. Infrastructure, spikes and Idea Validation = no check. Design Review keeps its visual check as its one check.
- Anthropic does not say "never have both a review and a test step". Merging is our reading of its planner/builder/checker design. Cost: a second chance to catch a mistake is lost.
- The merged check goes to the existing code reviewer agent, extended with app testing and the browser-checking skill. The tester agent stays for the visual check and other boards.
- Release timing: read code, release, same helper tries it live, Nick approves.
- All 17 boards and the master set change in the same round. A board's own additions are kept. 84 of 93 board workflows and 13 of 20 master ones change.
- App changes: claim wording, read-only and waiting notes, 5.6 prices.
- Delete the test workflow and its three agents after one last use.
- The helper-memory setting (laptop and Mac mini) is held: see Build below.
- Remove action counts, reading limits and the escalation route from step wording. Keep the runnable checks, approval gates, review independence and safety rules.
- One home per rule: standing rules in the agent, what to deliver in the step.
- Merge the first two Design Review steps (no approval between them, shared context).

## One release order
1. Save copies outside the repo; protect running cards with a comment.
2. Agents, then levels, then workflows board by board, reading each back.
3. Held during Build (see below): `subagentPromptCacheTtl: "1h"` and the waiting note that depends on it.
4. One PR: claim wording, notes, prices, starter agents, migration `00236` (master set and starter agents), front page, guide, changelog.
5. After the code part of the check: merge, deploy READY, run the migration through its approval gate, then try it live.
6. Delete the test workflow and agents.

Save this card's own Feature workflow during Build. If Code review has already been claimed, its last step and approval would be deleted.

## Exact text
- Public boards, master set and starter agents: files attached to the card.
- Private boards and Nick's own agents: kept off the card, because this board is public. Paths are in the write-up.

## Ruled out
- Pasting Anthropic's sample texts by default: each is conditional on seeing the behaviour, and the Opus 5.6 page says they are for direct API apps, not Claude Code.
- `cacheTtl` in the agent definition: Claude Code reads it only from agent files, not from definitions passed at launch. Use the `subagentPromptCacheTtl` setting instead.
- SQL for board data.
- Setting the helper memory from VibeCodes at launch: works, but needs a Mac app release. Fallback only.
- A new checker agent, and having the read-only checker do the merge itself.

## Where things are
- Claim wording: `mcp-server/src/lib/claim-instruction.ts`. Waiting note: `src/lib/agent-tool-access.ts`. Prices: `src/lib/step-cost/pricing.ts`.
- Agents are shared: an agent edit reaches every board that uses it (up to 17). Level settings are account-wide.
- Saving a template also updates waiting steps on cards already running.
- Running sessions keep the old agent text until a new session or an agent sync.
- No preview site and no local database: previews are off, the local settings point at a deleted database, and no container program is installed on this Mac (checked 22 Dec 2026).

## Cards already running when a template is saved
- Started and finished steps never change. Waiting steps match by title, then role. An unmatched waiting step is deleted unless it has comments or work on it.
- Tested 22 Dec 2026 with the app's own matching code on all 60 running cards. These lose their last waiting step unless it has a comment first: 62e57071 #1138; 93ba2a24 #262, #263, #264, #314, #361; b7b21b93 #171; d650f96a #749, #1060; e5a40b32 #119; f355ece2 #88, #90, #92; 07a0d486 #1 (then skip its two added steps).
- 5064c462 #94 keeps two old steps beside the new ones.
- A dry run compares only with the saved template. To preview a new shape, run `planReshape` from `src/lib/workflow-template-match.ts` locally.
- Not known: whether a run completes itself when its last waiting step is deleted; whether a helper can be continued after a release.

## Master set, front page and guide places
- Templates with four steps today: Feature Development, Web Application Feature, API / Backend Feature, AI / ML Feature, Mobile App Feature, Design System Component, Enemy AI Behaviour, Game Feature / Mechanic. With three: Bug Fix, Game Bug Fix. Seeded by migration `00189`; technical spikes and infrastructure get wording only.
- `src/components/landing/`: aurora-hero, aurora-board, launch-section, team-section, agent-relay, feature-tiles, `aurora.module.css`.
- `src/app/guide/`: workflows, ai-agent-teams. Starter reviewer: `src/lib/platform-agents.ts`.

## Build (22 Dec 2026)

### Changes approved on top of plan version 3
- A Plan step drops the notes file's location only where its agent already has it, and says the repo is public only where it is.
- Where the change is already live at approval, the check's summary opens with "Working as planned?" and the finished work is approved, not a release. Release wording stays only where approval comes first.
- One rule for sending work back. The note for the session running the workflow sits last, under its own heading.

### Decisions made while building
- Helper memory (plan section B) and the new waiting note: held by the main session on measured use and Anthropic's own threshold; Nick is being told. About 1 helper call in 200 followed a pause long enough to matter, against a threshold of about 1 in 20. The waiting note is unchanged.
- Migration `00236` carries only the public master and starter wording. It backs up each starter prompt first, and raises (undoing everything) unless it updates 16 workflows and 4 agents. `docs/stage3-agents.json` stays the source for starter agents.
- A second guide sentence that still described a test step was fixed, though the mock did not show it.
- The tool-access picker's short line is unchanged: it is not in the mock.
- Acceptance check 12 covers the whole claim text, so Claude's remaining capital labels are now ordinary words too, whichever file adds them: `Required model:`, `Model switch:`, `Named helper:`, `Skills:`, `Step wins:`, plus `stop` and `and` in the named-helper paragraph and `Do not` in the no-workflow and suggestion replies. Every rule and value is the same. The first hand-over said all Codex and Antigravity text was identical. That was wrong for read-only agents: see the rework below.
- Card 0ddb40f6's test pins the model clause so that it is not trimmed for length, not for its capitals. Only its label changed; the test still requires the clause and the same length ceiling.
- Capitals left in a Claude claim on purpose: machine values (`AGENT_ID`, `NO_TRANSCRIPT`, `READY`, `EXIT`), file names (`CLAUDE.md`, `AGENTS.md`) and file types (`HTML`, `JSON`). No stored agent, skill or step text matched the old labels.
- Not claim text, so not changed: the replies to `sync_board_agents`, `complete_step` and `get_task`, some error messages and tool parameter descriptions still use capitals. `get_agent_prompt` with no `agent` argument gives Claude's persona, as before.
- The `Step wins` label is part of each Claude agent's persona, so every Claude agent's session tag changes on release. A session already open with old agent copies is told to restart or resume on its next claim of a named agent (or syncs a newer copy). Release when no session is part-way through a card, or expect that prompt.
- The new Sonnet price was checked against Anthropic's pricing page. It lowers past cost figures; two models that had no price now have one.

### Rework after the check (22 Dec 2026)
- The reworded read-only note was one constant for all three tools. Plan section C item 2 says Claude only. Codex and Antigravity now have their old note back and Claude has its own, the same split as the `Step wins` label. A test writes out the whole read-only persona for Codex and for Antigravity.
- Why the earlier comparison missed it: it compared the two sides' saved output, and the two read-only entries already held the new note on both, so they matched. This time master was built in a separate folder at the base commit and the branch beside it.
- Compared that way, with the real starter agent text: Codex and Antigravity claim replies (plain, approval gate, sent back with approval notes, no workflow, suggestion, Codex model switch), personas, launch definitions, claim hints and tags, read-only and full access, helpers allowed and blocked: 312 outputs, none differ. Claude's 156 differ only by the label swaps, the approval line and the read-only note.
- The guide line and changelog entry named no tool, so both now say the screenshots allowance is Claude agents'. The guide line therefore differs from the mock by a few words.
- The four check steps that approve before release, and migration `00236`, are unchanged: the check accepted them.

### Result on running cards
- Two cards now have two waiting check steps, one of each pair to be skipped: 5064c462 #94, e5a40b32 #122.
- a4105af9 #51 gained a waiting check step.

### Proven
- Migration run on a throwaway local Postgres loaded with copies of the live rows: applies, keeps one backup per agent on a second run, and undoes itself when a row is missing. A run on the real schema is still owed.
- Front page and guide compared with the mock at 375 and 1280 wide: only live counts differ (no database behind the local copy), plus the two guide lines changed after the mock.

### After the code part of the check
- Merge, wait for the deploy, run `00236` through its approval gate, then read back the master rows and starter agents and set up a throwaway project from them.
- Prove levels and agents with the test workflow, then delete it and its three agents.
