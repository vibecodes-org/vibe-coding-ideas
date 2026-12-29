"use client";

// The search control in the top bar: the box, the magnifying-glass buttons and
// the Cmd/Ctrl+K shortcut. All of them open the same window.

import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useKeyboardShortcut } from "@/hooks/use-keyboard-shortcut";
import { isTerminalInput } from "@/lib/terminal/search-shortcut";
import { cn } from "@/lib/utils";

const GlobalSearchDialog = dynamic(
  () => import("./global-search-dialog").then((m) => m.GlobalSearchDialog),
  { ssr: false }
);

// Another window on screen. The team chat picture viewer only says "modal".
const OPEN_DIALOG = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[aria-modal="true"]',
].join(",");

const noChange = () => () => {};

/** "⌘K" or "Ctrl K". Null until the page is in the browser, which knows which. */
function useShortcutHint(): string | null {
  return useSyncExternalStore(
    noChange,
    () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"),
    () => null
  );
}

/** Opens a result. The label is what the search controls say until its page arrives. */
export type OpenResult = (href: string, label: string) => void;

/** The magnifying glass, or a spinner of the same size while a result opens. */
function SearchIcon({ opening, className }: { opening: string | null; className: string }) {
  return opening ? <Loader2 className={cn(className, "animate-spin")} /> : <Search className={className} />;
}

export function GlobalSearchBox({
  onClick,
  opening = null,
}: {
  onClick: () => void;
  opening?: string | null;
}) {
  const hint = useShortcutHint();
  return (
    <button
      type="button"
      onClick={onClick}
      className="@container flex h-9 w-full max-w-md items-center gap-2 overflow-hidden rounded-lg border border-border bg-muted/30 pl-3 pr-2 text-left text-sm text-muted-foreground outline-none transition-colors hover:bg-muted/60 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <SearchIcon opening={opening} className="h-4 w-4 shrink-0" />
      <span className="flex-1 truncate">{opening ?? "Search…"}</span>
      {hint && (
        // Dropped when the box is squeezed, so "Search…" is never cut short.
        <kbd className="hidden @min-[8.5rem]:block whitespace-nowrap rounded border border-border bg-muted px-1.5 py-1 font-sans text-[11px] font-medium leading-none">
          {hint}
        </kbd>
      )}
    </button>
  );
}

export function GlobalSearchIconButton({
  onClick,
  opening = null,
  className,
  showHint = false,
}: {
  onClick: () => void;
  opening?: string | null;
  className?: string;
  showHint?: boolean;
}) {
  const hint = useShortcutHint();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Search" className={cn(className)} onClick={onClick}>
          <SearchIcon opening={opening} className="h-5 w-5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{showHint && hint ? `Search (${hint})` : "Search"}</TooltipContent>
    </Tooltip>
  );
}

export function GlobalSearch({
  userId,
  open,
  onOpenChange,
  onOpenResult,
}: {
  userId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenResult: OpenResult;
}) {
  // The terminal the search was opened from, until its window has gone again.
  const fromTerminalRef = useRef<HTMLElement | null>(null);

  useKeyboardShortcut(
    "mod+k",
    useCallback(
      (event) => {
        if (document.querySelector(OPEN_DIALOG)) return;
        if (isTerminalInput(event.target)) {
          // The last window is still fading out, and would not take the keyboard.
          if (fromTerminalRef.current) return;
          // The window can take a moment to arrive. Take the keyboard off the
          // terminal now, so what is typed meanwhile never reaches the session.
          fromTerminalRef.current = event.target;
          event.target.blur();
        }
        onOpenChange(true);
      },
      [onOpenChange]
    ),
    { inTerminal: true }
  );

  // The window's code is fetched the first time it is opened.
  const [opened, setOpened] = useState(false);
  if (open && !opened) setOpened(true);

  return opened ? (
    <GlobalSearchDialog
      userId={userId}
      open={open}
      onOpenChange={onOpenChange}
      onOpenResult={onOpenResult}
      fromTerminalRef={fromTerminalRef}
    />
  ) : null;
}
