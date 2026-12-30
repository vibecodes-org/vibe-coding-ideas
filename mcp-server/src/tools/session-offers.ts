import { z } from "zod";
import { logger } from "../../../src/lib/logger";
import type { McpContext } from "../context";
import { numberedTitle, pickNextCard, type NextCard } from "./next-card";
import { verifyCallingSession, type CallingSessionRow } from "./session-identity";

// --- "Start the next card" offer (card 7c728159) ---
//
// offer_next_card lets an in-browser session post an offer to its OWN terminal
// tab once a card's whole workflow has finished. It only shows a bar; it never
// starts anything. The session is proven by its own helper
// (its VIBECODES_SESSION value). The next card is chosen here, on the server,
// never taken from the caller. Card titles and the session value are never
// logged.

export const offerNextCardSchema = z.object({
  finished_task_id: z
    .string()
    .uuid()
    .optional()
    .describe("The card whose whole workflow just finished (required unless withdraw is true)"),
  still_working_on: z
    .number()
    .int()
    .min(0)
    .max(20)
    .optional()
    .describe("How many OTHER cards this session is still looking after (default 0). The bar then says the session stays open for them."),
  withdraw: z
    .boolean()
    .optional()
    .describe("true hides this session's offer, for when the user says \"keep going here\". Safe to call when there is none."),
  from_session: z
    .string()
    .max(300)
    .optional()
    .describe("Your own session value: the VIBECODES_SESSION environment variable (run `printenv VIBECODES_SESSION`). Claude Code sessions, and Codex tabs on a recent Mac helper, normally fill this in automatically: leave it out, unless hooks are switched off for the project (disableAllHooks) or the reply asks for it."),
});

export const OFFER_SHOWN_MESSAGE =
  "Shown in your terminal tab. Don't start the next card yourself: wait for the user's click on \"Start in a new tab\". " +
  "If the user says \"keep going here\", call offer_next_card again with withdraw: true, then carry on.";

export const OFFER_SHOWN_NO_NEXT_MESSAGE =
  "Shown in your terminal tab as a \"Close this session\" bar. There is no next card, so don't mention \"Start in a new tab\": there is no such button.";

export async function offerNextCard(ctx: McpContext, params: z.infer<typeof offerNextCardSchema>) {
  // 1. Which session is this (proof of the helper's own key).
  const caller = await verifyCallingSession(ctx, params.from_session);
  if (!caller.ok) return { shown: false, message: caller.message };
  const { owner, sender } = caller;

  // 2. Withdraw: mark this session's offer dismissed (own row only; safe to
  // repeat). It is an update, not a delete: the browser's live feed is
  // filtered by user, and Supabase can't filter delete events, so a delete
  // would never reach the open page.
  if (params.withdraw) {
    const { error } = await ctx.supabase
      .from("terminal_session_offers")
      .update({ status: "dismissed", updated_at: new Date().toISOString() })
      .eq("sid", sender.sid)
      .eq("user_id", owner);
    if (error) {
      logger.error("Session offers: withdraw failed", { error: error.message });
      throw new Error("Couldn't withdraw the offer.");
    }
    return { shown: false, withdrawn: true, message: "The offer is removed. Carry on in this session." };
  }

  if (!params.finished_task_id) {
    return { shown: false, message: "Pass finished_task_id: the card whose whole workflow just finished." };
  }

  // 3. The card must be on this session's own board.
  const { data: task, error: taskError } = await ctx.supabase
    .from("board_tasks")
    .select("id, title, idea_id, task_number")
    .eq("id", params.finished_task_id)
    .maybeSingle();
  if (taskError) throw new Error("Couldn't look up that card.");
  if (!task || task.idea_id !== sender.idea_id) {
    return { shown: false, message: "That card isn't on this session's board, so no offer was made." };
  }

  // 4. Only when the card's whole workflow has finished (its newest run).
  const { data: run, error: runError } = await ctx.supabase
    .from("workflow_runs")
    .select("id, status")
    .eq("task_id", task.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (runError) throw new Error("Couldn't look up the card's workflow.");
  if (!run || run.status !== "completed") {
    return {
      shown: false,
      message: "Only offered when the card's whole workflow has finished. This one hasn't (or has no workflow), so no offer was made.",
    };
  }

  // 5. The next card is the server's choice (To Do, then Backlog).
  const next = await pickNextCard(ctx, task.idea_id, task.id);

  // 6. One offer per session: a second replaces the first.
  const { error: upsertError } = await saveOffer(ctx, owner, sender, task, next, params.still_working_on ?? 0);
  if (upsertError) {
    logger.error("Session offers: save failed", { error: upsertError.message });
    throw new Error("Couldn't show the offer.");
  }
  logger.info("Session offer shown", { userId: owner, hasNext: Boolean(next) });

  return {
    shown: true,
    next_card: next ? { id: next.id, task_number: next.task_number, title: next.title } : null,
    message: next ? OFFER_SHOWN_MESSAGE : OFFER_SHOWN_NO_NEXT_MESSAGE,
  };
}

/** The one offer row per session (a second replaces the first). */
function saveOffer(
  ctx: McpContext,
  owner: string,
  sender: { sid: string; agent: string },
  task: { id: string; title: string; idea_id: string; task_number?: number | null },
  next: NextCard | null,
  stillWorkingOn: number
) {
  return ctx.supabase.from("terminal_session_offers").upsert(
    {
      sid: sender.sid,
      user_id: owner,
      idea_id: task.idea_id,
      finished_task_id: task.id,
      finished_task_title: numberedTitle(task.task_number, task.title),
      next_task_id: next?.id ?? null,
      next_task_title: next ? numberedTitle(next.task_number, next.title) : null,
      agent: (sender.agent === "codex" || sender.agent === "antigravity" ? sender.agent : "claude"),
      still_working_on: stillWorkingOn,
      status: "offered",
      updated_at: new Date().toISOString(),
    },
    { onConflict: "sid" }
  );
}

/**
 * How many OTHER cards this tab is still looking after: cards on the same board
 * that this tab last claimed or completed a step on (terminal_session_cards,
 * card 5f769707) and that have a workflow step in progress right now (not ones
 * waiting for approval, and not ones that merely sit in the In Progress column).
 * Leaves out the finished card and archived cards.
 */
async function countStillWorkingOn(
  ctx: McpContext,
  owner: string,
  sid: string,
  ideaId: string,
  finishedId: string
): Promise<number> {
  const { data: mine, error: mineError } = await ctx.supabase
    .from("terminal_session_cards")
    .select("task_id")
    .eq("user_id", owner)
    .eq("sid", sid)
    .eq("idea_id", ideaId)
    .range(0, 199);
  if (mineError) throw new Error(`Failed to read this tab's cards: ${mineError.message}`);
  const mineIds = new Set(((mine ?? []) as Array<{ task_id: string }>).map((r) => r.task_id));
  if (mineIds.size === 0) return 0;

  // Scoped by board, then matched in code: a long .in() list can silently come back empty.
  const { data, error } = await ctx.supabase
    .from("board_tasks")
    .select("id, workflow_step_in_progress")
    .eq("idea_id", ideaId)
    .eq("archived", false)
    .neq("id", finishedId)
    .gt("workflow_step_in_progress", 0)
    .range(0, 199);
  if (error) throw new Error(`Failed to count busy cards: ${error.message}`);
  const busy = ((data ?? []) as Array<{ id: string; workflow_step_in_progress: number | null }>).filter(
    (t) => t.id !== finishedId && mineIds.has(t.id) && (t.workflow_step_in_progress ?? 0) > 0
  );
  return Math.min(busy.length, 20);
}

/**
 * Remember which in-app tab last claimed or completed a step on this card, so a
 * finish from somewhere else (the website, a terminal outside the app) can show
 * the bar in that tab (card 5f769707). Needs the session proof; with none, a
 * bad one or a tab on another board nothing is recorded. Never throws, and
 * never logs the session value.
 */
export async function recordCardSession(
  ctx: McpContext,
  task: { id: string; idea_id: string },
  fromSession: string | undefined
): Promise<void> {
  if (!fromSession) return;
  try {
    const caller = await verifyCallingSession(ctx, fromSession);
    if (!caller.ok || caller.sender.idea_id !== task.idea_id) return;
    const { error } = await ctx.supabase.from("terminal_session_cards").upsert(
      {
        task_id: task.id,
        user_id: caller.owner,
        sid: caller.sender.sid,
        idea_id: task.idea_id,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "task_id,user_id" }
    );
    if (error) throw new Error(error.message);
  } catch (err) {
    logger.warn("Session cards: couldn't record the tab", {
      taskId: task.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

type OfferTask = { id: string; title: string; idea_id: string; task_number?: number | null };

/**
 * The board raises the "Card finished. Next up" bar itself (card e6a612b8),
 * from the tool call that finished the card's whole workflow, so the session
 * never has to call offer_next_card. Only for an in-browser session that proved
 * who it is on that call (from_session, which the Mac helper fills in).
 * `proven` says whether the caller proved a tab on this card's board: the
 * caller uses it to decide whether the remembered tab may be tried instead.
 * Never throws: any failure is logged and the caller falls back to the wording.
 */
export async function raiseNextCardOffer(
  ctx: McpContext,
  task: OfferTask,
  next: NextCard | null,
  fromSession: string | undefined
): Promise<{ shown: boolean; proven: boolean }> {
  if (!fromSession) return { shown: false, proven: false };
  let proven = false;
  try {
    const caller = await verifyCallingSession(ctx, fromSession);
    if (!caller.ok) return { shown: false, proven: false };
    const { owner, sender } = caller;
    if (sender.idea_id !== task.idea_id) return { shown: false, proven: false };
    proven = true;

    const result = await saveOfferOnce(ctx, owner, sender, task, next);
    logger.info("Session offer raised by the board", { userId: owner, hasNext: Boolean(next) });
    return { ...result, proven };
  } catch (err) {
    logger.error("Session offers: automatic offer failed", {
      taskId: task.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return { shown: false, proven };
  }
}

/**
 * Save the bar for a tab unless it already has an offer for this card (shown or
 * dismissed): a dismissed bar never comes back. Throws on a failed read or save.
 */
async function saveOfferOnce(
  ctx: McpContext,
  owner: string,
  sender: { sid: string; agent: string },
  task: OfferTask,
  next: NextCard | null
): Promise<{ shown: boolean }> {
  const { data: existing, error: existingError } = await ctx.supabase
    .from("terminal_session_offers")
    .select("finished_task_id, status")
    .eq("sid", sender.sid)
    .eq("user_id", owner)
    .maybeSingle();
  if (existingError) throw new Error(existingError.message);
  if (existing && existing.finished_task_id === task.id) return { shown: existing.status === "offered" };

  const still = await countStillWorkingOn(ctx, owner, sender.sid, task.idea_id, task.id);
  const { error } = await saveOffer(ctx, owner, sender, task, next, still);
  if (error) throw new Error(error.message);
  return { shown: true };
}

/**
 * The card's whole workflow finished, but the finishing call can't name the tab
 * (website approval, or a board-tool call from outside the app): show the bar
 * in the tab that last claimed or completed a step on this card, if that tab is
 * still open, belongs to the same person and is on the card's board. Otherwise
 * nothing. Never throws (card 5f769707).
 */
export async function raiseOfferForCardSession(
  ctx: McpContext,
  task: OfferTask,
  next: NextCard | null
): Promise<{ shown: boolean }> {
  try {
    const owner = ctx.ownerUserId ?? ctx.userId;
    const { data: remembered, error: rememberedError } = await ctx.supabase
      .from("terminal_session_cards")
      .select("sid, idea_id")
      .eq("task_id", task.id)
      .eq("user_id", owner)
      .maybeSingle();
    if (rememberedError) throw new Error(rememberedError.message);
    if (!remembered || remembered.idea_id !== task.idea_id) return { shown: false };

    // Not the session key: only what is needed to check the tab is open.
    const { data: tab, error: tabError } = await ctx.supabase
      .from("terminal_sessions")
      .select("sid, agent, idea_id, user_id, status, expires_at")
      .eq("sid", remembered.sid)
      .eq("user_id", owner)
      .eq("status", "active")
      .maybeSingle();
    if (tabError) throw new Error(tabError.message);
    if (!tab || tab.user_id !== owner || tab.idea_id !== task.idea_id) return { shown: false };
    if (new Date(tab.expires_at).getTime() <= Date.now()) return { shown: false };

    const result = await saveOfferOnce(ctx, owner, tab, task, next);
    logger.info("Session offer raised for the card's tab", { userId: owner, hasNext: Boolean(next) });
    return result;
  } catch (err) {
    logger.error("Session offers: offer for the card's tab failed", {
      taskId: task.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return { shown: false };
  }
}

/**
 * The owner finished a card's whole workflow on the website (approve, mark
 * complete or skip the last step): show the bar in the tab that ran the card.
 * Uses the person's own signed-in client, so row rules mean it can only ever
 * see and write that person's own tabs. Never throws and never fails the
 * website action (card 5f769707).
 */
export async function raiseBarAfterWebsiteFinish(
  supabase: McpContext["supabase"],
  userId: string,
  taskId: string
): Promise<void> {
  try {
    const ctx: McpContext = { supabase, userId, ownerUserId: userId };
    const { data: card, error } = await supabase
      .from("board_tasks")
      .select("id, title, idea_id, task_number")
      .eq("id", taskId)
      .maybeSingle();
    if (error || !card) throw new Error(error?.message ?? "card not found");
    const task = card as OfferTask;
    const next = await pickNextCard(ctx, task.idea_id, task.id);
    await raiseOfferForCardSession(ctx, task, next);
  } catch (err) {
    logger.error("Session offers: bar after website finish failed", {
      taskId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
