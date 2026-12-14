import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Reads the migration as text (no database needed) and checks the locks that keep chat-app data
// private. The real-database proof (signed-in and signed-out callers refused, a broken trigger
// still saving the chat message) is e2e/chat-apps/chat-apps-private.spec.ts, run by CI.
const sql = readFileSync(join(process.cwd(), "supabase/migrations/00229_chat_apps.sql"), "utf8");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

const tables = [...code.matchAll(/CREATE TABLE public\.(\w+)/g)].map((m) => m[1]);
const functions = [...code.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(([^)]*)\)/g)].map((m) => ({ name: m[1], args: m[2] }));

describe("chat apps migration", () => {
  it("creates the six private tables", () => {
    expect(tables.sort()).toEqual(["chat_app_connect_codes", "chat_app_deliveries", "chat_app_inbound", "chat_app_links", "chat_app_mutes", "chat_app_state"]);
  });
  it.each(tables)("%s: row rules on, all rights revoked from public roles, no policy", (t) => {
    expect(code).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);
    expect(code).toMatch(new RegExp(`REVOKE ALL ON public\\.${t} FROM PUBLIC, anon, authenticated`));
    expect(code).not.toMatch(new RegExp(`CREATE POLICY[^;]*${t}`, "i"));
  });
  it("never joins the realtime feed and adds nothing to users or platform settings", () => {
    expect(code).not.toMatch(/supabase_realtime/);
    expect(code).not.toMatch(/ALTER TABLE public\.(users|platform_settings)/);
  });
  it.each(functions)("$name: pinned search path and execute revoked from public roles", ({ name }) => {
    const body = code.slice(code.indexOf(`FUNCTION public.${name}(`));
    expect(body.slice(0, body.indexOf("$$")).includes("SET search_path")).toBe(true);
    expect(code).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\([^)]*\\) FROM PUBLIC, anon, authenticated`));
    expect(code).not.toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}[^;]*(anon|authenticated|PUBLIC)`));
  });
  it("both triggers swallow their own errors so the chat message always saves", () => {
    for (const fn of ["enqueue_team_chat_app_posts", "enqueue_team_chat_app_removals"]) {
      const body = code.slice(code.indexOf(`FUNCTION public.${fn}(`));
      const fnBody = body.slice(0, body.indexOf("$$;", body.indexOf("$$") + 2));
      expect(fnBody).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/);
    }
  });
});
