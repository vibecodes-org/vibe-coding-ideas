import { describe, it, expect } from "vitest";
import { resolveAgentLaunch, normalizeAgent } from "./agent-launch";

const MINTED = "11111111-2222-3333-4444-555555555555";
const RESUME_ID = "99999999-8888-7777-6666-555555555555";

describe("normalizeAgent", () => {
  it("recognises exactly the literal 'codex'", () => {
    expect(normalizeAgent("codex")).toBe("codex");
  });

  it("falls back to 'claude' for absent/unknown/garbage values (FR-1 default)", () => {
    for (const v of [undefined, null, "", "claude", "chatgpt", "Codex", "codex "]) {
      expect(normalizeAgent(v)).toBe("claude");
    }
  });
});

// ── Claude behaviour is unchanged (byte-for-byte mirrors resume-cmd.js) ────

describe("resolveAgentLaunch — claude (unchanged behaviour)", () => {
  it("a brand-new session mints an id and spawns `claude --session-id <id>`", () => {
    const result = resolveAgentLaunch({ mintId: () => MINTED });
    expect(result).toEqual({ cmd: `claude --session-id ${MINTED}`, conv: MINTED });
  });

  it("a resumeId spawns `claude --resume <id>` and announces that same id", () => {
    const result = resolveAgentLaunch({ resumeId: RESUME_ID, mintId: () => MINTED });
    expect(result).toEqual({ cmd: `claude --resume ${RESUME_ID}`, conv: RESUME_ID });
  });

  it("the legacy resume flag spawns `claude --continue` and announces nothing", () => {
    const result = resolveAgentLaunch({ resume: true, mintId: () => MINTED });
    expect(result).toEqual({ cmd: "claude --continue", conv: null });
  });

  it("model/permissionMode/worktree still append together on a fresh Claude mint", () => {
    const result = resolveAgentLaunch({
      model: "opus",
      permissionMode: "auto",
      worktree: true,
      mintId: () => MINTED,
    });
    expect(result.cmd).toBe(
      `claude --session-id ${MINTED} --model opus --permission-mode auto --worktree ${MINTED}`,
    );
  });

  it("an explicit --cmd override wins over everything and never mints", () => {
    let minted = false;
    const result = resolveAgentLaunch({
      agent: "codex", // even set — explicitCmd still wins first
      explicitCmd: "bash",
      resumeId: RESUME_ID,
      resume: true,
      mintId: () => {
        minted = true;
        return MINTED;
      },
    });
    expect(result).toEqual({ cmd: "bash", conv: null });
    expect(minted).toBe(false);
  });
});

// ── Codex (AC-3) ────────────────────────────────────────────────────────────

describe("resolveAgentLaunch — codex (AC-3)", () => {
  it("a fresh codex launch spawns exactly `codex`, conv null, and never mints", () => {
    let minted = false;
    const result = resolveAgentLaunch({
      agent: "codex",
      mintId: () => {
        minted = true;
        return MINTED;
      },
    });
    expect(result).toEqual({ cmd: "codex", conv: null });
    expect(minted).toBe(false); // Codex has no pre-assignable session id (§2.2)
  });

  it("the legacy resume flag spawns `codex resume --last`, conv null", () => {
    const result = resolveAgentLaunch({ agent: "codex", resume: true, mintId: () => MINTED });
    expect(result).toEqual({ cmd: "codex resume --last", conv: null });
  });

  it("a resumeId spawns `codex resume <id>` and announces that same id", () => {
    const result = resolveAgentLaunch({ agent: "codex", resumeId: RESUME_ID, mintId: () => MINTED });
    expect(result).toEqual({ cmd: `codex resume ${RESUME_ID}`, conv: RESUME_ID });
  });

  it("resumeId wins over the legacy resume flag when both are somehow set, same as Claude", () => {
    const result = resolveAgentLaunch({
      agent: "codex",
      resumeId: RESUME_ID,
      resume: true,
      mintId: () => MINTED,
    });
    expect(result.cmd).toBe(`codex resume ${RESUME_ID}`);
  });

  it("NEVER emits --model, --permission-mode, --session-id or --worktree, no matter what is passed in (AC-3)", () => {
    const result = resolveAgentLaunch({
      agent: "codex",
      model: "claude-x",
      permissionMode: "auto",
      worktree: true,
      mintId: () => MINTED,
    });
    // Auto mode is Codex's own flag, never Claude's.
    expect(result.cmd).toBe("codex --approve-for-me");
    expect(result.cmd).not.toContain("--model");
    expect(result.cmd).not.toContain("--permission-mode");
    expect(result.cmd).not.toContain("--session-id");
    expect(result.cmd).not.toContain("--worktree");
    expect(result.conv).toBeNull();
  });

  // FR-4: a fresh Codex launch opens on the chosen Codex model + effort.
  it("a fresh codex launch with a valid codexModel + codexEffort emits `-m <model> -c model_reasoning_effort=<effort>`", () => {
    const result = resolveAgentLaunch({
      agent: "codex",
      codexModel: "gpt-6-astra",
      codexEffort: "high",
      mintId: () => MINTED,
    });
    expect(result).toEqual({ cmd: "codex -m gpt-6-astra -c model_reasoning_effort=high", conv: null });
  });

  it("emits NEITHER flag when only one of codexModel/codexEffort is present (both-or-neither)", () => {
    expect(resolveAgentLaunch({ agent: "codex", codexModel: "gpt-6-astra", mintId: () => MINTED }).cmd).toBe("codex");
    expect(resolveAgentLaunch({ agent: "codex", codexEffort: "high", mintId: () => MINTED }).cmd).toBe("codex");
  });

  it("DROPS an invalid effort (not in the enum) and launches bare `codex`", () => {
    expect(
      resolveAgentLaunch({ agent: "codex", codexModel: "gpt-6-astra", codexEffort: "turbo", mintId: () => MINTED }).cmd
    ).toBe("codex");
  });

  it("DROPS a model with a shell metacharacter/whitespace — never interpolated", () => {
    for (const bad of ["gpt; rm -rf /", "gpt $(whoami)", "gpt 6", "gpt`x`", "gpt|y"]) {
      expect(
        resolveAgentLaunch({ agent: "codex", codexModel: bad, codexEffort: "high", mintId: () => MINTED }).cmd
      ).toBe("codex");
    }
  });

  it("NEVER emits the Codex model/effort on a resume (resumeId or legacy resume)", () => {
    expect(
      resolveAgentLaunch({ agent: "codex", resumeId: RESUME_ID, codexModel: "gpt-6-astra", codexEffort: "high", mintId: () => MINTED }).cmd
    ).toBe(`codex resume ${RESUME_ID}`);
    expect(
      resolveAgentLaunch({ agent: "codex", resume: true, codexModel: "gpt-6-astra", codexEffort: "high", mintId: () => MINTED }).cmd
    ).toBe("codex resume --last");
  });

  it("NEVER emits the Codex model/effort for a Claude launch", () => {
    const result = resolveAgentLaunch({ agent: "claude", codexModel: "gpt-6-astra", codexEffort: "high", mintId: () => MINTED });
    expect(result.cmd).not.toContain("gpt-6-astra");
    expect(result.cmd).not.toContain("model_reasoning_effort");
  });

  it("Claude-only flags are also never emitted on codex resume/resumeId branches", () => {
    const resumed = resolveAgentLaunch({
      agent: "codex",
      resumeId: RESUME_ID,
      model: "claude-x",
      permissionMode: "auto",
      worktree: true,
      mintId: () => MINTED,
    });
    expect(resumed.cmd).toBe(`codex resume ${RESUME_ID}`);

    const legacy = resolveAgentLaunch({
      agent: "codex",
      resume: true,
      model: "claude-x",
      permissionMode: "auto",
      worktree: true,
      mintId: () => MINTED,
    });
    expect(legacy.cmd).toBe("codex resume --last");
  });

  it("an explicit --cmd override still wins for codex too", () => {
    const result = resolveAgentLaunch({ agent: "codex", explicitCmd: "bash", mintId: () => MINTED });
    expect(result).toEqual({ cmd: "bash", conv: null });
  });
});

// ── Remote Control (task 5c8969cc) — mirrors resume-cmd.test.js ─────────────

describe("resolveAgentLaunch — remoteControl (task 5c8969cc)", () => {
  it("fresh + remoteControl -> `claude --remote-control --session-id <id>`", () => {
    expect(resolveAgentLaunch({ remoteControl: true, mintId: () => MINTED })).toEqual({
      cmd: `claude --remote-control --session-id ${MINTED}`,
      conv: MINTED,
    });
  });

  it("every flag together keeps --remote-control straight after `claude`", () => {
    const result = resolveAgentLaunch({
      remoteControl: true,
      model: "opus",
      permissionMode: "auto",
      worktree: true,
      mintId: () => MINTED,
    });
    expect(result.cmd).toBe(
      `claude --remote-control --session-id ${MINTED} --model opus --permission-mode auto --worktree ${MINTED}`,
    );
  });

  it("resumeId + remoteControl -> `claude --remote-control --resume <id>`", () => {
    expect(resolveAgentLaunch({ resumeId: RESUME_ID, remoteControl: true, mintId: () => MINTED })).toEqual({
      cmd: `claude --remote-control --resume ${RESUME_ID}`,
      conv: RESUME_ID,
    });
  });

  it("legacy resume + remoteControl -> `claude --remote-control --continue`", () => {
    expect(resolveAgentLaunch({ resume: true, remoteControl: true, mintId: () => MINTED })).toEqual({
      cmd: "claude --remote-control --continue",
      conv: null,
    });
  });

  it("--remote-control is token[1] in all three Claude branches", () => {
    for (const extra of [{}, { resumeId: RESUME_ID }, { resume: true }]) {
      const tokens = resolveAgentLaunch({ ...extra, remoteControl: true, mintId: () => MINTED }).cmd.split(" ");
      expect(tokens.slice(0, 2)).toEqual(["claude", "--remote-control"]);
    }
  });

  it("off (false/undefined) -> byte-identical to today's commands", () => {
    for (const remoteControl of [false, undefined]) {
      expect(resolveAgentLaunch({ remoteControl, mintId: () => MINTED }).cmd).toBe(`claude --session-id ${MINTED}`);
      expect(resolveAgentLaunch({ remoteControl, resumeId: RESUME_ID, mintId: () => MINTED }).cmd).toBe(
        `claude --resume ${RESUME_ID}`,
      );
      expect(resolveAgentLaunch({ remoteControl, resume: true, mintId: () => MINTED }).cmd).toBe("claude --continue");
    }
  });

  it("an explicit --cmd override is never touched", () => {
    expect(resolveAgentLaunch({ explicitCmd: "bash", remoteControl: true, mintId: () => MINTED })).toEqual({
      cmd: "bash",
      conv: null,
    });
  });

  it("codex fresh/resume/resumeId never contains --remote-control", () => {
    for (const extra of [{}, { resume: true }, { resumeId: RESUME_ID }]) {
      const { cmd } = resolveAgentLaunch({ agent: "codex", ...extra, remoteControl: true, mintId: () => MINTED });
      expect(cmd).not.toContain("--remote-control");
    }
  });
});

// ── Task 18a37612: Claude starting effort ───────────────────────────────────
describe("resolveAgentLaunch — Claude effort", () => {
  it("adds --effort on fresh, --resume and --continue launches, in the bridge's order", () => {
    expect(resolveAgentLaunch({ effort: "high", mintId: () => MINTED }).cmd).toBe(`claude --session-id ${MINTED} --effort high`);
    expect(
      resolveAgentLaunch({ remoteControl: true, model: "opus", effort: "xhigh", permissionMode: "auto", worktree: true, mintId: () => MINTED }).cmd,
    ).toBe(`claude --remote-control --session-id ${MINTED} --model opus --effort xhigh --permission-mode auto --worktree ${MINTED}`);
    expect(resolveAgentLaunch({ resumeId: RESUME_ID, effort: "max", mintId: () => MINTED }).cmd).toBe(`claude --resume ${RESUME_ID} --effort max`);
    expect(resolveAgentLaunch({ resume: true, effort: "low", mintId: () => MINTED }).cmd).toBe("claude --continue --effort low");
  });

  it("drops absent or invalid values, leaving today's command", () => {
    for (const effort of [undefined, null, "", "ultracode", "minimal", "High", "high; rm -rf /"]) {
      expect(resolveAgentLaunch({ effort, mintId: () => MINTED }).cmd).toBe(`claude --session-id ${MINTED}`);
    }
  });

  it("never reaches Codex or an explicit --cmd", () => {
    expect(resolveAgentLaunch({ agent: "codex", effort: "high", mintId: () => MINTED }).cmd).toBe("codex");
    expect(resolveAgentLaunch({ explicitCmd: "bash", effort: "high", mintId: () => MINTED }).cmd).toBe("bash");
  });
});
