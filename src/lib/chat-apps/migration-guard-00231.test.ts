import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Text-level guard for 00231 (replies and hand-overs to sessions). The database proof is
// e2e/chat-apps/team-chat-handovers.spec.ts, run by CI on a throwaway local stack.
const sql = readFileSync(join(process.cwd(), "supabase/migrations/00231_team_chat_handovers.sql"), "utf8");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const callable = ["claim_team_chat_handover", "finish_team_chat_handover", "choose_team_chat_handover", "sweep_team_chat_handovers"];

describe("00231 migration", () => {
  it("choosing for a plain Telegram message still only takes the owner's own live session of a real tool on that project, and records its tool", () => {
    const fn = code.slice(code.indexOf("FUNCTION public.choose_team_chat_handover"), code.indexOf("FUNCTION public.sweep_team_chat_handovers"));
    expect(fn).toContain("any_tool boolean".slice(0, 0) + "(v_h.any_tool OR s.agent = v_h.tool)");
    expect(fn).toContain("s.user_id = p_owner");
    expect(fn).toContain("s.idea_id = v_h.idea_id");
    expect(fn).toContain("s.agent IN ('claude', 'codex', 'antigravity')");
    expect(fn).toMatch(/tool = \(SELECT s\.agent FROM terminal_sessions s WHERE s\.sid = p_sid AND s\.user_id = p_owner\)/);
    expect(code).toContain("any_tool boolean NOT NULL DEFAULT false");
  });
  it("the hand-over table can only be read by its owner, from a browser", () => {
    expect(code).toContain("ALTER TABLE public.team_chat_handovers ENABLE ROW LEVEL SECURITY");
    expect(code).toMatch(/REVOKE ALL ON public\.team_chat_handovers FROM PUBLIC, anon, authenticated/);
    expect(code).toMatch(/GRANT SELECT ON public\.team_chat_handovers TO authenticated/);
    expect(code).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*team_chat_handovers/i);
    const policies = [...code.matchAll(/CREATE POLICY[^;]*;/g)].map((m) => m[0]);
    expect(policies).toHaveLength(1);
    expect(policies[0]).toMatch(/FOR SELECT/);
    expect(policies[0]).toMatch(/owner_id = auth\.uid\(\)/);
  });
  it("publishes only the hand-over table", () => {
    expect([...code.matchAll(/ADD TABLE public\.(\w+)/g)].map((m) => m[1])).toEqual(["team_chat_handovers"]);
  });
  it.each(callable)("%s: security definer, pinned search path, only the server may run it", (name) => {
    const body = code.slice(code.indexOf(`FUNCTION public.${name}(`));
    const head = body.slice(0, body.indexOf("$$"));
    expect(head).toContain("SECURITY DEFINER");
    expect(head).toContain("SET search_path");
    expect(code).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\([^)]*\\) FROM PUBLIC, anon, authenticated`));
    expect(code).not.toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}[^;]*(anon|authenticated|PUBLIC)`));
  });
  it("no trigger passes a message on: routing lives in server code only", () => {
    const triggers = [...code.matchAll(/CREATE TRIGGER (\w+)/g)].map((m) => m[1]);
    expect(triggers).toEqual(["team_chat_cancel_handovers_on_delete"]);
  });
  it("a reply can only point at a message of the same project", () => {
    expect(code).toMatch(/FOREIGN KEY \(reply_to_message_id, idea_id\)/);
  });
  it("a message has at most one hand-over per tool", () => {
    expect(code).toContain("UNIQUE (message_id, tool)");
  });
});
