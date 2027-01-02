"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { fetchAgentStatuses } from "@/lib/agent-statuses";
import { logger } from "@/lib/logger";
import type { AgentStatus } from "@/lib/agent-status";

/** The list is never fetched again within this long of when it was last worked out. */
const MIN_AGE_MS = 30_000;

/**
 * What each agent is doing, brought up to date when you come back to the dashboard: the tab is
 * shown again, or Back or Forward shows a copy of the page made earlier. Nothing runs while you
 * stay on the page or while it is hidden. Null until then, and the page's own list stands. A
 * fetch that fails keeps what is on screen.
 */
export function useAgentStatuses(botIds: string[], renderedAt: number): Map<string, AgentStatus> | null {
  const [latest, setLatest] = useState<{ renderedAt: number; statuses: Map<string, AgentStatus> } | null>(null);
  const botIdsRef = useRef(botIds);
  useEffect(() => {
    botIdsRef.current = botIds;
  }, [botIds]);

  useEffect(() => {
    let disposed = false;
    let loading = false;
    let workedOutAt = renderedAt;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function update() {
      if (disposed || loading || document.visibilityState === "hidden" || botIdsRef.current.length === 0) return;
      const tooSoonBy = workedOutAt + MIN_AGE_MS - Date.now();
      if (tooSoonBy > 0) {
        // Put off, not dropped: you are looking at it, and it may already be out of date.
        if (timer) clearTimeout(timer);
        timer = setTimeout(update, tooSoonBy);
        return;
      }
      loading = true;
      workedOutAt = Date.now();
      try {
        const statuses = await fetchAgentStatuses(createClient(), botIdsRef.current);
        if (statuses && !disposed) setLatest({ renderedAt, statuses });
      } catch (err) {
        logger.warn("Agent list not brought up to date", { error: err instanceof Error ? err.message : String(err) });
      } finally {
        loading = false;
      }
    }

    if (Date.now() - renderedAt >= MIN_AGE_MS) void update();
    const onVisible = () => void update();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [renderedAt]);

  // A newer page from the server replaces whatever was fetched for the one before.
  return latest?.renderedAt === renderedAt ? latest.statuses : null;
}
