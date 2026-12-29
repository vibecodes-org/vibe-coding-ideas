"use client";

// The search window: my boards, ideas and cards, as I type.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { usePathname } from "next/navigation";
import { Command as CommandPrimitive } from "cmdk";
import { Archive, ArrowRight, Lightbulb, Search, SquareKanban, X } from "lucide-react";
import { Command, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  MAX_CARDS,
  loadMyProjects,
  parseGlobalQuery,
  searchEverything,
  type MyProject,
  type SearchResults,
} from "@/lib/global-search";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/client";
import type { OpenResult } from "./global-search";
import { HighlightMatch } from "./highlight-match";

const DELAY_MS = 200;
const PUBLIC_VALUE = "public";

/** The reply to one search text. `results: null` means it failed. */
interface Outcome {
  text: string;
  results: SearchResults | null;
}

function firstValue({ boards, ideas, cards }: SearchResults): string {
  if (boards[0]) return `board:${boards[0].ideaId}`;
  if (ideas[0]) return `idea:${ideas[0].ideaId}`;
  if (cards[0]) return `card:${cards[0].id}`;
  return PUBLIC_VALUE;
}

/**
 * Escape held a little too long would repeat into the terminal that just got
 * the keyboard back, and interrupt its agent. The next real key press ends this.
 */
function dropHeldEscape() {
  function drop(event: globalThis.KeyboardEvent) {
    if (event.key === "Escape" && event.repeat) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else {
      window.removeEventListener("keydown", drop, true);
    }
  }
  window.addEventListener("keydown", drop, true);
}

export function GlobalSearchDialog({
  userId,
  open,
  onOpenChange,
  onOpenResult,
  fromTerminalRef,
}: {
  userId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenResult: OpenResult;
  /** The terminal Cmd+K was pressed in, if any. Cleared once this window has gone. */
  fromTerminalRef: RefObject<HTMLElement | null>;
}) {
  // Each opening starts empty, even if the last one is still fading out.
  const [opening, setOpening] = useState({ open, count: 0 });
  if (opening.open !== open) setOpening({ open, count: opening.count + (open ? 1 : 0) });

  const returnFocusTo = useRef<HTMLElement | null>(null);
  const leaving = useRef(false);

  // A terminal gets the keyboard back at once, not after the fade-out, or the
  // first letters typed into it would be lost.
  useEffect(() => {
    if (open || leaving.current || !fromTerminalRef.current) return;
    fromTerminalRef.current.focus({ preventScroll: true });
    dropHeldEscape();
  }, [open, fromTerminalRef]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="top-4 translate-y-0 gap-0 overflow-hidden p-0 sm:top-[12vh] sm:max-w-xl"
        onOpenAutoFocus={() => {
          returnFocusTo.current = document.activeElement as HTMLElement | null;
          leaving.current = false;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // After choosing a result, focus belongs to where we went.
          if (!leaving.current) (fromTerminalRef.current ?? returnFocusTo.current)?.focus({ preventScroll: true });
          fromTerminalRef.current = null;
        }}
      >
        <DialogTitle className="sr-only">Search</DialogTitle>
        <SearchPanel
          key={opening.count}
          userId={userId}
          close={() => onOpenChange(false)}
          onLeave={() => {
            leaving.current = true;
          }}
          onOpenResult={onOpenResult}
        />
      </DialogContent>
    </Dialog>
  );
}

function SearchPanel({
  userId,
  close,
  onLeave,
  onOpenResult,
}: {
  userId: string;
  close: () => void;
  onLeave: () => void;
  onOpenResult: OpenResult;
}) {
  const currentIdeaId = usePathname().match(/^\/ideas\/([^/]+)\/board/)?.[1] ?? null;
  const supabase = useMemo(() => createClient(), []);
  const projects = useRef<Promise<MyProject[]> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [input, setInput] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState("");

  const parsed = parseGlobalQuery(input);
  const { text } = parsed;
  const idle = parsed.kind === "idle";
  // Clearing the field forgets the last results.
  if (idle && outcome) setOutcome(null);

  useEffect(() => {
    const query = parseGlobalQuery(text);
    if (query.kind === "idle") return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        // Loaded once per opening. A failed load is tried again next time.
        projects.current ??= loadMyProjects(supabase, userId).catch((error) => {
          projects.current = null;
          throw error;
        });
        const results = await searchEverything(
          supabase,
          { projects: await projects.current, query, currentIdeaId },
          controller.signal
        );
        if (controller.signal.aborted) return;
        setOutcome({ text: query.text, results });
        setSelected(firstValue(results));
      } catch (error) {
        if (controller.signal.aborted) return;
        logger.error("Global search failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        setOutcome({ text: query.text, results: null });
      }
    }, DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, attempt, userId, currentIdeaId, supabase]);

  /** The results on screen answer an earlier version of the text. */
  const stale = outcome !== null && outcome.text !== text;
  // A failure for earlier text is not worth showing while the next search runs.
  const failed = outcome !== null && !stale && outcome.results === null;
  const results = idle ? null : (outcome?.results ?? null);
  const loading = !idle && !failed && !results;
  const empty =
    results !== null && results.boards.length + results.ideas.length + results.cards.length === 0;

  const answered = results ? parseGlobalQuery(outcome!.text) : null;
  const words = answered?.kind === "text" ? answered.words : [];

  function go(href: string, label = "Opening…") {
    onLeave();
    close();
    onOpenResult(href, label);
  }

  function retry() {
    setOutcome(null);
    setAttempt((n) => n + 1);
    inputRef.current?.focus();
  }

  // The list treats Enter as "open the highlighted row"; buttons need their own.
  function keepEnter(event: KeyboardEvent) {
    if (event.key === "Enter") event.stopPropagation();
  }

  return (
    <Command
      shouldFilter={false}
      label="Search boards, ideas and cards"
      value={selected}
      onValueChange={setSelected}
      onKeyDown={(event) => {
        if (event.key === "Enter" && stale) event.preventDefault();
      }}
      className="h-auto bg-card"
    >
      <div className="flex h-12 items-center gap-2 border-b border-border px-3">
        <Search className="size-4 shrink-0 opacity-50" />
        <CommandPrimitive.Input
          ref={inputRef}
          value={input}
          onValueChange={setInput}
          placeholder="Search boards, ideas and cards"
          className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
        <kbd className="hidden rounded border border-border bg-muted px-1.5 py-1 font-sans text-[11px] font-medium leading-none text-muted-foreground md:inline-block">
          Esc
        </kbd>
        <button
          type="button"
          aria-label="Close"
          onClick={close}
          onKeyDown={keepEnter}
          className="-mr-1.5 flex size-9 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:hidden"
        >
          <X className="size-4 opacity-70" />
        </button>
      </div>

      {idle && (
        <Message title="Find a board, idea or card">Type a few words, or a card number like #42.</Message>
      )}

      {loading && (
        <div role="status" aria-label="Searching" className="py-px">
          {["w-3/5", "w-4/5", "w-[45%]"].map((width) => (
            <div key={width} className={`mx-3 my-[15px] h-3.5 animate-pulse rounded bg-muted ${width}`} />
          ))}
        </div>
      )}

      {failed && (
        <Message title="Search didn’t work" role="alert">
          Your boards are fine. Check your connection and try again.
          <br />
          <button
            type="button"
            onClick={retry}
            onKeyDown={keepEnter}
            className="mt-3 h-8 rounded-lg border border-border px-3 text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            Try again
          </button>
        </Message>
      )}

      {empty && (
        <Message title={`Nothing found for “${outcome!.text}”`} role="status">
          {answered?.kind === "number"
            ? "None of your boards has a card with that number."
            : "Check the spelling or try fewer words."}
        </Message>
      )}

      <CommandList className="max-h-none overflow-visible">
        {results && !empty && (
          <div className="max-h-[min(60dvh,460px)] scroll-py-1 overflow-y-auto p-1">
            {results.boards.length > 0 && (
              <Group heading="Boards">
                {results.boards.map((board) => (
                  <Row
                    key={board.ideaId}
                    value={`board:${board.ideaId}`}
                    onSelect={() => go(`/ideas/${board.ideaId}/board?tab=board&open=${Date.now()}`)}
                  >
                    <SquareKanban />
                    <Title title={board.title} words={words} />
                  </Row>
                ))}
              </Group>
            )}
            {results.ideas.length > 0 && (
              <Group heading="Ideas">
                {results.ideas.map((idea) => (
                  <Row
                    key={idea.ideaId}
                    value={`idea:${idea.ideaId}`}
                    onSelect={() => go(`/ideas/${idea.ideaId}`)}
                  >
                    <Lightbulb className="text-[#fbbf24]" />
                    <Title
                      title={idea.title}
                      words={words}
                      detail={idea.inDescription ? "Found in the description" : null}
                    />
                  </Row>
                ))}
              </Group>
            )}
            {results.cards.length > 0 && (
              <Group heading="Cards">
                {results.cards.map((card) => (
                  <Row
                    key={card.id}
                    value={`card:${card.id}`}
                    // `open` changes every time, so the same card opens again.
                    onSelect={() =>
                      go(`/ideas/${card.ideaId}/board?taskId=${card.id}&open=${Date.now()}`, `Opening #${card.number}…`)
                    }
                  >
                    <span className="min-w-[38px] shrink-0 text-xs tabular-nums text-muted-foreground">
                      #{card.number}
                    </span>
                    <Title
                      title={card.title}
                      words={words}
                      detail={
                        card.inDescription
                          ? `${card.boardTitle} · Found in the description`
                          : card.boardTitle
                      }
                    />
                    {card.archived && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        <Archive className="size-3" />
                        Archived
                      </span>
                    )}
                  </Row>
                ))}
              </Group>
            )}
            {results.moreCards && (
              <p className="px-2 py-2 text-xs text-muted-foreground">
                Showing the first {MAX_CARDS} cards. Add a word to narrow it down.
              </p>
            )}
          </div>
        )}

        {results && parsed.kind === "text" && (
          <div className="border-t border-border p-1">
            <Row value={PUBLIC_VALUE} onSelect={() => go(`/ideas?view=all&visibility=public&q=${encodeURIComponent(text)}`)}>
              <Search />
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                Search public ideas for “{text}”
              </span>
              <ArrowRight />
            </Row>
          </div>
        )}
      </CommandList>
    </Command>
  );
}

function Message({ title, role, children }: { title: string; role?: string; children: ReactNode }) {
  return (
    <div role={role} className="break-words px-5 py-7 text-center text-sm text-muted-foreground">
      <p className="mb-1 font-medium text-foreground">{title}</p>
      {children}
    </div>
  );
}

function Group({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <CommandGroup
      heading={heading}
      className="p-0 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:pt-2"
    >
      {children}
    </CommandGroup>
  );
}

function Row({
  value,
  onSelect,
  children,
}: {
  value: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <CommandItem
      value={value}
      onSelect={onSelect}
      className="min-h-11 cursor-pointer gap-2.5 rounded-md p-2 data-[selected=true]:bg-muted data-[selected=true]:text-foreground"
    >
      {children}
    </CommandItem>
  );
}

/** A result's name, cut with "…" when long, over an optional second line. */
function Title({ title, words, detail }: { title: string; words: string[]; detail?: string | null }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate">
        <HighlightMatch text={title} words={words} />
      </span>
      {detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}
    </span>
  );
}
