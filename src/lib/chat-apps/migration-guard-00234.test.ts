import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Text-level guard for 00234 (the Telegram /team picker). The real-schema run is still owed.
const sql = readFileSync(join(process.cwd(), "supabase/migrations/00234_chat_app_inbound_team_picker.sql"), "utf8");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("00234 migration", () => {
  it("keeps every old state and adds the two new ones", () => {
    for (const s of ["received", "awaiting_project", "picking", "awaiting_words", "posted", "refused", "cancelled"]) expect(code).toContain(`'${s}'`);
    expect(code).toContain("DROP CONSTRAINT chat_app_inbound_state_check");
  });
  it("only adds: two nullable columns and one partial index, nothing dropped but the state check", () => {
    expect(code).toMatch(/ADD COLUMN chosen_sid text,/);
    expect(code).toMatch(/ADD COLUMN mention text;/);
    expect(code).not.toMatch(/NOT NULL/);
    expect(code).toMatch(/WHERE state = 'awaiting_words'/);
    expect(code.match(/DROP /g)).toHaveLength(1);
  });
});
