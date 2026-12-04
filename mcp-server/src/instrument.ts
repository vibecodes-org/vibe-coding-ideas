import type { McpContext } from "./context";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMcpServer = { registerTool: (...args: any[]) => any };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ServerExtra = { http?: { authInfo?: any; [key: string]: any }; [key: string]: any };

export interface ToolLogEntry {
  tool_name: string;
  user_id: string;
  owner_user_id: string | null;
  duration_ms: number;
  is_error: boolean;
  mode: "stdio" | "remote";
  idea_id: string | null;
  bot_id: string | null;
  session_id: string | null;
  task_id: string | null;
  task_number: number | null;
  step_id: string | null;
}

type LogFn = (entry: ToolLogEntry) => void;

/**
 * Optional callback to mark a user's first MCP connection.
 * Called with the owner user ID (the real human, not the bot identity)
 * after each successful tool call. Implementations should be idempotent
 * (only set mcp_connected_at when it's currently NULL).
 */
type McpConnectFn = (ownerUserId: string) => void;

/**
 * Extract idea_id from tool arguments if present.
 * Most VibeCodes MCP tools accept idea_id as a parameter.
 */
function extractIdeaId(args: Record<string, unknown>): string | null {
  const id = args.idea_id;
  if (typeof id === "string" && id.length > 0) return id;
  return null;
}

/**
 * Extract the agent this call explicitly names, if any.
 *
 * Deliberately separate from ctx.userId: that only carries a bot id when the
 * client called set_agent_identity, which the subagent protocol tells clients
 * not to do — so it cannot attribute a subagent's work to a persona. Tools like
 * get_agent_skill_content and get_agent_prompt take agent_id directly, which
 * survives that protocol change and lets us ask whether an agent actually
 * loaded the skill it was pointed at.
 */
function extractAgentId(args: Record<string, unknown>): string | null {
  const id = args.agent_id ?? args.bot_id;
  if (typeof id === "string" && id.length > 0) return id;
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD_NUMBER_RE = /^#?(\d{1,9})$/;

/**
 * Extract which card (and workflow step) a call is about, for per-card
 * staleness checks. task_id may be a uuid or a per-board number ("#42" / "42");
 * a number is stored as task_number and resolved to the card by a database
 * trigger. Anything unrecognised gives nulls. Never throws.
 */
export function extractCardRef(args: Record<string, unknown> | null | undefined): {
  task_id: string | null;
  task_number: number | null;
  step_id: string | null;
} {
  const out = { task_id: null as string | null, task_number: null as number | null, step_id: null as string | null };
  try {
    const t = args?.task_id;
    if (typeof t === "string") {
      const trimmed = t.trim();
      if (UUID_RE.test(trimmed)) out.task_id = trimmed.toLowerCase();
      else {
        const m = CARD_NUMBER_RE.exec(trimmed);
        if (m) out.task_number = parseInt(m[1], 10);
      }
    } else if (typeof t === "number" && Number.isInteger(t) && t > 0 && t < 1_000_000_000) {
      out.task_number = t;
    }
    const s = args?.step_id;
    if (typeof s === "string" && UUID_RE.test(s.trim())) out.step_id = s.trim().toLowerCase();
  } catch {
    // never let logging break tool execution
  }
  return out;
}

/**
 * Wraps an MCP server to instrument all tool calls with timing and logging.
 * The wrapper intercepts `server.registerTool()` registrations and wraps each handler
 * to measure duration, capture success/failure, and fire-and-forget log entries.
 *
 * @param server The MCP server to wrap
 * @param getContext Function to get the current McpContext (for user identity)
 * @param logFn Fire-and-forget logging function
 * @param mode "stdio" or "remote"
 * @param mcpConnectFn Optional callback to mark first MCP connection for the owner user
 */
export function instrumentServer(
  server: AnyMcpServer,
  getContext: (extra: ServerExtra) => McpContext | Promise<McpContext>,
  logFn: LogFn,
  mode: "stdio" | "remote",
  mcpConnectFn?: McpConnectFn
): AnyMcpServer {
  const originalRegisterTool = server.registerTool.bind(server);

  return {
    ...server,
    registerTool: (
      name: string,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ...rest: any[]
    ) => {
      // server.registerTool(name, config, handler): wrap the last argument (the handler)
      const handler = rest[rest.length - 1] as (
        args: Record<string, unknown>,
        extra: ServerExtra
      ) => Promise<unknown>;

      const wrappedHandler = async (
        args: Record<string, unknown>,
        extra: ServerExtra
      ) => {
        const start = Date.now();
        let ctx: McpContext | null = null;

        try {
          // Get context for identity — but don't fail if context resolution fails
          try {
            ctx = await getContext(extra);
          } catch {
            // Context resolution failed — still execute the tool
          }

          const result = await handler(args, extra);
          const durationMs = Date.now() - start;

          // Fire-and-forget log
          if (ctx) {
            try {
              logFn({
                tool_name: name,
                user_id: ctx.userId,
                owner_user_id: ctx.ownerUserId ?? null,
                duration_ms: durationMs,
                is_error: !!(result && typeof result === "object" && "isError" in result && result.isError),
                mode,
                idea_id: extractIdeaId(args),
                bot_id: extractAgentId(args),
                session_id: ctx.sessionId ?? null,
                ...extractCardRef(args),
              });
            } catch {
              // Never let logging break tool execution
            }

            // Fire-and-forget: mark first MCP connection for the owner user
            if (mcpConnectFn) {
              const ownerId = ctx.ownerUserId ?? ctx.userId;
              try {
                mcpConnectFn(ownerId);
              } catch {
                // Never let connection tracking break tool execution
              }
            }
          }

          return result;
        } catch (e) {
          const durationMs = Date.now() - start;

          if (ctx) {
            try {
              logFn({
                tool_name: name,
                user_id: ctx.userId,
                owner_user_id: ctx.ownerUserId ?? null,
                duration_ms: durationMs,
                is_error: true,
                mode,
                idea_id: extractIdeaId(args),
                bot_id: extractAgentId(args),
                session_id: ctx.sessionId ?? null,
                ...extractCardRef(args),
              });
            } catch {
              // Never let logging break tool execution
            }
          }

          throw e;
        }
      };

      // Replace the handler (last arg) with the wrapped version
      const newRest = [...rest];
      newRest[newRest.length - 1] = wrappedHandler;
      return originalRegisterTool(name, ...newRest);
    },
  };
}
