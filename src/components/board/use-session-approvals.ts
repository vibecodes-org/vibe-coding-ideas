"use client";

// The "waiting for your approval" notices for this user's terminal sessions
// (card 688). The board writes one row per step when a session's step reaches a
// human approval gate; a database trigger moves it to approved / sent back when
// the step is answered on the website. This hook reads the rows and keeps them
// live. Only the person's own rows are visible (row-level security), and a
// notice older than 48 hours is ignored. Same shape as use-session-offers.ts,
// including looking again when the live feed may have missed an update.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { logger } from "@/lib/logger";
import type { Database } from "@/types/database";

export type SessionApproval = Database["public"]["Tables"]["terminal_session_approvals"]["Row"];
export type ApprovalRowStatus = SessionApproval["status"];

const LIVE_STATUSES: ApprovalRowStatus[] = ["waiting", "approved", "sent_back"];
const RECENT_MS = 48 * 60 * 60 * 1000;
const RETRY_MS = 5000;
const RECHECK_MS = 30_000;

export function useSessionApprovals(): {
  approvalsBySid: Map<string, SessionApproval[]>;
  setStatus: (stepId: string, status: "done" | "dismissed") => Promise<void>;
} {
  const [approvals, setApprovals] = useState<Map<string, SessionApproval>>(new Map());
  const approvalsRef = useRef(approvals);
  useEffect(() => {
    approvalsRef.current = approvals;
  }, [approvals]);

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let userIdForRecheck: string | null = null;
    let recheck: ReturnType<typeof setInterval> | null = null;

    const apply = (row: SessionApproval) => {
      setApprovals((prev) => {
        const next = new Map(prev);
        if (LIVE_STATUSES.includes(row.status)) next.set(row.step_id, row);
        else next.delete(row.step_id);
        return next;
      });
    };

    const load = async (userId: string) => {
      const since = new Date(Date.now() - RECENT_MS).toISOString();
      const { data, error } = await supabase
        .from("terminal_session_approvals")
        .select("*")
        .eq("user_id", userId)
        .in("status", LIVE_STATUSES)
        .gte("updated_at", since);
      if (cancelled) return;
      if (error) {
        logger.warn("Could not read terminal session approvals", { error: error.message });
        return;
      }
      setApprovals(new Map((data ?? []).map((r) => [r.step_id, r as SessionApproval])));
    };

    const connect = async () => {
      const { data } = await supabase.auth.getUser();
      const userId = data.user?.id;
      if (cancelled || !userId) return;
      userIdForRecheck = userId;
      await load(userId);
      if (cancelled) return;
      channel = supabase
        .channel(`terminal-approvals-${userId}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "terminal_session_approvals", filter: `user_id=eq.${userId}` },
          (payload) => {
            // Rows are never deleted by the app: done / dismissed / gone are statuses.
            if (payload.new && "step_id" in payload.new) apply(payload.new as SessionApproval);
          }
        )
        .subscribe((status) => {
          if (cancelled) return;
          // Anything sent while the feed was down is gone: look again on every (re)join.
          if (status === "SUBSCRIBED" && userIdForRecheck) void load(userIdForRecheck);
          if (status === "TIMED_OUT" || status === "CHANNEL_ERROR") {
            logger.warn("Terminal approvals realtime dropped, retrying", { status });
            if (retry) clearTimeout(retry);
            retry = setTimeout(() => {
              if (channel) void channel.unsubscribe();
              channel = null;
              void connect();
            }, RETRY_MS);
          }
        });
    };

    void connect().catch((err) => {
      logger.warn("Terminal approvals could not start", { error: err instanceof Error ? err.message : String(err) });
    });

    const recheckNow = () => {
      if (userIdForRecheck && document.visibilityState !== "hidden") void load(userIdForRecheck);
    };
    document.addEventListener("visibilitychange", recheckNow);
    window.addEventListener("focus", recheckNow);
    recheck = setInterval(recheckNow, RECHECK_MS);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", recheckNow);
      window.removeEventListener("focus", recheckNow);
      if (recheck) clearInterval(recheck);
      if (retry) clearTimeout(retry);
      if (channel) void channel.unsubscribe();
    };
  }, []);

  const setStatus = useCallback(async (stepId: string, status: "done" | "dismissed") => {
    const before = approvalsRef.current.get(stepId);
    // Hide the bar at once; put it back if the save fails.
    setApprovals((prev) => {
      if (!prev.has(stepId)) return prev;
      const next = new Map(prev);
      next.delete(stepId);
      return next;
    });
    const supabase = createClient();
    const { error } = await supabase
      .from("terminal_session_approvals")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("step_id", stepId)
      .select("step_id")
      .maybeSingle();
    if (error) {
      logger.warn("Could not save the answer to an approval notice", { error: error.message });
      toast.error("Couldn't save that. Try again.");
      if (before) setApprovals((prev) => new Map(prev).set(stepId, before));
    }
  }, []);

  const approvalsBySid = useMemo(() => {
    const bySid = new Map<string, SessionApproval[]>();
    for (const row of approvals.values()) bySid.set(row.sid, [...(bySid.get(row.sid) ?? []), row]);
    for (const [sid, rows] of bySid) {
      bySid.set(sid, rows.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0)));
    }
    return bySid;
  }, [approvals]);

  return { approvalsBySid, setStatus };
}
