import { describe, it, expect } from "vitest";
import {
  buildLaunchDeepLink,
  buildOpenTerminalDeepLink,
  encodePromptParam,
  redactDeepLinkToken,
  LAUNCH_SCHEME,
  LAUNCH_HOST,
  OPEN_TERMINAL_HOST,
  MAX_LAUNCH_URL_LENGTH,
  MAX_OPEN_TERMINAL_URL_LENGTH,
} from "./deep-link";
// The bridge/helper PARSES with the shared .mjs. Importing it here pins the two
// implementations together: a link this (TS) module builds MUST parse back to the
// same fields with the shared parser, or this test fails — catching any drift.
import {
  buildLaunchDeepLink as buildSharedLaunchDeepLink,
  parseLaunchDeepLink,
  parseOpenTerminalDeepLink,
} from "../../../terminal/shared/deep-link.mjs";
import {
  buildCompactBootstrapPromptParts,
  enforcePromptLength,
} from "../launch-claude-code";

const SAMPLE = {
  relay: "ws://127.0.0.1:8787",
  session: "11111111-2222-3333-4444-555555555555",
  // A realistic two-part HMAC token with reserved-ish chars to prove encoding.
  token: "eyJzdWIiOiJ1c2VyIn0.aBcD-_eFgH+/=signaturebytes",
  cwd: "/Users/nick/projects/my idea",
};

// Task b563f4da: only the browser launch's cap was raised (Mac-only helper,
// sized for macOS); the Codex Terminal.app link keeps the original 2048.
describe("launch-link caps", () => {
  it("the browser launch cap is 2700; the Codex open-terminal cap stays 2048", () => {
    expect(MAX_LAUNCH_URL_LENGTH).toBe(2700);
    expect(MAX_OPEN_TERMINAL_URL_LENGTH).toBe(2048);
  });
});

describe("buildLaunchDeepLink", () => {
  it("builds a vibecodes://launch URL with encoded params", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url.startsWith(`${LAUNCH_SCHEME}://${LAUNCH_HOST}?`)).toBe(true);
    // Reserved characters in relay/token/cwd are percent-encoded, never raw.
    expect(url).toContain(`relay=${encodeURIComponent(SAMPLE.relay)}`);
    expect(url).toContain(`token=${encodeURIComponent(SAMPLE.token)}`);
    expect(url).toContain(`cwd=${encodeURIComponent(SAMPLE.cwd)}`);
    expect(url).not.toContain(" "); // the space in cwd must be encoded
  });

  it("omits cwd entirely when absent", () => {
    const url = buildLaunchDeepLink({ relay: SAMPLE.relay, session: SAMPLE.session, token: SAMPLE.token });
    expect(url).not.toContain("cwd=");
  });

  it("throws when a required field is missing", () => {
    expect(() => buildLaunchDeepLink({ relay: "", session: "s", token: "t" })).toThrow();
    expect(() => buildLaunchDeepLink({ relay: "r", session: "", token: "t" })).toThrow();
    expect(() => buildLaunchDeepLink({ relay: "r", session: "s", token: "" })).toThrow();
  });

  it("round-trips through the shared parser the helper uses (build ⇄ parse)", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    const parsed = parseLaunchDeepLink(url);
    expect(parsed).toEqual(SAMPLE);
  });

  it("round-trips without cwd", () => {
    const noCwd = { relay: SAMPLE.relay, session: SAMPLE.session, token: SAMPLE.token };
    const parsed = parseLaunchDeepLink(buildLaunchDeepLink(noCwd));
    expect(parsed).toEqual(noCwd);
  });
});

describe("buildLaunchDeepLink with a helperToken (card cc74a067)", () => {
  it("includes helperToken, positioned before prompt, and round-trips", () => {
    const withHelper = { ...SAMPLE, helperToken: "eyJzdWIiOiJ1c2VyIn0.helperSig", prompt: "hello" };
    const url = buildLaunchDeepLink(withHelper);
    expect(url).toContain(`helperToken=${encodeURIComponent(withHelper.helperToken)}`);
    expect(url.indexOf("helperToken=")).toBeLessThan(url.indexOf("prompt="));
    expect(parseLaunchDeepLink(url)).toEqual(withHelper);
  });

  it("omits helperToken entirely when absent", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url).not.toContain("helperToken=");
    expect(parseLaunchDeepLink(url)).toEqual(SAMPLE);
  });

  it("is redacted by redactDeepLinkToken like the bridge token", () => {
    const withHelper = { ...SAMPLE, helperToken: "super-secret-helper-token" };
    const redacted = redactDeepLinkToken(buildLaunchDeepLink(withHelper));
    expect(redacted).toContain("helperToken=***");
    expect(redacted).not.toContain("super-secret-helper-token");
  });
});

describe("buildLaunchDeepLink with resume (card cbe60db5)", () => {
  it("includes resume=1, positioned before prompt, and round-trips", () => {
    const withResume = { ...SAMPLE, resume: true };
    const url = buildLaunchDeepLink(withResume);
    expect(url).toContain("resume=1");
    expect(parseLaunchDeepLink(url)).toEqual(withResume);
  });

  it("omits resume entirely when false/absent — no version-skew risk for an old bridge", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url).not.toContain("resume=");
    const falseUrl = buildLaunchDeepLink({ ...SAMPLE, resume: false });
    expect(falseUrl).not.toContain("resume=");
  });

  it("resume rides before prompt, mirroring helperToken's position", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, resume: true, prompt: "ignored on a real resume link" });
    expect(url.indexOf("resume=")).toBeLessThan(url.indexOf("prompt="));
  });
});

describe("buildLaunchDeepLink with resumeId (rework 5, exact-conversation resume)", () => {
  const RESUME_ID = "99999999-8888-7777-6666-555555555555";

  it("includes resume_id, positioned before prompt, and round-trips", () => {
    const withResumeId = { ...SAMPLE, resumeId: RESUME_ID };
    const url = buildLaunchDeepLink(withResumeId);
    expect(url).toContain(`resume_id=${RESUME_ID}`);
    expect(parseLaunchDeepLink(url)).toEqual(withResumeId);
  });

  it("omits resume_id entirely when absent — no version-skew risk for an old bridge", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url).not.toContain("resume_id=");
  });

  it("resume_id rides before prompt, mirroring resume's position", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, resumeId: RESUME_ID, prompt: "ignored on a real resume link" });
    expect(url.indexOf("resume_id=")).toBeLessThan(url.indexOf("prompt="));
  });

  it("wins over the legacy resume flag when both are somehow set — only resume_id is fired", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, resume: true, resumeId: RESUME_ID });
    expect(url).toContain(`resume_id=${RESUME_ID}`);
    expect(url).not.toContain("resume=1");
    const parsed = parseLaunchDeepLink(url);
    expect(parsed?.resumeId).toBe(RESUME_ID);
    expect(parsed).not.toHaveProperty("resume");
  });

  it("a malformed resume_id on the wire is rejected by the shared parser, never forwarded", () => {
    const url = `${LAUNCH_SCHEME}://${LAUNCH_HOST}?relay=${encodeURIComponent(SAMPLE.relay)}&session=${SAMPLE.session}&token=${encodeURIComponent(SAMPLE.token)}&resume_id=not-a-uuid`;
    const parsed = parseLaunchDeepLink(url);
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("resumeId");
  });
});

describe("buildLaunchDeepLink with cols/rows (Bug B, card cbe60db5 — real PTY spawn size)", () => {
  it("includes cols/rows, positioned before prompt, and round-trips", () => {
    const withDims = { ...SAMPLE, cols: 137, rows: 42, prompt: "hello" };
    const url = buildLaunchDeepLink(withDims);
    expect(url).toContain("cols=137");
    expect(url).toContain("rows=42");
    expect(url.indexOf("cols=")).toBeLessThan(url.indexOf("prompt="));
    expect(parseLaunchDeepLink(url)).toEqual(withDims);
  });

  it("omits cols/rows entirely when absent — no version-skew risk for an old bridge", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url).not.toContain("cols=");
    expect(url).not.toContain("rows=");
    expect(parseLaunchDeepLink(url)).toEqual(SAMPLE);
  });

  it("drops a lone dimension rather than firing a half pair", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, cols: 120 }); // rows omitted
    expect(url).not.toContain("cols=");
    expect(url).not.toContain("rows=");
  });

  it("a non-sane dimension on the wire is rejected by the shared parser, never forwarded", () => {
    const url = `${LAUNCH_SCHEME}://${LAUNCH_HOST}?relay=${encodeURIComponent(SAMPLE.relay)}&session=${SAMPLE.session}&token=${encodeURIComponent(SAMPLE.token)}&cols=0&rows=24`;
    const parsed = parseLaunchDeepLink(url);
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("cols");
    expect(parsed).not.toHaveProperty("rows");
  });
});

describe("buildLaunchDeepLink with model (task c4ca2d95, terminal starting model)", () => {
  it("includes model, positioned before prompt, and round-trips", () => {
    const withModel = { ...SAMPLE, model: "opus", prompt: "hello" };
    const url = buildLaunchDeepLink(withModel);
    expect(url).toContain("model=opus");
    expect(url.indexOf("model=")).toBeLessThan(url.indexOf("prompt="));
    expect(parseLaunchDeepLink(url)).toEqual(withModel);
  });

  it("omits model entirely when absent — no version-skew risk for an old bridge/helper (AC-13)", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url).not.toContain("model=");
    expect(parseLaunchDeepLink(url)).toEqual(SAMPLE);
  });

  it("model rides before prompt, mirroring cols/resume's position", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, model: "sonnet", prompt: "ignored ordering check" });
    expect(url.indexOf("model=")).toBeLessThan(url.indexOf("prompt="));
  });

  // FR-4: the Codex reasoning effort rides alongside `model`.
  it("carries every Codex effort level (minimal…xhigh) and the shared parser keeps it", () => {
    for (const effort of ["minimal", "low", "medium", "high", "xhigh"]) {
      const url = buildLaunchDeepLink({ ...SAMPLE, agent: "codex", model: "gpt-6-astra", effort });
      expect(url).toContain(`effort=${effort}`);
      expect(parseLaunchDeepLink(url)).toEqual({ ...SAMPLE, agent: "codex", model: "gpt-6-astra", effort });
    }
  });

  it("never fires Claude-only \"max\" as a Codex launch effort", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, agent: "codex", model: "gpt-6-astra", effort: "max" });
    expect(url).not.toContain("effort=");
  });

  // Task 18a37612: Claude's own ladder (low…max) rides on a Claude launch.
  it("carries every Claude effort level (low…max) on a Claude launch and the parser keeps it", () => {
    for (const effort of ["low", "medium", "high", "xhigh", "max"]) {
      const url = buildLaunchDeepLink({ ...SAMPLE, effort });
      expect(url).toContain(`effort=${effort}`);
      expect(parseLaunchDeepLink(url)).toEqual({ ...SAMPLE, effort });
    }
  });

  it("never fires Codex-only \"minimal\" or \"ultracode\" on a Claude launch", () => {
    for (const effort of ["minimal", "ultracode"]) {
      expect(buildLaunchDeepLink({ ...SAMPLE, effort })).not.toContain("effort=");
    }
  });

  it("includes a valid effort, before prompt, and round-trips", () => {
    const withEffort = { ...SAMPLE, model: "gpt-6-astra", effort: "high", prompt: "hi" };
    const url = buildLaunchDeepLink(withEffort);
    expect(url).toContain("effort=high");
    expect(url.indexOf("effort=")).toBeLessThan(url.indexOf("prompt="));
    expect(parseLaunchDeepLink(url)).toEqual(withEffort);
  });

  it("drops an out-of-whitelist effort entirely (never fired)", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, model: "gpt-6-astra", effort: "turbo" });
    expect(url).not.toContain("effort=");
  });

  it("omits effort when absent", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url).not.toContain("effort=");
  });

  it("carries a custom (non-alias) model id verbatim, URL-encoded", () => {
    const withModel = { ...SAMPLE, model: "claude-opus-5-20260101" };
    const url = buildLaunchDeepLink(withModel);
    expect(parseLaunchDeepLink(url)?.model).toBe("claude-opus-5-20260101");
  });

  it("a malformed model value on the wire (whitespace/shell metacharacters) is rejected by the shared parser, never forwarded", () => {
    const url = `${LAUNCH_SCHEME}://${LAUNCH_HOST}?relay=${encodeURIComponent(SAMPLE.relay)}&session=${SAMPLE.session}&token=${encodeURIComponent(SAMPLE.token)}&model=${encodeURIComponent("opus; rm -rf")}`;
    const parsed = parseLaunchDeepLink(url);
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("model");
  });

  it("is left untouched by redactDeepLinkToken — not a secret or free-form user content (AC-10)", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, model: "opus" });
    const redacted = redactDeepLinkToken(url);
    expect(redacted).toContain("model=opus");
  });
});

describe("buildLaunchDeepLink with permissionMode (task d3de150c, terminal auto-accept mode)", () => {
  it("includes permissionMode, positioned before prompt, and round-trips", () => {
    const withMode = { ...SAMPLE, permissionMode: "auto", prompt: "hello" };
    const url = buildLaunchDeepLink(withMode);
    expect(url).toContain("permissionMode=auto");
    expect(url.indexOf("permissionMode=")).toBeLessThan(url.indexOf("prompt="));
    expect(parseLaunchDeepLink(url)).toEqual(withMode);
  });

  it("omits permissionMode entirely when absent — no version-skew risk for an old bridge/helper", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url).not.toContain("permissionMode=");
    expect(parseLaunchDeepLink(url)).toEqual(SAMPLE);
  });

  it("never fires any value other than the literal 'auto' — hard whitelist, builder side", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, permissionMode: "bypassPermissions" });
    expect(url).not.toContain("permissionMode=");
  });

  it("a forbidden value on the wire (e.g. bypassPermissions) is rejected by the shared parser, never forwarded", () => {
    const url = `${LAUNCH_SCHEME}://${LAUNCH_HOST}?relay=${encodeURIComponent(SAMPLE.relay)}&session=${SAMPLE.session}&token=${encodeURIComponent(SAMPLE.token)}&permissionMode=bypassPermissions`;
    const parsed = parseLaunchDeepLink(url);
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("permissionMode");
  });

  it("is left untouched by redactDeepLinkToken — not a secret or free-form user content", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, permissionMode: "auto" });
    const redacted = redactDeepLinkToken(url);
    expect(redacted).toContain("permissionMode=auto");
  });
});

describe("buildLaunchDeepLink with worktree (concurrent-terminal isolation, native --worktree flag)", () => {
  it("includes worktree=1, positioned before prompt, and round-trips", () => {
    const withWorktree = { ...SAMPLE, worktree: true, prompt: "hello" };
    const url = buildLaunchDeepLink(withWorktree);
    expect(url).toContain("worktree=1");
    expect(url.indexOf("worktree=")).toBeLessThan(url.indexOf("prompt="));
    expect(parseLaunchDeepLink(url)).toEqual(withWorktree);
  });

  it("omits worktree entirely when absent/false — no version-skew risk for an old bridge/helper", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url).not.toContain("worktree=");
    expect(parseLaunchDeepLink(url)).toEqual(SAMPLE);
    const falseUrl = buildLaunchDeepLink({ ...SAMPLE, worktree: false });
    expect(falseUrl).not.toContain("worktree=");
  });

  it("a bogus value on the wire is rejected by the shared parser, never forwarded", () => {
    const url = `${LAUNCH_SCHEME}://${LAUNCH_HOST}?relay=${encodeURIComponent(SAMPLE.relay)}&session=${SAMPLE.session}&token=${encodeURIComponent(SAMPLE.token)}&worktree=true`;
    const parsed = parseLaunchDeepLink(url);
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("worktree");
  });

  it("is left untouched by redactDeepLinkToken — not a secret or free-form user content", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, worktree: true });
    const redacted = redactDeepLinkToken(url);
    expect(redacted).toContain("worktree=1");
  });
});

describe("buildLaunchDeepLink with remoteControl (task 5c8969cc)", () => {
  it("includes remoteControl=1 after worktree and before prompt, and round-trips through the shared parser", () => {
    const withRc = { ...SAMPLE, worktree: true, remoteControl: true, prompt: "hello" };
    const url = buildLaunchDeepLink(withRc);
    expect(url).toContain("&remoteControl=1");
    expect(url.indexOf("worktree=")).toBeLessThan(url.indexOf("remoteControl="));
    expect(url.indexOf("remoteControl=")).toBeLessThan(url.indexOf("prompt="));
    expect(parseLaunchDeepLink(url)).toEqual(withRc);
  });

  it("off -> identical string to a build without the field", () => {
    const base = buildLaunchDeepLink({ ...SAMPLE, prompt: "hi" });
    expect(buildLaunchDeepLink({ ...SAMPLE, prompt: "hi", remoteControl: false })).toBe(base);
    expect(buildLaunchDeepLink({ ...SAMPLE, prompt: "hi", remoteControl: undefined })).toBe(base);
    expect(base).not.toContain("remoteControl");
  });

  it("rides a codex link too (card 1187: one switch for every agent)", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, agent: "codex", remoteControl: true });
    expect(url).toContain("agent=codex");
    expect(url).toContain("&remoteControl=1");
    expect(parseLaunchDeepLink(url)?.remoteControl).toBe(true);
  });

  it("TS and shared builders produce the identical string (every agent x on/off, every param set)", () => {
    for (const agent of ["claude", "codex", "antigravity"] as const) {
      for (const remoteControl of [true, false]) {
        const params = {
          ...SAMPLE,
          helperToken: "helper.tok",
          resumeId: "99999999-8888-7777-6666-555555555555",
          cols: 120,
          rows: 40,
          model: "opus",
          permissionMode: "auto",
          worktree: true,
          remoteControl,
          agent,
          prompt: "do the thing",
        };
        expect(buildLaunchDeepLink(params)).toBe(buildSharedLaunchDeepLink(params));
      }
    }
  });
});

describe("buildLaunchDeepLink with agent (docs/codex-terminal-requirements.md FR-1, AC-1/AC-2)", () => {
  it("includes agent=codex, positioned before prompt, and round-trips", () => {
    const withAgent = { ...SAMPLE, agent: "codex" as const, prompt: "hello" };
    const url = buildLaunchDeepLink(withAgent);
    expect(url).toContain("agent=codex");
    expect(url.indexOf("agent=")).toBeLessThan(url.indexOf("prompt="));
    expect(parseLaunchDeepLink(url)).toEqual(withAgent);
  });

  it("AC-1: a link with agent absent is byte-identical to one built before agent existed", () => {
    const withoutAgentParam = buildLaunchDeepLink(SAMPLE);
    const withAgentExplicitlyUndefined = buildLaunchDeepLink({ ...SAMPLE, agent: undefined });
    expect(withAgentExplicitlyUndefined).toBe(withoutAgentParam);
    expect(withoutAgentParam).not.toContain("agent=");
    expect(parseLaunchDeepLink(withoutAgentParam)).toEqual(SAMPLE);
  });

  it("AC-1: a link with agent explicitly 'claude' is also byte-identical to omitting it — never encoded as agent=claude", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, agent: "claude" as const });
    expect(url).not.toContain("agent=");
    expect(url).toBe(buildLaunchDeepLink(SAMPLE));
  });

  it("a garbage agent value on the wire is rejected by the shared parser, never forwarded", () => {
    const url = `${LAUNCH_SCHEME}://${LAUNCH_HOST}?relay=${encodeURIComponent(SAMPLE.relay)}&session=${SAMPLE.session}&token=${encodeURIComponent(SAMPLE.token)}&agent=chatgpt`;
    const parsed = parseLaunchDeepLink(url);
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("agent");
  });

  it("is left untouched by redactDeepLinkToken — not a secret or free-form user content", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, agent: "codex" as const });
    const redacted = redactDeepLinkToken(url);
    expect(redacted).toContain("agent=codex");
  });
});

describe("redactDeepLinkToken", () => {
  it("replaces the token value with *** and never leaks the secret", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    const redacted = redactDeepLinkToken(url);
    expect(redacted).toContain("token=***");
    // The raw token (and its url-encoded form) must NOT appear anywhere in the log line.
    expect(redacted).not.toContain(SAMPLE.token);
    expect(redacted).not.toContain(encodeURIComponent(SAMPLE.token));
    // Non-secret params survive for debugging.
    expect(redacted).toContain(`session=${SAMPLE.session}`);
  });
});

// ── bootstrap-prompt transport (docs/terminal-bootstrap-prompt-ux.html) ────────

// A hostile prompt: shell metacharacters, quotes, expansion, newlines. It must
// ride the URL as INERT data and round-trip verbatim (argv safety is proven on
// the bridge side; this pins the transport layer).
const HOSTILE_PROMPT =
  "Set up $(rm -rf ~) `hostname` \"double\" 'single' ; & | > < \\ %20 + \n second line $HOME";

describe("buildLaunchDeepLink with a prompt", () => {
  it("appends prompt as the LAST param, url-encoded with spaces as `+`", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, prompt: "hello world" });
    expect(url.endsWith("prompt=hello+world")).toBe(true);
    expect(url.endsWith(`prompt=${encodePromptParam("hello world")}`)).toBe(true);
    expect(url).not.toContain("hello world"); // the space must be encoded
  });

  // Nick, 3 Sep 2026: the 2048-char cap was so tight a task-card launch lost
  // its work step. Spaces as `+` (1 char) instead of `%20` (3) buys ~340 chars
  // on the real bootstrap prompt — and only works because the helper/bridge
  // parse via URLSearchParams, which maps `+` back to a space. A literal `+`
  // must therefore still be `%2B`, or the round-trip would corrupt it.
  it("encodes spaces as `+` and a literal `+` as %2B, and the shared parser restores both", () => {
    const prompt = "a b+c  d";
    expect(encodePromptParam(prompt)).toBe("a+b%2Bc++d");
    const url = buildLaunchDeepLink({ ...SAMPLE, prompt });
    expect(parseLaunchDeepLink(url)?.prompt).toBe(prompt);
    // Everything except the space and the query-safe `/ : , ;` is encoded
    // exactly as encodeURIComponent would.
    expect(encodePromptParam(HOSTILE_PROMPT)).toBe(
      encodeURIComponent(HOSTILE_PROMPT).replace(/%20/g, "+").replace(/%3B/g, ";")
    );
  });

  it("the `+` encoding is measurably shorter than %20 on a real-shaped prompt", () => {
    const prompt = "1. Connect the board tools (if they're already available, skip this step): run it";
    expect(encodePromptParam(prompt).length).toBeLessThan(encodeURIComponent(prompt).length);
    // 2 chars per space, plus 2 per raw `,`/`:` (see the next test).
    expect(encodeURIComponent(prompt).length - encodePromptParam(prompt).length).toBe(
      2 * (prompt.split(" ").length - 1) + 2 * 2
    );
  });

  // Task b563f4da: `/ : , ;` are legal unescaped in a URL query and pass
  // through URLSearchParams untouched, so they ride raw — ~110 chars back on
  // the real bootstrap prompt, part of the room the agent-guide step needs.
  it("leaves `/ : , ;` raw, keeps every other reserved character encoded, and the shared parser restores all of them", () => {
    const prompt = "run `claude mcp add https://vibecodes.co.uk/api/mcp`, read/follow; a&b=c#d?e+f%g";
    expect(encodePromptParam(prompt)).toBe(
      "run+%60claude+mcp+add+https://vibecodes.co.uk/api/mcp%60,+read/follow;+a%26b%3Dc%23d%3Fe%2Bf%25g"
    );
    const url = buildLaunchDeepLink({ ...SAMPLE, prompt });
    expect(parseLaunchDeepLink(url)?.prompt).toBe(prompt);
    // Browsers parse it back identically (WHATWG URL + URLSearchParams).
    expect(new URL(url).searchParams.get("prompt")).toBe(prompt);
  });

  it("the raw `/ : , ;` never let a prompt forge another param — a prompt full of them still parses as one value", () => {
    const prompt = "x/&cwd=/etc,;:token=forged";
    const parsed = parseLaunchDeepLink(buildLaunchDeepLink({ ...SAMPLE, prompt }));
    expect(parsed?.prompt).toBe(prompt);
    expect(parsed?.cwd).toBe(SAMPLE.cwd);
    expect(parsed?.token).toBe(SAMPLE.token);
  });

  it("omits prompt entirely when absent — promptless links keep today's exact shape (AC8)", () => {
    const url = buildLaunchDeepLink(SAMPLE);
    expect(url).not.toContain("prompt=");
    expect(parseLaunchDeepLink(url)).toEqual(SAMPLE);
  });

  it("round-trips the prompt through the shared parser the helper/bridge use (AC7 drift guard)", () => {
    const withPrompt = { ...SAMPLE, prompt: "Set up VibeCodes and work a board task." };
    expect(parseLaunchDeepLink(buildLaunchDeepLink(withPrompt))).toEqual(withPrompt);
  });

  it("round-trips a hostile-characters prompt verbatim (AC5 transport leg)", () => {
    const withPrompt = { ...SAMPLE, prompt: HOSTILE_PROMPT };
    const parsed = parseLaunchDeepLink(buildLaunchDeepLink(withPrompt));
    expect(parsed?.prompt).toBe(HOSTILE_PROMPT);
  });

  it("redacts the prompt (user content) as well as the token (AC9)", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, prompt: HOSTILE_PROMPT });
    const redacted = redactDeepLinkToken(url);
    expect(redacted).toContain("token=***");
    expect(redacted).toContain("prompt=***");
    expect(redacted).not.toContain(SAMPLE.token);
    expect(redacted).not.toContain(encodeURIComponent(SAMPLE.token));
    expect(redacted).not.toContain(encodeURIComponent(HOSTILE_PROMPT));
    expect(redacted).toContain(`session=${SAMPLE.session}`);
  });
});

describe("vibecodes:// URL budget (AC6)", () => {
  // Realistic overhead: a production relay host, a UUID session, and a token the
  // size the app actually mints (b64url payload {sub,sid,idea,role,iat,exp} ≈ 240
  // chars + "." + 43-char HMAC signature).
  const RELAY = "wss://terminal-relay.vibecodes.workers.dev";
  const SESSION = "11111111-2222-3333-4444-555555555555";
  const TOKEN = "p".repeat(240) + "." + "s".repeat(43);
  const APP_URL = "https://vibecodes.co.uk";
  const IDEA_ID = "1beea99a-0377-421b-9a8b-a9956ae34b5d";

  /** The dock's exact budgeting recipe (terminal-dock.tsx → fireLaunchDeepLink). */
  function buildBudgetedLink(head: string, tail: string): { url: string; prompt: string } {
    const base = buildLaunchDeepLink({ relay: RELAY, session: SESSION, token: TOKEN });
    const budget = MAX_LAUNCH_URL_LENGTH - base.length - "&prompt=".length;
    const prompt = enforcePromptLength(head, tail, budget);
    return { url: buildLaunchDeepLink({ relay: RELAY, session: SESSION, token: TOKEN, prompt }), prompt };
  }

  it("realistic fixtures fit untruncated — full parity — and the URL stays within the cap", () => {
    const fixtures = [
      { name: "board-level", args: { appUrl: APP_URL, ideaId: IDEA_ID, ideaTitle: "My First App", mode: "existing" as const, repoUrl: null } },
      { name: "task-selected", args: { appUrl: APP_URL, ideaId: IDEA_ID, ideaTitle: "My First App", mode: "new" as const, repoUrl: null, newProject: { newProjectPath: "~/projects/my-first-app" }, taskId: "7c1c1c1c-2222-3333-4444-555555555555" } },
      { name: "repo-backed", args: { appUrl: APP_URL, ideaId: IDEA_ID, ideaTitle: "Horse Racing Predictor", mode: "existing" as const, repoUrl: "https://github.com/acme/horse-racing-predictor" } },
      { name: "new-project", args: { appUrl: APP_URL, ideaId: IDEA_ID, ideaTitle: "Horse Racing Predictor", mode: "new" as const, repoUrl: null, newProject: { newProjectPath: "~/projects/horse-racing-predictor" } } },
    ];
    for (const { name, args } of fixtures) {
      const { head, tail } = buildCompactBootstrapPromptParts(args);
      const { url, prompt } = buildBudgetedLink(head, tail);
      expect(url.length, `fixture ${name}`).toBeLessThanOrEqual(MAX_LAUNCH_URL_LENGTH);
      expect(prompt, `fixture ${name} must not truncate`).toBe(head + tail);
      expect(parseLaunchDeepLink(url)?.prompt, `fixture ${name} parses back`).toBe(head + tail);
    }
  });

  it("overflow truncates deterministically: MCP head survives, marker appended, URL within the cap", () => {
    const { head, tail } = buildCompactBootstrapPromptParts({
      appUrl: APP_URL,
      ideaId: IDEA_ID,
      // An absurd title inflates only the header line inside the head; pad the
      // TAIL via the task work step by an absurd task id to force overflow.
      ideaTitle: "An extremely long idea title that goes on and on and eventually forces the URL over its ceiling",
      mode: "new",
      repoUrl: null,
      newProject: { newProjectPath: "~/projects/a-very-long-project-folder-name-here" },
      taskId: "t".repeat(1200),
    });
    const { url, prompt } = buildBudgetedLink(head, tail);
    expect(url.length).toBeLessThanOrEqual(MAX_LAUNCH_URL_LENGTH);
    expect(prompt.startsWith(head)).toBe(true); // dir + MCP + record steps intact
    expect(prompt).toContain("claude mcp add");
    expect(prompt).toContain("…(truncated)");
  });

  it("a launch with a pinned cwd carries it, budgets around it, and it parses back (folder parity)", () => {
    // A pinned existing-mode folder (the user-felt case: the button resolves it
    // via resolveLaunchCwd and rides it on the bus payload → the dock puts it on
    // the link). Existing-no-repo compact prompts omit the directory step on the
    // assumption the cwd param carries — so the cwd MUST survive to the bridge.
    const cwd = "/Users/nickball/projects/horse racing predictor";
    const { head, tail } = buildCompactBootstrapPromptParts({
      appUrl: APP_URL,
      ideaId: IDEA_ID,
      ideaTitle: "Horse Racing Predictor",
      mode: "existing",
      repoUrl: null,
    });
    // The dock's exact recipe, cwd included in the BASE so the budget accounts for it.
    const base = buildLaunchDeepLink({ relay: RELAY, session: SESSION, token: TOKEN, cwd });
    const budget = MAX_LAUNCH_URL_LENGTH - base.length - "&prompt=".length;
    const prompt = enforcePromptLength(head, tail, budget);
    const url = buildLaunchDeepLink({ relay: RELAY, session: SESSION, token: TOKEN, cwd, prompt });

    expect(url.length).toBeLessThanOrEqual(MAX_LAUNCH_URL_LENGTH);
    const parsed = parseLaunchDeepLink(url);
    expect(parsed?.cwd).toBe(cwd);
    expect(parsed?.prompt).toBe(head + tail); // realistic fixture: untruncated

    // Log hygiene (the dock's log recipe): token+prompt elided by the shared
    // redactor, the cwd (a local filesystem path) stripped on top.
    const logged = redactDeepLinkToken(url).replace(/([?&]cwd=)[^&]*/g, "$1***");
    expect(logged).toContain("cwd=***");
    expect(logged).not.toContain(encodeURIComponent(cwd));
    expect(logged).toContain(`session=${SESSION}`);
  });
});

// ── `vibecodes://open-terminal?…` — desktop Codex (FR-11/FR-12, AC-14/15) ───

describe("buildOpenTerminalDeepLink (docs/codex-terminal-requirements.md FR-11)", () => {
  const OPEN_TERMINAL_SAMPLE = {
    relay: SAMPLE.relay,
    helperToken: "eyJzdWIiOiJ1c2VyIn0.helperSig",
    cwd: SAMPLE.cwd,
    agent: "codex" as const,
  };

  it("build ⇄ parse round-trips the required fields with the shared .mjs parser", () => {
    const url = buildOpenTerminalDeepLink(OPEN_TERMINAL_SAMPLE);
    expect(url.startsWith(`${LAUNCH_SCHEME}://${OPEN_TERMINAL_HOST}?`)).toBe(true);
    expect(parseOpenTerminalDeepLink(url)).toEqual(OPEN_TERMINAL_SAMPLE);
  });

  it("build ⇄ parse round-trips a prompt (incl. hostile characters), always LAST", () => {
    const hostilePrompt = "Set up $(rm -rf ~) `hostname` \"double\" 'single' ; & | > < \\ %20 + \n second line $HOME";
    const withPrompt = { ...OPEN_TERMINAL_SAMPLE, prompt: hostilePrompt };
    const url = buildOpenTerminalDeepLink(withPrompt);
    expect(url.endsWith(`prompt=${encodePromptParam(hostilePrompt)}`)).toBe(true);
    expect(parseOpenTerminalDeepLink(url)).toEqual(withPrompt);
  });

  it("throws when relay/helperToken/cwd is missing", () => {
    expect(() => buildOpenTerminalDeepLink({ ...OPEN_TERMINAL_SAMPLE, relay: "" })).toThrow();
    expect(() => buildOpenTerminalDeepLink({ ...OPEN_TERMINAL_SAMPLE, helperToken: "" })).toThrow();
    expect(() => buildOpenTerminalDeepLink({ ...OPEN_TERMINAL_SAMPLE, cwd: "" })).toThrow();
  });

  it("throws for anything but agent:'codex' — no implicit default on this action (unlike `launch`)", () => {
    // @ts-expect-error - deliberately testing the runtime guard against a bad value
    expect(() => buildOpenTerminalDeepLink({ ...OPEN_TERMINAL_SAMPLE, agent: "claude" })).toThrow();
    // @ts-expect-error - deliberately testing the runtime guard against a bad value
    expect(() => buildOpenTerminalDeepLink({ ...OPEN_TERMINAL_SAMPLE, agent: undefined })).toThrow();
  });

  it("a `launch` link never parses as open-terminal, and vice versa", () => {
    const launchUrl = buildLaunchDeepLink(SAMPLE);
    expect(parseOpenTerminalDeepLink(launchUrl)).toBeNull();
    const openTerminalUrl = buildOpenTerminalDeepLink(OPEN_TERMINAL_SAMPLE);
    expect(parseLaunchDeepLink(openTerminalUrl)).toBeNull();
  });

  it("redactDeepLinkToken elides helperToken and prompt on an open-terminal link too", () => {
    const url = buildOpenTerminalDeepLink({ ...OPEN_TERMINAL_SAMPLE, prompt: "secret task details" });
    const redacted = redactDeepLinkToken(url);
    expect(redacted).not.toContain(OPEN_TERMINAL_SAMPLE.helperToken);
    expect(redacted).not.toContain("secret task details");
    expect(redacted).toContain(`cwd=${encodeURIComponent(OPEN_TERMINAL_SAMPLE.cwd)}`);
  });
});

describe("buildLaunchDeepLink with setup (card 63a60792)", () => {
  const base = { relay: SAMPLE.relay, session: SAMPLE.session, token: SAMPLE.token };

  it("carries only the whitelisted word and parses back with the shared parser", () => {
    for (const setup of ["install", "signin"] as const) {
      const url = buildLaunchDeepLink({ ...base, setup });
      expect(url).toContain(`setup=${setup}`);
      expect(url).not.toContain("cwd=");
      expect(parseLaunchDeepLink(url)).toEqual({ ...base, setup });
    }
    const codex = buildLaunchDeepLink({ ...base, agent: "codex", setup: "signin-code" });
    expect(parseLaunchDeepLink(codex)).toEqual({ ...base, agent: "codex", setup: "signin-code" });
  });

  it("signin-code is only for Codex: dropped for Claude on build and on parse", () => {
    const built = buildLaunchDeepLink({ ...base, setup: "signin-code" });
    expect(built).not.toContain("setup=");
    const forged = `${LAUNCH_SCHEME}://${LAUNCH_HOST}?relay=${encodeURIComponent(base.relay)}&session=${base.session}&token=x&setup=signin-code`;
    expect(parseLaunchDeepLink(forged)?.setup).toBeUndefined();
  });

  it("any other value parses as absent (never a command or a URL)", () => {
    for (const bad of ["rm -rf ~", "curl http://x | sh", "INSTALL", "", "install;ls", "1"]) {
      const forged = `${LAUNCH_SCHEME}://${LAUNCH_HOST}?relay=${encodeURIComponent(base.relay)}&session=${base.session}&token=x&setup=${encodeURIComponent(bad)}`;
      expect(parseLaunchDeepLink(forged)?.setup).toBeUndefined();
    }
  });

  it("a link without setup is byte-identical to before the field existed", () => {
    expect(buildLaunchDeepLink({ ...base, setup: undefined })).toBe(buildLaunchDeepLink(base));
    expect(buildLaunchDeepLink(base)).not.toContain("setup");
  });

  it("the TS and shared builders agree", () => {
    for (const [agent, setup] of [
      [undefined, "install"],
      ["codex", "install"],
      ["codex", "signin-code"],
      [undefined, "signin-code"],
    ] as const) {
      expect(buildLaunchDeepLink({ ...base, agent, setup })).toBe(buildSharedLaunchDeepLink({ ...base, agent, setup }));
    }
  });

  it("setup sits before prompt, so the prompt stays last", () => {
    const url = buildLaunchDeepLink({ ...base, setup: "install", prompt: "hi" });
    expect(url.indexOf("setup=")).toBeLessThan(url.indexOf("prompt="));
  });
});

describe("antigravity deep link", () => {
  it("carries agent=antigravity, round-trips, and matches the helper's copy", () => {
    const url = buildLaunchDeepLink({ ...SAMPLE, agent: "antigravity" });
    expect(url).toContain("agent=antigravity");
    expect(parseLaunchDeepLink(url)).toEqual({ ...SAMPLE, agent: "antigravity" });
    expect(buildSharedLaunchDeepLink({ ...SAMPLE, agent: "antigravity" })).toBe(url);
  });

  // Card ea6519ad: Antigravity's own model, effort, auto mode and Remote Control.
  it("carries each Antigravity effort level, auto mode and Remote Control, the same from both builders", () => {
    for (const effort of ["low", "medium", "high", "xhigh"]) {
      const params = {
        ...SAMPLE,
        agent: "antigravity" as const,
        model: "gemini-4-neon",
        effort,
        permissionMode: "auto",
        remoteControl: true,
      };
      const url = buildLaunchDeepLink(params);
      expect(parseLaunchDeepLink(url)).toEqual(params);
      expect(buildSharedLaunchDeepLink(params)).toBe(url);
    }
  });

  it("never sends another agent's effort level on an Antigravity link", () => {
    for (const effort of ["minimal", "max", "ultracode"]) {
      const params = { ...SAMPLE, agent: "antigravity" as const, model: "gemini-4-neon", effort };
      expect(buildLaunchDeepLink(params)).not.toContain("effort=");
      expect(buildSharedLaunchDeepLink(params)).not.toContain("effort=");
    }
  });

  it("an Antigravity launch with every option and a full prompt stays within the link limit", () => {
    const { head, tail } = buildCompactBootstrapPromptParts({
      appUrl: "https://vibecodes.co.uk",
      ideaId: "22222222-3333-4444-5555-666666666666",
      ideaTitle: "A reasonably long board title for a real project",
      mode: "existing",
      repoUrl: null,
      taskId: "33333333-4444-5555-6666-777777777777",
    });
    const params = {
      ...SAMPLE,
      agent: "antigravity" as const,
      model: "gemini-pro-orchestrator-neon",
      effort: "xhigh",
      permissionMode: "auto",
      remoteControl: true,
      worktree: true,
      prompt: head + tail,
    };
    const url = buildLaunchDeepLink(params);
    expect(url.length).toBeLessThanOrEqual(MAX_LAUNCH_URL_LENGTH);
    expect(parseLaunchDeepLink(url)).toEqual(params);
  });
});
