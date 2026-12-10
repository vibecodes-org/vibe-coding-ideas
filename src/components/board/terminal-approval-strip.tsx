"use client";

// The bar under a session's terminal while one of its steps waits for the
// user's approval (card 688). Same shape as the "next card" bar: it sits below
// the terminal, never over it, and never takes keyboard focus. What it says and
// which buttons it shows come from approval-copy.ts; the lines typed by "Carry
// on" and "Tell it to redo" are fixed there too.

import { useRef } from "react";
import { Check, Lock, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { approvalStripCopy, type ApprovalAction, type ApprovalStripInput } from "@/lib/terminal/approval-copy";

export interface TerminalApprovalStripProps extends ApprovalStripInput {
  onAction: (action: Exclude<ApprovalAction, "dismiss">) => void;
  onDismiss: () => void;
}

export function TerminalApprovalStrip({ onAction, onDismiss, ...input }: TerminalApprovalStripProps) {
  const copy = approvalStripCopy(input);
  // A second click while the first is still being handled does nothing more.
  const firedRef = useRef(false);
  const fire = (action: Exclude<ApprovalAction, "dismiss">) => {
    if (firedRef.current) return;
    firedRef.current = true;
    onAction(action);
    // Allow another click shortly: "Open to review" leaves the bar in place, and
    // a line that could not be typed leaves it too (it must not go dead).
    setTimeout(() => (firedRef.current = false), 600);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="approval-strip"
      data-variant={copy.queued ? "queued" : copy.variant}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-zinc-800 bg-[#141417] px-3.5 py-2.5"
    >
      <div className="min-w-0 flex-[1_1_280px] text-[12.5px] text-zinc-300">
        <span className="block">
          {copy.variant === "waiting" && <Lock aria-hidden="true" className="mr-1.5 inline h-3 w-3 text-amber-300" />}
          {copy.variant === "approved" && <Check aria-hidden="true" className="mr-1.5 inline h-3 w-3 text-emerald-400" />}
          {copy.variant === "sent_back" && <Undo2 aria-hidden="true" className="mr-1.5 inline h-3 w-3 text-amber-300" />}
          {copy.title} <span className="font-semibold text-zinc-100">{copy.stepTitle}</span> on{" "}
          <span className="font-semibold text-zinc-100">{copy.cardText}</span>
        </span>
        <span className="block text-[11.5px] text-zinc-500">
          {copy.queued && (
            <span
              aria-hidden="true"
              data-testid="approval-strip-spinner"
              className="mr-1.5 inline-block h-2.5 w-2.5 animate-spin rounded-full border-2 border-zinc-600 border-t-emerald-400 align-[-1px] motion-reduce:animate-none"
            />
          )}
          {copy.detail}
        </span>
      </div>
      {/* On a phone the buttons are taller (32px) so they are easy to hit. */}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {copy.actions.map((a) =>
          a.action === "dismiss" || a.action === "cancel" ? (
            <Button
              key={a.action}
              variant="ghost"
              size="xs"
              className="text-zinc-400 hover:text-zinc-100 max-sm:h-8 max-sm:px-3"
              onClick={a.action === "dismiss" ? onDismiss : () => fire("cancel")}
            >
              {a.label}
            </Button>
          ) : (
            <span key={a.action} className="flex items-center gap-2">
              {a.disabledReason && (
                <span data-testid="approval-strip-reason" className="text-[11.5px] text-zinc-500">
                  {a.disabledReason}
                </span>
              )}
              <Button
                size="xs"
                className="bg-emerald-500 text-emerald-950 hover:bg-emerald-400 max-sm:h-8 max-sm:px-3"
                disabled={Boolean(a.disabledReason)}
                onClick={() => fire(a.action as Exclude<ApprovalAction, "dismiss">)}
              >
                {a.label}
              </Button>
            </span>
          )
        )}
      </div>
    </div>
  );
}
