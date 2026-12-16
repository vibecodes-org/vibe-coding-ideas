import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Text-level guard for 00230 (names, own sessions, Telegram switches). The database proof is
// e2e/chat-apps/chat-apps-private.spec.ts, run by CI on a throwaway local stack.
const sql = readFileSync(join(process.cwd(), "supabase/migrations/00230_team_chat_session_names.sql"), "utf8");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

const tables = [...code.matchAll(/CREATE TABLE public\.(\w+)/g)].map((m) => m[1]);
const functions = [...code.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(([^)]*)\)/g)].map((m) => m[1]);

describe("00230 migration", () => {
  it("creates the two private tables", () => {
    expect(tables.sort()).toEqual(["chat_app_setups", "team_chat_message_sessions"]);
  });
  it.each(tables)("%s: row rules on, rights revoked, no policy, not published", (t) => {
    expect(code).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);
    expect(code).toMatch(new RegExp(`REVOKE ALL ON public\\.${t} FROM PUBLIC, anon, authenticated`));
    expect(code).not.toMatch(new RegExp(`CREATE POLICY[^;]*${t}`, "i"));
  });
  it("never publishes a table", () => {
    expect(code).not.toMatch(/supabase_realtime/);
  });
  it.each(functions)("%s: pinned search path and execute revoked", (name) => {
    const body = code.slice(code.indexOf(`FUNCTION public.${name}(`));
    expect(body.slice(0, body.indexOf("$$")).includes("SET search_path")).toBe(true);
    expect(code).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\([^)]*\\) FROM PUBLIC, anon, authenticated`));
    expect(code).not.toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}[^;]*(anon|authenticated|PUBLIC)`));
  });
  it("stores no session id on the messages table, and signed-in users cannot set session_tool", () => {
    expect(code).toMatch(/ADD COLUMN session_tool text/);
    expect(code).not.toMatch(/ALTER TABLE public\.team_chat_messages[^;]*\bsid\b/);
    expect(code).toMatch(/AND session_tool IS NULL/);
  });
  it("the connect function has no catch-all, so a failed switch undoes the connection", () => {
    const start = code.indexOf("FUNCTION public.consume_chat_app_code(");
    const body = code.slice(start, code.indexOf("$$;", code.indexOf("$$", start) + 2));
    expect(body).not.toMatch(/EXCEPTION WHEN OTHERS/);
  });
  it("the new-project triggers swallow their own errors", () => {
    for (const fn of ["chat_app_mute_new_project_idea", "chat_app_mute_new_project_collab"]) {
      const body = code.slice(code.indexOf(`FUNCTION public.${fn}(`));
      expect(body.slice(0, body.indexOf("$$;", body.indexOf("$$") + 2))).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/);
    }
  });
  it("what a person sends themselves (website or Telegram) is never copied back to their own Telegram; only their AI session's posts are", () => {
    expect(code).toContain("(l.user_id <> NEW.author_id OR NEW.posted_via = 'ai_session')");
  });
});
