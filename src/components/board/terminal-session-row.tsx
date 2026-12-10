"use client";

// Card 1142 — one running-session row (name, agent chip, identity line, age,
// Reconnect and End) for the limit screen's list and the board note's list.
// The buttons carry the same classes as the My sessions panel's rows.

import { useState } from "react";
import { Loader2, Power, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatSessionAge, formatSessionIdentity } from "@/lib/terminal/session-registry";
import { hiddenSessionLabel, type HiddenSessionGroup, type HiddenSessionRow } from "@/lib/terminal/hidden-sessions";

/** Ends one session (no confirm, as in My sessions). Resolves true on success; shows an error toast otherwise. */
export async function endTerminalSession(sid: string): Promise<boolean> {
  try {
    const res = await fetch("/api/terminal/session/end", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sid }),
    });
    if (!res.ok) {
      toast.error("Couldn't end that session — try again.");
      return false;
    }
    return true;
  } catch {
    toast.error("Couldn't end that session — try again.");
    return false;
  }
}

function agentName(agent: HiddenSessionRow["agent"]): string {
  return agent === "codex" ? "Codex" : agent === "antigravity" ? "Antigravity" : "Claude Code";
}

export function TerminalSessionRow({
  row,
  ending,
  onReconnect,
  onEnd,
}: {
  row: HiddenSessionRow;
  ending: boolean;
  onReconnect: (sid: string, ideaId: string) => void;
  onEnd: (sid: string) => void;
}) {
  const label = hiddenSessionLabel(row);
  const shown = label ?? "No card";
  const identity = formatSessionIdentity({ machineLabel: row.machineLabel, cwd: row.cwd, sid: row.sid });
  return (
    <li className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-t border-zinc-800 px-3.5 py-2.5 first:border-t-0">
      <div className="min-w-0 flex-1 basis-40">
        <div className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-zinc-100">
          <span className={cn("truncate", !label && "font-normal italic text-zinc-500")} title={shown}>
            {shown}
          </span>
          <span className="flex-none rounded border border-zinc-700 bg-zinc-800/60 px-1.5 py-0.5 text-[11px] font-normal text-zinc-300">
            {agentName(row.agent)}
          </span>
        </div>
        <div className="truncate font-mono text-[11px] text-zinc-500">{identity}</div>
      </div>
      <span className="flex-none text-[11.5px] text-zinc-500">{formatSessionAge(row.createdAt)}</span>
      <div className="ml-auto flex flex-none items-center gap-2">
        {row.openHere ? (
          <span className="text-[11.5px] text-zinc-500">open in this window</span>
        ) : (
          <Button
            variant="outline"
            size="xs"
            className="flex-none border-sky-500/45 bg-transparent text-sky-400 hover:bg-sky-500/10"
            disabled={ending}
            onClick={() => onReconnect(row.sid, row.ideaId)}
            aria-label={`Reconnect: ${shown}`}
          >
            <RefreshCw className="h-3 w-3" /> Reconnect
          </Button>
        )}
        <Button
          variant="outline"
          size="xs"
          className="flex-none border-rose-500/45 bg-transparent text-rose-400 hover:bg-rose-500/10"
          disabled={ending}
          onClick={() => onEnd(row.sid)}
          aria-label={`End session: ${shown}`}
        >
          {ending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Power className="h-3 w-3" />} End
        </Button>
      </div>
    </li>
  );
}

/** Rows with an "ending" spinner per row. `onEnd` resolves when the end request (and refresh) is done. */
export function TerminalSessionRows({
  rows,
  onReconnect,
  onEnd,
}: {
  rows: HiddenSessionRow[];
  onReconnect: (sid: string, ideaId: string) => void;
  onEnd: (sid: string) => Promise<void>;
}) {
  const [endingSid, setEndingSid] = useState<string | null>(null);
  const end = (sid: string) => {
    setEndingSid(sid);
    void onEnd(sid).finally(() => setEndingSid(null));
  };
  return (
    <ul>
      {rows.map((r) => (
        <TerminalSessionRow key={r.sid} row={r} ending={endingSid === r.sid} onReconnect={onReconnect} onEnd={end} />
      ))}
    </ul>
  );
}

/** Sessions grouped by board, this board first. */
export function TerminalSessionGroups({
  groups,
  onReconnect,
  onEnd,
}: {
  groups: HiddenSessionGroup[];
  onReconnect: (sid: string, ideaId: string) => void;
  onEnd: (sid: string) => Promise<void>;
}) {
  return (
    <div data-testid="session-groups">
      {groups.map((g) => (
        <section key={g.ideaId} aria-label={g.ideaTitle ?? "Board"}>
          <h3 className="border-t border-zinc-800 bg-white/[0.02] px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400 first:border-t-0">
            {g.ideaTitle ?? "Another board"}
            {g.isCurrent && <span className="font-normal normal-case text-zinc-500"> · this board</span>}
          </h3>
          <TerminalSessionRows rows={g.rows} onReconnect={onReconnect} onEnd={onEnd} />
        </section>
      ))}
    </div>
  );
}
