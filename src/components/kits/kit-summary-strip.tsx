"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, Bot, Check, Copy, Loader2, Package, Tag, Workflow, X, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { applyKit } from "@/actions/kits";
import { switchBoardTab } from "@/lib/board-tab-nav";
import { useMediaQuery } from "@/hooks/use-media-query";
import { clearKitSummary, saveKitSummary, useKitSummary } from "@/lib/kit-summary-store";
import {
  problemText,
  summaryLines,
  summarySubtitle,
  summaryTitle,
  type KitSummary,
  type Seg,
  type SummaryLineKind,
} from "@/lib/kit-summary";
import { getLabelClasses } from "./kit-preview";

// Card #443: what a kit set up, shown under the board tabs until it's closed.
// Same shape and colours as the setup banner's blue "Apply a Kit" variant.

const LINE_ICONS: Record<SummaryLineKind, { icon: typeof Bot; className: string }> = {
  agents: { icon: Bot, className: "text-emerald-400" },
  workflows: { icon: Workflow, className: "text-amber-400" },
  triggers: { icon: Zap, className: "text-amber-400" },
  labels: { icon: Tag, className: "text-muted-foreground" },
  // Mirrored so the front card sits bottom-left, like the mock's cards icon.
  cards: { icon: Copy, className: "-scale-x-100 text-blue-400" },
  kept: { icon: Check, className: "text-muted-foreground" },
};

export function KitChip({ name, color }: { name: string; color: string }) {
  const c = getLabelClasses(color);
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-px text-[11px] font-semibold",
        c.bg,
        c.text
      )}
    >
      {name}
    </span>
  );
}

function Segs({ segs }: { segs: Seg[] }) {
  return (
    <>
      {segs.map((seg, i) => {
        if ("br" in seg) return <br key={i} />;
        if ("chip" in seg) return <KitChip key={i} name={seg.chip.name} color={seg.chip.color} />;
        return seg.bold ? (
          <b key={i} className="font-semibold text-foreground">
            {seg.text}
          </b>
        ) : (
          <span key={i}>{seg.text}</span>
        );
      })}
    </>
  );
}

export function KitSummaryStrip({ ideaId }: { ideaId: string }) {
  const summary = useKitSummary(ideaId);
  if (!summary) return null;
  return <KitSummaryPanel summary={summary} />;
}

export function KitSummaryPanel({ summary }: { summary: KitSummary }) {
  const router = useRouter();
  const compact = useMediaQuery("(max-width: 767px)");
  const [retrying, setRetrying] = useState(false);
  const lines = summaryLines(summary, compact);

  async function handleRetry() {
    setRetrying(true);
    try {
      const result = await applyKit(summary.ideaId, summary.kitId);
      saveKitSummary(result.summary);
      router.refresh();
    } catch (err) {
      if (err instanceof Error && "digest" in err && String((err as { digest?: string }).digest).startsWith("NEXT_REDIRECT")) {
        throw err;
      }
      toast.error("Couldn't finish applying the kit. Anything already added is kept. Try again: it only adds what's missing.");
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div
      className="mb-3 shrink-0 rounded-lg border border-blue-500/15 bg-blue-500/[0.04] px-3.5 py-3"
      role="status"
      aria-label="Kit summary"
      data-testid="kit-summary-strip"
    >
      <div className="flex items-start gap-2.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-500/10">
          <Package className="h-4 w-4 text-blue-400" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{summaryTitle(summary)}</div>
          <div className="text-xs leading-[1.45] text-muted-foreground">{summarySubtitle(summary, compact)}</div>
        </div>
        <button
          type="button"
          onClick={() => clearKitSummary(summary.ideaId)}
          className="ml-auto rounded-sm p-0.5 text-muted-foreground/70 transition-colors hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Close kit summary"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-2.5 flex flex-col gap-2 md:ml-[42px]">
        {summary.problems.map((p, i) => {
          const t = problemText(p);
          return (
            <div
              key={`p-${i}`}
              className="flex flex-wrap items-start gap-2.5 rounded-md border border-rose-500/35 bg-rose-500/[0.07] px-2.5 py-2 text-xs leading-[1.45] text-rose-300 md:flex-nowrap"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400 mt-[2px]" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <b className="font-semibold text-rose-200">{t.bold}</b> {t.rest}
              </span>
              {i === 0 && (
                <button
                  type="button"
                  onClick={handleRetry}
                  disabled={retrying}
                  className="ml-6 inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-rose-500/35 bg-rose-500/[0.12] px-2 text-[11px] font-medium text-rose-300 transition-colors hover:bg-rose-500/20 disabled:opacity-60 md:ml-0"
                >
                  {retrying && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                  {retrying ? "Trying again…" : "Try again"}
                </button>
              )}
            </div>
          );
        })}

        {lines.map((line, i) => {
          const { icon: Icon, className } = LINE_ICONS[line.kind];
          return (
            <div
              key={`${line.kind}-${i}`}
              className={cn(
                "flex flex-wrap items-start gap-2.5 text-xs leading-[1.45] md:flex-nowrap",
                line.kind === "kept" && "border-t border-border pt-2"
              )}
            >
              <Icon className={cn("mt-[2px] h-3.5 w-3.5 shrink-0", className)} aria-hidden="true" />
              <span className="min-w-0 flex-1 text-muted-foreground">
                <Segs segs={line.segs} />
              </span>
              {line.link && (
                <button
                  type="button"
                  onClick={() => switchBoardTab(line.link!.tab)}
                  className="-mt-1 ml-6 basis-full whitespace-nowrap text-left text-xs text-violet-400 transition-colors hover:text-violet-300 md:mt-0 md:ml-0 md:basis-auto"
                >
                  {line.link.label} &rarr;
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
