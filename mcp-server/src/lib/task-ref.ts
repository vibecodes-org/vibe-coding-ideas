import { z } from "zod";
import { parseCardNumber } from "../../../src/lib/card-number";
import type { McpContext } from "../context";

/**
 * A card reference: the card's long id, or its short number on the board
 * ("#42" or "42"). A number needs the board's idea_id.
 */
const REF_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|#?\d{1,9})$/i;

export const TASK_REF_HELP =
  'The card\'s id, or its number on this board like "#42" (a number needs idea_id)';

export function taskRefField(description?: string) {
  const text = description ? `${description}. ${TASK_REF_HELP}` : TASK_REF_HELP;
  return z
    .string()
    .trim()
    .regex(REF_RE, 'Must be a card id or a card number like "#42"')
    .describe(text);
}

const REF_KEYS = ["task_id", "before_task_id", "after_task_id"] as const;

/**
 * Replace any card numbers in task_id / before_task_id / after_task_id with
 * the cards' long ids, looked up on the board named by idea_id under the
 * caller's own access. Long ids pass through with no database call.
 */
export async function resolveTaskRefs<
  T extends {
    idea_id?: string;
    task_id?: string;
    before_task_id?: string;
    after_task_id?: string;
  },
>(
  ctx: McpContext,
  params: T
): Promise<T> {
  const out: Record<string, unknown> = { ...params };
  for (const key of REF_KEYS) {
    const value = out[key];
    if (typeof value !== "string") continue;
    const n = parseCardNumber(value);
    if (n === null) continue;
    if (!params.idea_id) {
      throw new Error(
        "A card number like #42 needs idea_id (the board). Pass idea_id, or use the card's full id."
      );
    }
    const { data, error } = await ctx.supabase
      .from("board_tasks")
      .select("id")
      .eq("idea_id", params.idea_id)
      .eq("task_number", n)
      .maybeSingle();
    if (error) throw new Error(`Failed to look up card #${n}: ${error.message}`);
    if (!data) throw new Error(`No card #${n} on this board.`);
    out[key] = (data as { id: string }).id;
  }
  return out as T;
}
