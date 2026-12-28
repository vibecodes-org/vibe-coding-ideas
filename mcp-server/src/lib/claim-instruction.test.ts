import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { buildClaimInstruction, priorStepsLookup, STEP_IDS_PER_CALL, type ClaimInstructionInput } from "./claim-instruction";

// The safety rules in a claim hand-off (card 5e654dd1, stage 2). The fine
// wording is pinned in workflows.test.ts; this file pins what must never be
// lost and the size of the slimmed text.

const base: ClaimInstructionInput = {
  agent: "claude",
  taskId: "task-9",
  ideaId: "idea-7",
  modelTierInstruction: "",
  personaRef: "the Atlas (Full Stack Engineer) persona",
  agentIdArg: '"bot-1"',
  assigned: true,
  agentRole: "developer",
  personaPromptSent: false,
  personaEmbeddable: true,
  nativeInstruction: "NATIVE SUBAGENT: spawn vc-atlas.",
  skillsInstruction: "",
  hasWorkToken: true,
  gated: false,
  priorSteps: [],
  stepId: "step-5",
  reworkScope: null,
  savedOutputChars: 0,
  approvalNotesCount: 0,
  personaCarriesProtectRule: false,
  deliverablesBlock: "",
  fileDeliverable: false,
};

const build = (over: Partial<ClaimInstructionInput> = {}) => buildClaimInstruction({ ...base, ...over });

describe("buildClaimInstruction", () => {
  it("keeps the claim token away from the helper and gives the helper the work token", () => {
    const text = build();
    expect(text).toContain("never give it to the helper");
    expect(text).toContain("work_token");
  });

  it("makes the finish rules explicit: the helper saves, complete_step goes without output, never the summary, fail_step on failure", () => {
    const text = build();
    expect(text).toContain('save_step_output (step_id "step-5", work_token)');
    expect(text).toContain("a summary of at most 2,000 characters: the result, every decision the user must make");
    expect(text).toContain("without output, because the helper saved it");
    expect(text).toContain("If it couldn't save, pass its full write-up as output, never the summary.");
    expect(text).not.toContain("the helper's full deliverable as output");
    expect(text).toContain("fail_step");
  });

  it("tells an inline run to pass its own full write-up as output", () => {
    expect(build()).toContain("your full write-up as output");
  });

  it("shows the summary, not the write-up, at a human approval stop", () => {
    const gated = build({ gated: true });
    expect(gated).toContain("Show the user the helper's summary");
    expect(gated).toContain("fetch the full write-up with get_task step_ids only if they ask");
  });

  it("a step's own earlier complaint is a check list, never labelled as sent back", () => {
    const t = build({ reworkScope: null, hasOwnLastList: true });
    expect(t).toContain("own_last_list");
    expect(t).not.toContain("Sent back:");
    expect(t).not.toContain("sent back");
  });

  it("words rework by scope and never says a background step failed", () => {
    const own = build({ reworkScope: "this_step" });
    expect(own).toContain("this step was sent back. Address rework_instructions.feedback first.");
    expect(own).not.toContain("failed before");
    const bg = build({ reworkScope: "earlier_step" });
    // Claude's brief points at the feedback instead of pasting it (card 1064).
    expect(bg).toContain("read rework_instructions.feedback.read_with");
    expect(bg).not.toContain("Sent back:");
    expect(bg).not.toContain("failed");
    // Codex keeps the full wording.
    expect(build({ reworkScope: "earlier_step", agent: "codex" })).toContain("rework_instructions.feedback is background");
    expect(build()).not.toContain("rework_instructions.feedback");
  });

  it("adds the saved-write-up line only on a re-claim that holds one", () => {
    expect(build()).not.toContain("Saved write-up");
    const t = build({ savedOutputChars: 1234 });
    expect(t).toContain("Saved write-up: 1234 characters are already saved on this step from the earlier claim.");
    expect(t).toContain("complete the step without output");
  });

  it("Codex children save with save_step_output and the orchestrator completes without output", () => {
    const codex = build({ agent: "codex" });
    expect(codex).toContain("get_task, save_step_output) come from");
    expect(codex).toContain('save_step_output (step_id "step-5", work_token)');
    expect(codex).toContain("saves its deliverable with save_step_output");
    expect(codex).toContain("Complete only after the child reports the save");
    expect(codex).toContain("claim_token, usage, no output,");
    expect(codex).toContain("take its full deliverable and pass it as output");
    expect(codex).toContain("It must not claim another step, complete/fail this step, or approve anything.");
  });

  it("adds the stop-for-approval rule only on a gated step, and never lets the session approve", () => {
    expect(build({ gated: false })).not.toContain("needs the user's approval");
    const gated = build({ gated: true });
    expect(gated).toContain("This step needs the user's approval: after complete_step, stop there.");
    expect(gated).toContain("Only the user approves it, so don't call approve_step.");
  });

  it("gives the real get_task call (task, idea and step ids) and lists no step titles or write-ups", () => {
    const text = build({
      priorSteps: [
        { step_id: "s1", title: "Secret Title", output_chars: 99 },
        { step_id: "s2", title: "Other", output_chars: 5 },
      ],
    });
    expect(text).toContain('get_task(task_id "task-9", idea_id "idea-7", step_ids ["s1", "s2"])');
    expect(text).not.toContain("the step_id values from prior_steps");
    expect(text).not.toContain("Secret Title");
    expect(STEP_IDS_PER_CALL).toBe(10);
  });

  it("splits more than 10 earlier steps into calls of 10, for Claude and Codex", () => {
    const ids = Array.from({ length: 12 }, (_, n) => `s${n + 1}`);
    const lookup = priorStepsLookup("task-9", "idea-7", ids);
    expect(lookup.split(" and ")).toHaveLength(2);
    expect(lookup.split(" and ")[1]).toBe('get_task(task_id "task-9", idea_id "idea-7", step_ids ["s11", "s12"])');
    const priorSteps = ids.map((step_id) => ({ step_id, title: "T", output_chars: 1 }));
    for (const agent of ["claude", "codex"] as const) {
      const text = build({ agent, priorSteps });
      expect(text).toContain(lookup);
    }
  });

  it("only tells the session to pick from available_agents when no agent is assigned (the list is sent only then)", () => {
    expect(build({ assigned: true })).not.toContain("available_agents");
    expect(build({ assigned: true, agent: "codex" })).not.toContain("available_agents");
    expect(build({ assigned: false })).toContain("available_agents");
    expect(build({ assigned: false, agent: "codex" })).toContain("available_agents");
  });

  it("only allows inline work when the client has no subagent tool at all", () => {
    const text = build();
    expect(text).toContain("Completed inline — no subagent capability.");
    expect(text).toContain("no subagent/Agent tool");
  });

  it("is much shorter than the old hand-off for the common case (native helper, no notes)", () => {
    expect(build().length).toBeLessThanOrEqual(3000);
  });

  // Card 1064, AC1.1: everything switched on at once still fits in 4,300 characters.
  it("keeps the worst-case Claude instruction within 4,400 characters", () => {
    const text = build({
      gated: true,
      reworkScope: "earlier_step",
      hasOwnLastList: true,
      approvalNotesCount: 2,
      savedOutputChars: 900,
      assigned: false,
      fileDeliverable: false,
      modelTierInstruction: "x".repeat(0),
      priorSteps: Array.from({ length: 4 }, (_, n) => ({ step_id: `s${n}`, title: "T", output_chars: 10 })),
    });
    expect(text.length).toBeLessThanOrEqual(4400);
    // The pointer lines are in the brief, and the feedback text is not.
    expect(text).toContain("rework_instructions.own_last_list.read_with");
  });

  it("keeps every Claude safety phrase (card 1064, AC2)", () => {
    const t = build({ gated: true, approvalNotesCount: 1, priorSteps: [{ step_id: "s1", title: "T", output_chars: 1 }] });
    for (const phrase of [
      "never give it to the helper",
      "the helper gets the work_token",
      "without output, because the helper saved it",
      "after complete_step, stop there",
      "don't call approve_step",
      "fail_step with reset_to_step_id",
      "Protect earlier work: Include this verbatim in your spawned subagent's brief",
      "stop and report it in your output",
      "Completed inline — no subagent capability.",
      'persona_used "adapted"',
      "This is the only exception.",
    ]) {
      expect(t).toContain(phrase);
    }
  });

  it("keeps the rework and cascade rules when there is rework or earlier work", () => {
    const text = build({ reworkScope: "this_step", priorSteps: [{ step_id: "s1", title: "A", output_chars: 1 }] });
    expect(text).toContain("rework_instructions");
    expect(text).toContain("reset_to_step_id");
  });

  // Card 1132: a Codex session that ended its turn while the child was still
  // running was never woken again, so the card stalled until a person typed.
  it("tells Codex to wait for the child inside the same turn, then complete and claim the next step", () => {
    const codex = build({ agent: "codex" });
    expect(codex).toContain("Do not end your turn while the child is still running");
    expect(codex).toContain("wait_agent");
    expect(codex).toContain("call claim_next_step again");
    expect(codex).toContain("Stop when a step fails with nothing to redo or claim_next_step returns done: true");
  });

  // Card 1132 rework: claim_next_step skips steps awaiting approval, so the only
  // thing holding a Codex session at a gate is this wording. The check comes first.
  it("tells Codex to stop at an approval gate before it may claim the next step", () => {
    for (const gated of [false, true]) {
      const codex = build({ agent: "codex", gated });
      const step6 = codex.slice(codex.indexOf("6. After complete_step"));
      expect(step6).toContain("if it returned status awaiting_approval, stop there and show the user the summary");
      expect(step6).toContain("Do not call claim_next_step, because it skips approval gates and would hand you the next step");
      expect(step6.indexOf("awaiting_approval")).toBeLessThan(step6.indexOf("call claim_next_step again"));
      expect(step6).not.toContain("do not report and wait");
    }
    const gated = build({ agent: "codex", gated: true });
    expect(gated).toContain("Show the user the helper's summary");
    expect(gated).toContain("wait for them to explicitly instruct you to approve it");
    expect(build({ agent: "antigravity" })).not.toContain("6. After complete_step");
  });

  // Card 1064, AC4.1: Codex and Antigravity text is unchanged (the Codex hashes were updated on purpose by cards 1132 and 1133). Checked against the
  // pre-change build over 192 input combinations; these hashes pin it from now on.
  // The Antigravity hashes were updated on purpose by card ea6519ad (steps 3 and 5 now pass a model).
  it("pins the Codex and Antigravity instruction text with hashes", () => {
    const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
    const rich = {
      gated: true,
      reworkScope: "earlier_step" as const,
      hasOwnLastList: true,
      approvalNotesCount: 2,
      savedOutputChars: 50,
      deliverablesBlock: "DELIVERABLES",
      priorSteps: [{ step_id: "s1", title: "T", output_chars: 5 }],
    };
    expect([
      hash(build({ agent: "codex" })),
      hash(build({ agent: "codex", ...rich })),
      hash(build({ agent: "antigravity" })),
      hash(build({ agent: "antigravity", ...rich })),
    ]).toMatchInlineSnapshot(`
      [
        "46edc9fa8acbe1b5",
        "8140b50e79a8bb21",
        "7aa0f95dde64bbd3",
        "fa9a11daf6503958",
      ]
    `);
  });

  // Card 1177: only Claude's wording changed. These were recorded from the text
  // before that change: a gated step, a step sent back, and a step with notes.
  it("leaves the Codex and Antigravity text byte for byte on a gated step, a rework and approval notes", () => {
    const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
    const cases: Partial<ClaimInstructionInput>[] = [
      { gated: true },
      { reworkScope: "this_step", priorSteps: [{ step_id: "s1", title: "T", output_chars: 5 }] },
      { approvalNotesCount: 1, savedOutputChars: 7, fileDeliverable: true, hasOwnLastList: true },
    ];
    expect(
      (["codex", "antigravity"] as const).flatMap((agent) => cases.map((c) => hash(build({ agent, ...c }))))
    ).toMatchInlineSnapshot(`
      [
        "81d6e9386b65aaac",
        "8e3e9e2344f59d31",
        "adcd577fb3dbcc51",
        "d88439a8c6e29a5d",
        "f073f97f47fdb4bd",
        "bc718bffa603b4f1",
      ]
    `);
  });

  // Card ea6519ad: the model and effort are passed when the work is handed over.
  it("has the Antigravity orchestrator set the helper's Model and report what it ran on", () => {
    const text = build({ agent: "antigravity" });
    expect(text).toContain('set its "Model" to exactly the text the MODEL line above gives, or "inherit" when there is none');
    expect(text).toContain("Report the model the subagent actually ran on as model_used");
    expect(text).not.toContain("the model the session is actually running on");
  });

  it("writes Claude's hand-off without capital-letter commands (card 1177)", () => {
    const everything: Partial<ClaimInstructionInput> = {
      gated: true,
      approvalNotesCount: 1,
      savedOutputChars: 900,
      fileDeliverable: true,
      reworkScope: "this_step",
      priorSteps: [{ step_id: "s1", title: "T", output_chars: 1 }],
      nativeInstruction: null,
      personaPromptSent: true,
    };
    const text = build(everything);
    expect(text).not.toMatch(/[A-Z]{3,}(?:[ -][A-Z]+)*:/);
    expect(text).not.toMatch(/\b(STOP|MUST|NOT|NEVER|ALWAYS)\b/);
    for (const label of [
      "Save point:",
      "Fresh helper:",
      "If the helper fails:",
      "Exception:",
      "Protect earlier work:",
      "Files:",
      "Approval notes:",
      "Earlier steps:",
      "Faults in earlier work:",
      "Saved write-up:",
      "Sent back:",
    ]) {
      expect(text).toContain(label);
    }
  });

  it("gives Codex its own full rulebook instead of relying on server instructions", () => {
    const codex = build({ agent: "codex", gated: true });
    expect(codex).toContain("Keep claim_token in the orchestrator only");
    expect(codex).toContain("or approve anything");
    expect(codex).toContain("complete_step");
    expect(codex).toContain("Do NOT call approve_step yourself");
  });
});

describe("antigravity claim hand-off", () => {
  it("never uses Claude Agent-tool or Codex spawn_agent wording and never promises a model", () => {
    const text = buildClaimInstruction({ ...base, agent: "antigravity" });
    expect(text).toContain("Antigravity's own subagent capability");
    expect(text).toContain('agent: "antigravity"');
    expect(text).toContain("NO SUBAGENT CAPABILITY");
    expect(text).not.toContain("subagent_type");
    expect(text).not.toContain("spawn_agent");
    expect(text).not.toMatch(/Agent tool/);
    expect(text).toContain("never claim a model or effort that was not applied");
  });
});
