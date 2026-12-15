"use client";

// Card 1142 — the amber "N more running here, not in this window" note. It is
// a button that opens a small list of those sessions with Reconnect and End.
// The count and rows come from the dock's existing "other live sessions on
// this board" calculation (card eaa55290); this component only draws them.

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  HIDDEN_HERE_LIST_TITLE,
  SESSION_TAKEOVER_LINE,
  hiddenHereLong,
  hiddenHereShort,
  type HiddenSessionRow,
} from "@/lib/terminal/hidden-sessions";
import { TerminalSessionRows } from "./terminal-session-row";

export type HiddenHereVariant = "long" | "short" | "compact" | "responsive";

export function HiddenHereNote({
  variant,
  rows,
  onReconnect,
  onEnd,
}: {
  variant: HiddenHereVariant;
  rows: HiddenSessionRow[];
  onReconnect: (sid: string, ideaId: string) => void;
  onEnd: (sid: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const n = rows.length;
  // Don't let the list pop open by itself the next time sessions appear.
  if (n === 0 && open) setOpen(false);
  // Nothing left out of view → the note and its list go away.
  if (n === 0) return null;

  const longText = hiddenHereLong(n);
  const titleText = `Also live on this board: ${rows.map((r) => r.taskTitle ?? r.cwd ?? "another folder").join(", ")}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="hidden-here-note"
          aria-haspopup="dialog"
          aria-expanded={open}
          title={titleText}
          className={cn(
            "inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-md border border-amber-500/50 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20",
          )}
        >
          <span aria-hidden="true">⚠</span>
          {variant === "responsive" ? (
            <>
              <span className="hidden @[640px]:inline">{longText}</span>
              <span className="@[640px]:hidden">{hiddenHereShort(n)}</span>
            </>
          ) : variant === "long" ? (
            longText
          ) : variant === "short" ? (
            hiddenHereShort(n)
          ) : (
            n
          )}
          {variant !== "long" && (
            <span className={variant === "responsive" ? "sr-only @[640px]:hidden" : "sr-only"}> ({longText})</span>
          )}
          <ChevronDown aria-hidden="true" className="h-3 w-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 max-w-[calc(100vw-1rem)] p-0">
        <div className="flex items-baseline justify-between gap-2 px-3.5 py-2.5">
          <div className="text-[12.5px] font-bold text-zinc-100">{HIDDEN_HERE_LIST_TITLE}</div>
          <div className="text-[11.5px] text-zinc-500">{n}</div>
        </div>
        <div className="border-t border-zinc-800 px-3.5 py-1.5 text-[11px] text-zinc-500">{SESSION_TAKEOVER_LINE}</div>
        <div className="max-h-80 overflow-y-auto">
          <TerminalSessionRows
            rows={rows}
            onReconnect={(sid, ideaId) => {
              setOpen(false);
              onReconnect(sid, ideaId);
            }}
            onEnd={onEnd}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
