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
}
