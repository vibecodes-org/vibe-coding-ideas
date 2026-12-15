export type SessionTool = "claude" | "codex" | "antigravity";

export const SESSION_TOOL_NAMES: Record<SessionTool, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
};

export function parseSessionTool(v: unknown): SessionTool | null {
  return v === "claude" || v === "codex" || v === "antigravity" ? v : null;
}

export function firstName(fullName: string | null | undefined): string | null {
  const w = (fullName ?? "").trim().split(/\s+/)[0];
  return w ? w : null;
}

export interface SessionLabelOptions {
  tool: SessionTool | null;
  ownerName: string | null | undefined;
  // Stage 2 can add a Mac or tab name here without changing callers.
}

/** "Claude · Nick's session". With no proven tool it is just the owner's name, as before. */
export function sessionLabel({ tool, ownerName }: SessionLabelOptions): string {
  const first = firstName(ownerName);
  if (!tool) return first ? (ownerName ?? "").trim() : "AI session";
  const name = SESSION_TOOL_NAMES[tool];
  if (!first) return `${name} · AI session`;
  const possessive = /s$/i.test(first) ? `${first}'` : `${first}'s`;
  return `${name} · ${possessive} session`;
}
