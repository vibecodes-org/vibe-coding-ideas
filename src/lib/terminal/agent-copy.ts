// Codex support (docs/codex-terminal-ux-design.html §1/§4/§10, implementation
// slice 2) — pure copy/label helpers shared by every surface that shows or
// picks an agent (chooser picker, Ready panel, task-launch dialog, tab strip,
// session header, My-sessions rows, pop-out title). Framework-agnostic and
// dependency-free (mirrors agent-launch.ts's own posture) so it's usable from
// any component and unit-testable without React.

import { type LaunchAgent } from "./agent-launch";

/** Design §10 copy sheet: picker.options. */
export const AGENT_LABEL: Record<LaunchAgent, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
};

/** The agent badge's hover text in the session header and the pop-out. */
export function agentSessionTitle(agent: LaunchAgent): string {
  const who = { claude: "Claude Code", codex: "Codex (OpenAI)", antigravity: "Antigravity (Google)" }[agent];
  const model = agent === "claude" ? "The model follows" : "The model and reasoning effort follow";
  return `This session runs ${who}. ${model} your Model Tiers for each workflow step; permissions are ${AGENT_LABEL[agent]}'s own settings.`;
}

/** Design §1a annotation 4 — shown only the first 3 times Codex is selected in this browser. */
export const CODEX_SIGNIN_HINT =
  "Codex signs in with your own ChatGPT account on this Mac — nothing to set up here.";

/** Design §5/§8: the honest "most recent conversation" resume copy, agent-named. */
export function resumeConfirmLine(agent: LaunchAgent, folder: string): string {
  if (agent === "antigravity") {
    return `Starts a new terminal that picks up your most recent Antigravity conversation in ${folder}.`;
  }
  return agent === "codex"
    ? `Starts a new terminal that picks up your most recent Codex conversation in ${folder}.`
    : `Starts a new terminal that picks up the most recent conversation in ${folder}.`;
}

/** Design §10: taskMenu.dedupeToast / desktop.pathTooLong — agent-named refusal copy. */
export function agentDedupeToast(agent: LaunchAgent): string {
  return `This task already has a ${AGENT_LABEL[agent]} terminal — switched to it.`;
}

/**
 * Card ff010f12: the note under the "Run it with" switch for running sessions
 * the picked agent hides. Returned in parts so the middle can be a button.
 */
export function hiddenRunningLine(
  agent: LaunchAgent,
  count: number,
): { before: string; link: string; after: string } {
  const one = count === 1;
  return {
    before: `${count} ${AGENT_LABEL[agent]} ${one ? "session" : "sessions"} running — `,
    link: `switch to ${AGENT_LABEL[agent]}`,
    after: one ? " to see it." : " to see them.",
  };
}
