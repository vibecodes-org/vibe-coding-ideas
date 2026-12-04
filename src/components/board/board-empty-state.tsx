"use client";

import { Sparkles, LayoutList, Bot, Workflow, Package, ArrowRight } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { switchBoardTab } from "@/lib/board-tab-nav";

interface BoardEmptyStateContentProps {
  canUseAi: boolean;
  hasByokKey: boolean;
  starterCredits: number;
  onAiGenerate: () => void;
  onDismiss: () => void;
  onImport?: () => void;
  onApplyKit?: () => void;
  hasAgents?: boolean;
  hasWorkflows?: boolean;
  hasKit?: boolean;
}

/**
 * Editable empty-state content — designed to be rendered inside a Dialog
 * over the placeholder columns. No outer flex/center wrapper; the Dialog
 * primitive handles centring.
 */
export function BoardEmptyStateContent({
  canUseAi,
  hasByokKey,
  starterCredits,
  onAiGenerate,
  onDismiss,
  onImport,
  onApplyKit,
  hasAgents = false,
  hasWorkflows = false,
  hasKit = false,
}: BoardEmptyStateContentProps) {
  // AC-1 / AC-6: the "Apply a Kit" tile is a one-step bundle that only makes
  // sense before any setup exists. Hide it once the idea has any agents, any
  // workflows, or an applied kit.
  const showKitTile = !!onApplyKit && !hasAgents && !hasWorkflows && !hasKit;
  // Only show the agents/workflows tiles as SETUP actions (when they don't exist
  // yet). Once a kit has set them up, "Manage …" is config, not a get-started
  // step — so we replace those tiles with a single subtle note instead.
  const showAgentsTile = !hasAgents;
  const showWorkflowsTile = !hasWorkflows;
  const showSetupTiles = showAgentsTile || showWorkflowsTile || showKitTile;
  const showManageNote = hasAgents || hasWorkflows;

  return (
    <div className="text-center">
      <div className="mx-auto flex h-[72px] w-[72px] items-center justify-center rounded-full border-2 border-dashed border-violet-500/25 bg-violet-500/[0.06]">
        <Sparkles className="h-7 w-7 text-violet-400" />
      </div>
      <h3 className="mt-5 text-lg font-semibold">Get started with AI</h3>
      <p className="mt-2 text-sm text-muted-foreground">
        Let AI turn your idea into a full task board &mdash; columns, tasks, and
        labels, all in one click.
      </p>
      {canUseAi ? (
        <div className="mt-6">
          <Button
            size="lg"
            className="gap-2 bg-gradient-to-r from-violet-600 to-purple-600 text-white hover:brightness-110"
            onClick={onAiGenerate}
          >
            <Sparkles className="h-4 w-4" />
            AI Generate Tasks
          </Button>
          {!hasByokKey && starterCredits > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">
              {starterCredits} free credit{starterCredits !== 1 ? "s" : ""} available
            </p>
          )}
        </div>
      ) : (
        <div className="mt-6">
          <p className="text-xs text-muted-foreground">
            You&apos;ve used all 10 free AI credits. Add your API key in{" "}
            <Link href="/profile" className="text-primary hover:underline">
              profile settings
            </Link>{" "}
            for unlimited use.
          </p>
        </div>
      )}

      {showSetupTiles && (
      <div className="mt-7 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:max-w-sm sm:mx-auto">
        {showAgentsTile && (
        <button
          type="button"
          onClick={() => switchBoardTab("agents")}
          className="group rounded-lg border border-emerald-500/20 bg-emerald-500/[0.05] p-4 text-left transition-all hover:border-emerald-500/35 hover:bg-emerald-500/[0.1]"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15">
            <Bot className="h-4 w-4 text-emerald-400" />
          </div>
          <p className="mt-2.5 text-[13px] font-semibold text-emerald-400">Add AI Agents</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground leading-snug">Build your team to automate workflow steps</p>
          <ArrowRight className="mt-2 h-3.5 w-3.5 text-emerald-400/40 transition-transform group-hover:translate-x-0.5 group-hover:text-emerald-400/70" />
        </button>
        )}
        {showWorkflowsTile && (
        <button
          type="button"
          onClick={() => switchBoardTab("workflows")}
          className="group rounded-lg border border-amber-500/20 bg-amber-500/[0.05] p-4 text-left transition-all hover:border-amber-500/35 hover:bg-amber-500/[0.1]"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15">
            <Workflow className="h-4 w-4 text-amber-400" />
          </div>
          <p className="mt-2.5 text-[13px] font-semibold text-amber-400">Set Up Workflows</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground leading-snug">Define step-by-step processes for tasks</p>
          <ArrowRight className="mt-2 h-3.5 w-3.5 text-amber-400/40 transition-transform group-hover:translate-x-0.5 group-hover:text-amber-400/70" />
        </button>
        )}
        {showKitTile && (
          <button
            type="button"
            onClick={onApplyKit}
            aria-label="Apply a Kit — set up agents, workflows, labels and triggers"
            className="group rounded-lg border border-blue-500/20 bg-blue-500/[0.05] p-4 text-left transition-all hover:border-blue-500/35 hover:bg-blue-500/[0.1] sm:col-span-2"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-500/15">
              <Package className="h-4 w-4 text-blue-400" />
            </div>
            <p className="mt-2.5 text-[13px] font-semibold text-blue-400">Apply a Kit</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground leading-snug">Set up agents, workflows, labels &amp; triggers in one step &mdash; no tasks added</p>
            <ArrowRight className="mt-2 h-3.5 w-3.5 text-blue-400/40 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-400/70" />
          </button>
        )}
      </div>
      )}

      {showManageNote && (
        <p className="mt-6 text-xs text-muted-foreground">
          {/* Card #443: only say "Your kit" when a kit really was applied. */}
          {hasKit ? "Your kit already set up your " : "Your "}
          {hasAgents && (
            <button
              type="button"
              onClick={() => switchBoardTab("agents")}
              className="font-medium text-foreground underline-offset-2 hover:underline"
            >
              AI team
            </button>
          )}
          {hasAgents && hasWorkflows && " and "}
          {hasWorkflows && (
            <button
              type="button"
              onClick={() => switchBoardTab("workflows")}
              className="font-medium text-foreground underline-offset-2 hover:underline"
            >
              {hasKit ? "workflow" : "workflows"}
            </button>
          )}
          {hasKit ? (
            <> &mdash; manage anytime from the tabs above.</>
          ) : (
            <>{hasWorkflows ? " are" : " is"} set up. Manage {hasAgents && hasWorkflows ? "them" : "it"} from the tabs above.</>
          )}
        </p>
      )}

      <button
        type="button"
        className="mt-5 text-xs text-muted-foreground hover:text-foreground hover:underline transition-colors"
        onClick={onDismiss}
      >
        Skip &mdash; I&apos;ll add tasks manually
      </button>
      {onImport && (
        <button
          type="button"
          className="mt-1.5 block mx-auto text-xs text-muted-foreground hover:text-foreground hover:underline transition-colors"
          onClick={onImport}
        >
          Or import tasks from another tool (CSV, JSON)
        </button>
      )}
    </div>
  );
}

/**
 * Read-only viewers see this simpler centred message — no CTAs, no nudges.
 */
export function BoardEmptyStateReadOnly() {
  return (
    <div className="flex flex-1 items-center justify-center">
      <div className="text-center max-w-sm">
        <LayoutList className="mx-auto h-10 w-10 text-muted-foreground/50" />
        <p className="mt-3 text-sm text-muted-foreground">
          No tasks on this board yet. The project owner hasn&apos;t added tasks yet.
        </p>
      </div>
    </div>
  );
}
