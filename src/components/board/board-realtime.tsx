"use client";

import { useEffect, useRef, useCallback, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import type { RealtimeChannel, RealtimePostgresChangesPayload } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { msSinceLocalBoardMutation } from "./local-mutation-signal";
import { refreshBoard } from "./board-refresh-registry";
import { MAX_PER_CARD_REFETCH } from "@/lib/board-refetch";

const DEBOUNCE_MS = 500;
const FOLLOW_UP_DELAY_MS = 1500;
// While the local user is actively mutating the board (e.g. dragging cards), a
// Realtime echo of their OWN write must not trigger a refresh: the board
// already shows the change optimistically, and (historically, back when this
// refreshed via router.refresh()) the first refresh after a page load
// re-entered the force-dynamic segment's loading.tsx skeleton (the visible
// "blank flash"). Defer the refresh until the user has been idle this long so
// the self-echo is absorbed while external changes are still reconciled.
const SELF_MUTATION_WINDOW_MS = 2500;
const RECONNECT_DELAY_MS = 2000;
const HEALTH_CHECK_INTERVAL_MS = 30_000;
// A page older than this when it starts listening is a saved copy (Back and
// Forward show one without asking the server), so the whole board is fetched.
const OLD_COPY_MS = 60_000;
// Allows for the site's clock and the database's clock differing slightly.
const CLOCK_MARGIN_MS = 5_000;
const FAILED_REFRESH_RETRY_MS = 10_000;

interface BoardRealtimeProps {
  ideaId: string;
  /** Task IDs on this board — used to filter unscoped table events */
  taskIds: string[];
  /** When the server started reading this page's cards (ms since 1970). */
  renderedAt: number;
}

/** A field of the changed row (new row first, old row for deletes). */
function recordField(payload: RealtimePostgresChangesPayload<Record<string, unknown>>, key: string): unknown {
  const n = payload.new as Record<string, unknown> | undefined;
  const o = payload.old as Record<string, unknown> | undefined;
  return n && key in n ? n[key] : o && key in o ? o[key] : undefined;
}

export function BoardRealtime({ ideaId, taskIds, renderedAt }: BoardRealtimeProps) {
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const followUpRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const reconnectRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const healthCheckRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const deferRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const followUpIdsRef = useRef<Set<string>>(new Set());
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disposedRef = useRef(false);
  const renderedAtRef = useRef(renderedAt);
  useEffect(() => {
    renderedAtRef.current = renderedAt;
  }, [renderedAt]);

  // Memoize task ID set for O(1) lookups in realtime callbacks
  const taskIdSet = useMemo(() => new Set(taskIds), [taskIds]);
  const taskIdSetRef = useRef(taskIdSet);
  // Keep the ref in sync after render so async realtime callbacks read the
  // latest set without re-subscribing the channel. (Writing a ref during render
  // is disallowed by react-hooks/refs.)
  useEffect(() => {
    taskIdSetRef.current = taskIdSet;
  }, [taskIdSet]);

  // Client-side refetch (board-refetch.ts), merged into KanbanBoard's
  // server-merge machinery via the board-refresh-registry sibling channel.
  // Replaces router.refresh(): a full RSC re-render always re-suspends this
  // force-dynamic segment through loading.tsx, while a scoped client fetch +
  // merge never re-enters the Suspense boundary.
  //
  // Card 71f71404 (database egress): events no longer each trigger a reload of
  // the whole board. We collect the ids of the cards that changed and fetch only
  // those. A full reload is kept for the cases a per-card fetch cannot cover:
  // columns/labels changing, a reconnect, an event with no card id, or more than
  // MAX_PER_CARD_REFETCH cards changing at once. While the tab is hidden nothing
  // is fetched; one catch-up runs when it becomes visible again.
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const needFullRef = useRef(false);
  const flushRef = useRef<() => void>(() => {});

  const flush = useCallback(() => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (!needFullRef.current && pendingIdsRef.current.size === 0) return;
    // Our own edit just happened: its echo is already on screen. Hold the
    // pending ids (never drop them: an outside change to another card must
    // still show) and fetch once the window has passed.
    const wait = SELF_MUTATION_WINDOW_MS - msSinceLocalBoardMutation(ideaId);
    if (wait > 0) {
      if (deferRef.current) clearTimeout(deferRef.current);
      deferRef.current = setTimeout(() => {
        deferRef.current = null;
        flushRef.current();
      }, wait + 50);
      return;
    }
    const full = needFullRef.current || pendingIdsRef.current.size > MAX_PER_CARD_REFETCH;
    const ids = full ? undefined : [...pendingIdsRef.current];
    needFullRef.current = false;
    pendingIdsRef.current = new Set();
    // A failed fetch (already logged) puts its cards back: no other event will
    // mention them, so dropping them would leave the board wrong until a reload.
    const putBack = () => {
      if (disposedRef.current) return;
      if (full) needFullRef.current = true;
      for (const id of ids ?? []) pendingIdsRef.current.add(id);
      if (retryRef.current) clearTimeout(retryRef.current);
      retryRef.current = setTimeout(() => {
        retryRef.current = null;
        flushRef.current();
      }, FAILED_REFRESH_RETRY_MS);
    };
    refreshBoard(ideaId, ids).then(
      (ok) => {
        if (ok === false) putBack();
      },
      (err) => {
        logger.warn("Board refresh callback failed", {
          ideaId,
          error: err instanceof Error ? err.message : String(err),
        });
        putBack();
      }
    );
  }, [ideaId]);
  // (flushRef is declared above flush so flush can re-run itself after a deferral)
  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  const scheduleFlush = useCallback(() => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      timeoutRef.current = null;
      flushRef.current();
    }, DEBOUNCE_MS);
  }, []);

  const queueChange = useCallback(
    (taskId: unknown, followUp = false) => {
      if (typeof taskId === "string") pendingIdsRef.current.add(taskId);
      else needFullRef.current = true;
      scheduleFlush();
      // Workflow step and suggestion changes also rewrite denormalized columns
      // on board_tasks that may not be visible on the first read (replica lag),
      // so fetch the same cards once more shortly after.
      if (followUp) {
        if (typeof taskId === "string") followUpIdsRef.current.add(taskId);
        if (followUpRef.current) clearTimeout(followUpRef.current);
        followUpRef.current = setTimeout(() => {
          followUpRef.current = null;
          const ids = [...followUpIdsRef.current];
          followUpIdsRef.current = new Set();
          if (ids.length === 0) needFullRef.current = true;
          for (const i of ids) pendingIdsRef.current.add(i);
          flushRef.current();
        }, FOLLOW_UP_DELAY_MS);
      }
    },
    [scheduleFlush]
  );

  const queueFull = useCallback(() => {
    needFullRef.current = true;
    scheduleFlush();
  }, [scheduleFlush]);

  const handleTaskChange = useCallback(
    (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => queueChange(recordField(payload, "id")),
    [queueChange]
  );
  const handleStepChange = useCallback(
    (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) =>
      queueChange(recordField(payload, "task_id"), true),
    [queueChange]
  );

  // Client-side filter for board_task_labels — the table has no idea_id column,
  // so we check if the task_id belongs to this board before refreshing.
  const handleTaskLabelChange = useCallback(
    (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
      const taskId = recordField(payload, "task_id");
      if (typeof taskId === "string" && !taskIdSetRef.current.has(taskId)) return;
      queueChange(taskId);
    },
    [queueChange]
  );

  // Catch up once when the tab becomes visible again.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") flushRef.current();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  useEffect(() => {
    const supabase = createClient();
    let disposed = false;
    disposedRef.current = false;

    function createChannel(): RealtimeChannel {
      return supabase
        .channel(`board-${ideaId}`, {
          config: { presence: { key: ideaId } },
        })
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "board_columns",
            filter: `idea_id=eq.${ideaId}`,
          },
          queueFull
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "board_tasks",
            filter: `idea_id=eq.${ideaId}`,
          },
          handleTaskChange
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "board_labels",
            filter: `idea_id=eq.${ideaId}`,
          },
          queueFull
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "board_task_labels",
          },
          handleTaskLabelChange
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "task_workflow_steps",
            filter: `idea_id=eq.${ideaId}`,
          },
          handleStepChange
        )
        // Open workflow suggestions drive the card indicator. A suggestion
        // appearing (async AI verdict over Realtime) or resolving must update
        // the card without a manual refresh. Use the follow-up variant because
        // resolving a suggestion also writes a denormalized run onto board_tasks.
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "workflow_suggestions",
            filter: `idea_id=eq.${ideaId}`,
          },
          handleStepChange
        )
        // board_task_comments and board_task_attachments are NOT subscribed here.
        // TaskCommentsSection and TaskAttachmentsSection have their own granular,
        // task-scoped realtime subscriptions. Denormalized comment_count/attachment_count
        // on board_tasks triggers the board_tasks subscription for card badge updates.
        .on("system" as never, {} as never, (payload: { extension: string; status: string; message?: string }) => {
          if (payload.status === "error") {
            logger.warn("Board realtime system error", { ideaId, message: payload.message });
          }
        });
    }

    // True from the moment the connection is lost until the board has caught up.
    let missedChanges = false;
    let listenedBefore = false;

    // Live updates only carry what happens from now on. Ask which cards changed
    // between the server reading this page and the connection being ready.
    async function catchUpSincePageMade() {
      const madeAt = renderedAtRef.current;
      if (Date.now() - madeAt > OLD_COPY_MS) {
        needFullRef.current = true;
      } else {
        const since = new Date(madeAt - CLOCK_MARGIN_MS).toISOString();
        // Two times: activity on a card (a progress note, a running helper)
        // deliberately leaves updated_at alone.
        const { data, error } = await supabase
          .from("board_tasks")
          .select("id")
          .eq("idea_id", ideaId)
          .or(`updated_at.gte.${since},last_activity_at.gte.${since}`)
          .limit(MAX_PER_CARD_REFETCH + 1);
        if (disposed) return;
        if (error) {
          logger.warn("Board changes since load not read, reloading all cards", { ideaId, error: error.message });
          needFullRef.current = true;
        }
        for (const row of data ?? []) pendingIdsRef.current.add(row.id);
      }
      flushRef.current();
    }

    function listen() {
      const channel = createChannel();
      channelRef.current = channel;
      channel.subscribe((status) => {
        if (disposed || channelRef.current !== channel) return;
        if (status === "SUBSCRIBED") {
          if (missedChanges) {
            needFullRef.current = true;
            flushRef.current();
          } else if (!listenedBefore) {
            void catchUpSincePageMade();
          }
          missedChanges = false;
          listenedBefore = true;
          return;
        }
        missedChanges = true;
        logger.warn("Board realtime connection lost", { ideaId, status });
        // The live-update client joins again by itself after an error or a
        // timeout, and reports SUBSCRIBED here. Replacing the channel meanwhile
        // would cut off the repaired one. It never rejoins a closed channel.
        if (status === "CLOSED") replaceChannel();
      });
    }

    function replaceChannel() {
      if (disposed || reconnectRef.current) return;
      reconnectRef.current = setTimeout(async () => {
        const old = channelRef.current;
        channelRef.current = null;
        missedChanges = true;
        // Wait for the old one to go: asking for the same name before then hands
        // back the channel that is closing, which hears nothing.
        await old?.unsubscribe();
        reconnectRef.current = null;
        if (!disposed) listen();
      }, RECONNECT_DELAY_MS);
    }

    listen();

    // Periodic health check — detect silently dead channels
    healthCheckRef.current = setInterval(() => {
      if (disposed) return;
      const ch = channelRef.current;
      if (!ch) return;

      const state = ch.state;
      if (state === "closed" || state === "errored") {
        logger.warn("Board realtime channel dead, reconnecting", { ideaId, state });
        replaceChannel();
      }
    }, HEALTH_CHECK_INTERVAL_MS);

    return () => {
      disposed = true;
      disposedRef.current = true;
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      if (followUpRef.current) clearTimeout(followUpRef.current);
      if (deferRef.current) clearTimeout(deferRef.current);
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      if (healthCheckRef.current) clearInterval(healthCheckRef.current);
      reconnectRef.current = null;
      if (retryRef.current) clearTimeout(retryRef.current);
      channelRef.current?.unsubscribe();
      channelRef.current = null;
    };
  }, [ideaId, queueFull, handleTaskChange, handleStepChange, handleTaskLabelChange]);

  return null;
}
