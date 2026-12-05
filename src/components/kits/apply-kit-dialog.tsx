"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { usePostHog } from "posthog-js/react";
import { toast } from "sonner";
import { Loader2, Package, Info, AlertTriangle, Plus, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useMediaQuery } from "@/hooks/use-media-query";
import { ProjectTypeSelector } from "./project-type-selector";
import { KitPreview } from "./kit-preview";
import { KitChip } from "./kit-summary-strip";
import { getActiveKitsWithSteps, applyKit, previewKit } from "@/actions/kits";
import type { ApplyKitResult, KitPreviewResult, KitWithSteps } from "@/actions/kits";
import { kitChanges } from "@/lib/kit-preview-changes";
import { cardsNoteSentence } from "@/lib/kit-plan";
import { saveKitSummary } from "@/lib/kit-summary-store";
import type { Seg } from "@/lib/kit-summary";
import { cn } from "@/lib/utils";

interface ApplyKitDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ideaId: string;
  /** Card #443: the kit this board was last set up with, marked "Applied here". */
  appliedKitId?: string | null;
  onApplied?: (result: ApplyKitResult) => void;
}

type PreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: KitPreviewResult };

function isRedirect(err: unknown) {
  return (
    err instanceof Error &&
    "digest" in err &&
    String((err as { digest?: string }).digest).startsWith("NEXT_REDIRECT")
  );
}

/** One row of the "What this changes" lists: a badge, then the words. */
function ChangeRow({ segs, kind }: { segs: Seg[]; kind: "new" | "on" }) {
  return (
    <li className="my-[3px] flex flex-wrap items-baseline gap-2 text-xs text-muted-foreground">
      <Badge
        variant="outline"
        className={cn(
          "rounded-md px-1.5 py-0 text-[10px] font-semibold leading-[18px]",
          kind === "new"
            ? "border-blue-500/30 bg-blue-500/[0.12] text-blue-400"
            : "border-emerald-500/25 bg-emerald-500/15 text-emerald-400"
        )}
      >
        {kind === "new" ? "New" : "Already on board"}
      </Badge>
      {/* As in the design, each part (the bold count, each label chip, the
          words) is its own item in the row, 8px apart, wrapping as needed. */}
      {segs.map((seg, i) =>
        "br" in seg ? null : "chip" in seg ? (
          <KitChip key={i} name={seg.chip.name} color={seg.chip.color} />
        ) : seg.text.trim() === "" ? null : seg.bold ? (
          <b key={i} className="font-medium text-foreground">
            {seg.text.trim()}
          </b>
        ) : (
          <span key={i} className="min-w-0">
            {seg.text.trim()}
          </span>
        )
      )}
    </li>
  );
}

export function ApplyKitDialog({
  open,
  onOpenChange,
  ideaId,
  appliedKitId = null,
  onApplied,
}: ApplyKitDialogProps) {
  const [kits, setKits] = useState<KitWithSteps[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [applying, setApplying] = useState(false);
  const [selectedKitId, setSelectedKitId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState>({ status: "idle" });
  const [showFullList, setShowFullList] = useState(false);
  const previewRequest = useRef(0);
  const isMobile = useMediaQuery("(max-width: 767px)");
  const posthog = usePostHog();

  const loadKits = useCallback(() => {
    setLoading(true);
    setLoadError(false);
    setSelectedKitId(null);
    previewRequest.current++;
    setPreview({ status: "idle" });
    getActiveKitsWithSteps()
      .then(setKits)
      .catch(() => {
        setLoadError(true);
        toast.error("Failed to load project kits");
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!open) return;
    loadKits();
  }, [open, loadKits]);

  const selectedKit = kits.find((k) => k.id === selectedKitId) ?? null;
  const isCustom = selectedKit?.name === "Custom";

  // Card #443: as soon as a kit is picked, check what's already on this board
  // (a dry run that changes nothing). Apply stays off until the check works,
  // so nothing gets added twice.
  const loadPreview = useCallback(
    (kitId: string) => {
      const request = ++previewRequest.current;
      setPreview({ status: "loading" });
      setShowFullList(false);
      previewKit(ideaId, kitId)
        .then((data) => {
          if (previewRequest.current === request) setPreview({ status: "ready", data });
        })
        .catch(() => {
          if (previewRequest.current === request) setPreview({ status: "error" });
        });
    },
    [ideaId]
  );

  const handleSelect = useCallback(
    (kitId: string | null) => {
      setSelectedKitId(kitId);
      const kit = kits.find((k) => k.id === kitId);
      if (kitId && kit && kit.name !== "Custom") {
        loadPreview(kitId);
      } else {
        previewRequest.current++;
        setPreview({ status: "idle" });
      }
    },
    [kits, loadPreview]
  );

  // Every time Apply is off, the reason sits right beside it.
  const blockedReason =
    !selectedKit || isCustom
      ? null
      : preview.status === "loading" || preview.status === "idle"
        ? "Waiting for the check to finish."
        : preview.status === "error"
          ? "Apply is off until the check works, so nothing gets added twice."
          : preview.data.nothingToAdd
            ? "Nothing to add, so there's nothing to apply."
            : null;
  const canApply = !!selectedKitId && !isCustom && preview.status === "ready" && !blockedReason;

  const handleApply = async () => {
    if (!canApply) return;
    setApplying(true);
    try {
      const result = await applyKit(ideaId, selectedKitId!);

      posthog?.capture("kit_applied", {
        surface: "apply_kit_dialog",
        kit: selectedKit!.name,
        agents_created: result.agentsCreated,
        labels_created: result.labelsCreated,
      });

      // Card #443: the summary strip under the board tabs replaces the old
      // pop-ups, and lists anything that couldn't be added.
      saveKitSummary(result.summary);
      onOpenChange(false);
      onApplied?.(result);
    } catch (err) {
      if (isRedirect(err)) throw err;
      toast.error(
        "Couldn't finish applying the kit. Anything already added is kept. Try again: it only adds what's missing."
      );
    } finally {
      setApplying(false);
    }
  };

  const selectableKits = kits.filter((k) => k.name !== "Custom");

  const ready = preview.status === "ready" ? preview.data : null;
  const cardsSentence = ready ? cardsNoteSentence(ready.cards, isMobile) : null;
  const changes = ready ? kitChanges(ready, isMobile && !showFullList) : null;

  // Card #443: "What this changes on this board". Hidden on a brand-new board
  // (nothing there yet), so the window looks the same as before there.
  const changesSection =
    preview.status === "error" ? (
      <div className="flex items-start gap-2 rounded-md border border-rose-500/35 bg-rose-500/[0.07] px-3 py-[9px] text-xs text-rose-300">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
        <span>
          Couldn&apos;t check what&apos;s already on this board.{" "}
          <button
            type="button"
            onClick={() => selectedKitId && loadPreview(selectedKitId)}
            className="underline hover:text-rose-200"
          >
            Retry
          </button>
        </span>
      </div>
    ) : preview.status === "loading" || (ready && ready.hasExisting) ? (
      <section
        className="rounded-lg border border-border bg-muted/30 p-3"
        aria-label="What this changes on this board"
        aria-busy={preview.status === "loading"}
      >
        <div className="mb-2 text-xs font-semibold uppercase tracking-[0.05em] text-muted-foreground">
          {isMobile ? "What this changes" : "What this changes on this board"}
        </div>
        {!ready ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            Checking what&apos;s already on this board…
          </div>
        ) : ready.nothingToAdd ? (
          <div className="flex gap-2 text-xs text-muted-foreground">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            Nothing. Everything in this kit is already on this board.
          </div>
        ) : (
          <>
            {changes && changes.added.length > 0 && (
              <div className="mt-2">
                <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-blue-400">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Will be added
                </div>
                <ul>
                  {changes.added.map((segs, i) => (
                    <ChangeRow key={i} segs={segs} kind="new" />
                  ))}
                </ul>
              </div>
            )}
            {changes && changes.kept.length > 0 && (
              <div className="mt-2">
                <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  {isMobile ? "Already here, left alone" : "Already on this board, left as they are"}
                </div>
                <ul>
                  {changes.kept.map((segs, i) => (
                    <ChangeRow key={i} segs={segs} kind="on" />
                  ))}
                </ul>
              </div>
            )}
            {isMobile && (
              <p className="mt-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setShowFullList((v) => !v)}
                  className="text-violet-400 hover:text-violet-300"
                  aria-expanded={showFullList}
                >
                  {showFullList ? "Show counts only" : "Show the full list"}
                </button>
              </p>
            )}
          </>
        )}
      </section>
    ) : null;

  const body = loading ? (
    <div className="flex items-center justify-center py-8" aria-busy="true">
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      <span className="sr-only">Loading project kits</span>
    </div>
  ) : loadError ? (
    <div className="flex items-start gap-2 rounded-md border border-rose-500/35 bg-rose-500/[0.07] px-3 py-2.5 text-xs text-rose-300">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>
        Couldn&apos;t load project kits.{" "}
        <button
          type="button"
          onClick={loadKits}
          className="font-medium underline hover:text-rose-200"
        >
          Retry
        </button>
      </span>
    </div>
  ) : selectableKits.length === 0 ? (
    <div className="rounded-md border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">
      No project kits are available yet.
      <br />
      You can still set up agents and workflows manually.
    </div>
  ) : (
    <div className="space-y-3">
      <ProjectTypeSelector
        kits={selectableKits}
        selectedKitId={selectedKitId}
        onSelect={handleSelect}
        compact
        threeColumns
        surface="apply_kit_dialog"
        appliedKitId={appliedKitId}
      />
      {selectedKit && !isCustom && <KitPreview kit={selectedKit} />}
      {selectedKit && !isCustom && changesSection}
      {cardsSentence ? (
        <div className="flex items-start gap-2 rounded-md border border-blue-500/25 bg-blue-500/[0.06] px-3 py-[9px] text-xs text-blue-200">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-400" />
          <span>
            <strong className="font-semibold text-blue-100">No cards are added.</strong> {cardsSentence}
            {!isMobile && " Cards that already have a workflow keep it."}
          </span>
        </div>
      ) : (
        <div className="flex items-start gap-2 rounded-md border border-blue-500/25 bg-blue-500/[0.06] px-3 py-2.5 text-xs text-blue-200">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-400" />
          <span>
            <strong className="font-semibold">No tasks are added.</strong> This kit
            sets up your agents, workflows, labels and triggers only &mdash; your
            existing board tasks stay exactly as they are.
          </span>
        </div>
      )}
    </div>
  );

  const footer = (
    <>
      {blockedReason && (
        <span className="text-xs text-muted-foreground sm:mr-auto sm:self-center" data-testid="apply-kit-blocked-reason">
          {blockedReason}
        </span>
      )}
      <Button
        variant="outline"
        onClick={() => onOpenChange(false)}
        disabled={applying}
        className={cn(isMobile && "h-9")}
      >
        Cancel
      </Button>
      <Button onClick={handleApply} disabled={!canApply || applying} className={cn(isMobile && "h-9")}>
        {applying ? (
          <>
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            Applying {selectedKit?.name} kit...
          </>
        ) : selectedKit ? (
          `Apply ${selectedKit.name} Kit`
        ) : (
          "Select a kit"
        )}
      </Button>
    </>
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle className="flex items-center gap-2">
              <Package className="h-4 w-4" />
              Apply a Project Kit
            </DrawerTitle>
            <DrawerDescription>
              Choose a project type to set up agents, workflows, labels, and
              workflow triggers for this idea.
            </DrawerDescription>
          </DrawerHeader>
          <div className="px-4 pb-2 max-h-[60vh] overflow-y-auto">
            {body}
          </div>
          {/* Apply on top, then Cancel, then any reason Apply is off. */}
          <DrawerFooter className="flex-col-reverse">
            {footer}
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Card #443: 700 wide as in the design (the shared default held it at
          512), and it scrolls once the preview makes it taller than the screen. */}
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[700px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Package className="h-4 w-4" />
            Apply a Project Kit
          </DialogTitle>
          <DialogDescription>
            Choose a project type to set up agents, workflows, labels, and
            workflow triggers for this idea.
          </DialogDescription>
        </DialogHeader>
        {body}
        <DialogFooter>
          {footer}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
