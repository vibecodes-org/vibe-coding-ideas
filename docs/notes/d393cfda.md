# Card 1134 working notes

Root cause: modelTierClause (mcp-server/src/tools/workflows.ts) returned "" for any step with no model level. For Codex that meant the claim carried no instruction to report model_used / reasoning_effort_used, so complete_step got neither, the step recorded NULL, and the helper guessed its model. Tiered Codex steps were fine because their clause tells the orchestrator to report both.
Recording side (resolveTierAdherence) already stores model_used/effort for a NULL tier; no change needed there.
Fix: for agent "codex" with no tier, return a MODEL line telling the orchestrator to report the real model and effort (or "unknown", never a family name) and to tell the helper. Claude and Antigravity untiered claims unchanged (still "").
Ruled out: database/storage columns (accept untiered values), the terminal launch flags (-m/-c), unrelated to what the board records.
Limit: this is orchestrator-reported, so it depends on Codex following the line; not independently verified.
Test: modelTierClause "untiered Codex" in mcp-server/src/tools/workflows.test.ts (failed before, passes after).
Pre-existing failures on master, unrelated: two-eras.test.ts and board-view generated test (missing packages in this worktree).
