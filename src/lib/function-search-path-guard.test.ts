// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Regression guard for board card 8f197bc6 (#712). Migration 00217 pinned
 * `search_path = public` on 29 legacy functions. A later
 * `CREATE OR REPLACE FUNCTION` without `SET search_path` silently drops that
 * pin, so every function created or replaced from 00217 onwards must carry it.
 */

const MIGRATIONS_DIR = path.join(__dirname, "../../supabase/migrations");
const FIRST_GUARDED = 217;
const PIN_FILE = "00217_pin_search_path_legacy_functions.sql";

const PINNED_29 = [
  "get_public_stats()",
  "handle_new_user()",
  "handle_user_updated()",
  "is_idea_team_member(uuid, uuid)",
  "notify_on_collaborator()",
  "notify_on_comment()",
  "notify_on_discussion_reply()",
  "notify_on_new_discussion()",
  "notify_on_vote()",
  "send_notification_email()",
  "update_attachment_count()",
  "update_comment_count()",
  "update_discussion_attachment_count()",
  "update_discussion_reply_count()",
  "update_discussion_upvotes()",
  "update_idea_attachment_count()",
  "update_idea_collaborator_count()",
  "update_idea_comment_count()",
  "update_idea_discussion_count()",
  "update_idea_upvotes()",
  "initialize_board_columns(uuid, jsonb)",
  "is_idea_public(uuid)",
  "set_default_notification_preferences()",
  "update_bot_profiles_updated_at()",
  "update_featured_teams_updated_at()",
  "update_step_comment_updated_at()",
  "update_updated_at()",
  "update_workflow_step_updated_at()",
  "update_workflow_template_updated_at()",
];

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "");
}

/** Functions created in `sql` that lack a SET search_path option. */
function unpinnedFunctions(sql: string): string[] {
  const text = stripComments(sql);
  const bad: string[] = [];
  const header = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w."]+)\s*\(/gi;
  for (const m of text.matchAll(header)) {
    const rest = text.slice(m.index);
    const open = rest.match(/(\$[A-Za-z_]*\$)/);
    let before = rest;
    let after = "";
    if (open && open.index !== undefined) {
      const tag = open[1];
      const bodyStart = open.index + tag.length;
      const close = rest.indexOf(tag, bodyStart);
      before = rest.slice(0, open.index);
      if (close !== -1) {
        const tail = rest.slice(close + tag.length);
        const semi = tail.indexOf(";");
        after = semi === -1 ? tail : tail.slice(0, semi);
      }
    }
    if (!/SET\s+search_path/i.test(before) && !/SET\s+search_path/i.test(after)) {
      bad.push(m[1].replace(/"/g, "").replace(/^public\./i, ""));
    }
  }
  return bad;
}

describe("function search_path guard (card 8f197bc6)", () => {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{5}_.*\.sql$/.test(f))
    .sort();

  it("self-test: detects pinned and unpinned definitions", () => {
    const setBefore = `CREATE OR REPLACE FUNCTION public.a() RETURNS int LANGUAGE sql SET search_path = public AS $$ SELECT 1 $$;`;
    const setAfter = `CREATE FUNCTION public.b() RETURNS int AS $f$ SELECT 1 $f$ LANGUAGE sql SET search_path = public;`;
    const missing = `CREATE OR REPLACE FUNCTION public.c() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;`;
    const commented = `-- SET search_path = public\n${missing}`;
    expect(unpinnedFunctions(setBefore)).toEqual([]);
    expect(unpinnedFunctions(setAfter)).toEqual([]);
    expect(unpinnedFunctions(missing)).toEqual(["c"]);
    expect(unpinnedFunctions(commented)).toEqual(["c"]);
  });

  it("every function created from 00217 onwards pins search_path", () => {
    const guarded = files.filter((f) => parseInt(f.slice(0, 5), 10) >= FIRST_GUARDED);
    expect(guarded).toContain(PIN_FILE);
    const failures: string[] = [];
    for (const f of guarded) {
      const sql = readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
      for (const name of unpinnedFunctions(sql)) {
        const note = PINNED_29.some((p) => p.startsWith(`${name}(`))
          ? " (this is one of the 29 pinned by 00217; replacing it without SET search_path drops the pin)"
          : "";
        failures.push(`${f}: function ${name} has no SET search_path${note}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("00217 pins exactly the 29 listed signatures", () => {
    const sql = stripComments(readFileSync(path.join(MIGRATIONS_DIR, PIN_FILE), "utf8"));
    const found = [
      ...sql.matchAll(/ALTER\s+FUNCTION\s+public\.(\w+)\(([^)]*)\)\s+SET\s+search_path\s*=\s*public\s*;/gi),
    ].map((m) => `${m[1]}(${m[2].replace(/\s+/g, " ").trim()})`);
    expect([...found].sort()).toEqual([...PINNED_29].sort());
    expect(found).toHaveLength(29);
  });
});
