import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../src/types/database";

export interface McpContext {
  supabase: SupabaseClient<Database>;
  userId: string;
  ownerUserId?: string;
  /**
   * Per-connection identifier written to mcp_tool_log.session_id so calls can
   * be grouped by connection. Remote (HTTP) MCP derives it from the caller's
   * JWT; stdio uses a static per-install key. Set by every transport's
   * context builder.
   */
  sessionId?: string;
  /**
   * A server-only client that skips row rules. Set only by server code (never reachable from the
   * browser). Used for the few writes a signed-in user must not make themselves, after the tool
   * has checked the caller. Local stdio already runs on a service role, so it passes that.
   */
  serverSupabase?: SupabaseClient<Database>;
}
