// Board freeze recorder (card 677c6ddf). A RECORDER, NOT A FIX: when a board
// stops responding it writes one report saying what the page was doing.
// How it decides, and what it deliberately ignores: docs/notes/677c6ddf.md.
//
// It reports four things:
// - dead_click: a click on something clickable changed nothing on screen.
// - focus_taken: a click put the cursor in a card, and the terminal took it away.
// - locked_up: the page was too busy to respond for 5 of the last 10 seconds.
// - locked_up_until_reload: it never came back, noticed on the next page load.
//
// It never records text from the page. report.ts is the full list of fields.

import { requestSnapshot, requestsStarted, watchRequests } from "./requests";
import { queueReport, sendQueued, stopSending } from "./send";
import type { FocusWord, FreezeKind, FreezeReport, Place } from "./report";

/** How long a click may go without any change on screen. */
export const QUIET_MS = 3_000;
/** The same, when the click did send a request or change the address. */
export const BUSY_MS = 8_000;
const FOCUS_WATCH_MS = 1_500;
const LOCK_WINDOW_MS = 10_000;
export const LOCK_BUSY_MS = 5_000;
const BEAT_MS = 2_000;
const BEAT_KEY = "vc-board-freeze-beat";
/** A reload this soon after the last beat is just a reload. */
const MIN_SILENT_MS = 5_000;
const MAX_SILENT_MS = 10 * 60_000;
/** Where a click still waiting for its answer is kept across a hard refresh. */
const PENDING_KEY = "vc-board-freeze-pending";
const MIN_PENDING_MS = 1_000;
const MAX_PENDING_AGE_MS = 60_000;
/** Scrolling or moving the cursor this soon after the person acts is their doing. */
const OWN_SCROLL_MS = 1_000;
const OWN_FOCUS_MS = 100;
/** Nothing running for this long, with the board on screen, means the laptop slept. */
const SLEEP_GAP_MS = 20_000;
/** Hidden pages get their timers only about once a minute, so there it takes longer to mean anything. */
const HIDDEN_SLEEP_GAP_MS = 90_000;
const MIN_BETWEEN_MS = 60_000;
const MAX_PER_PAGE = 5;

const CLICKABLE =
  "a[href],button,summary,[role=button],[role=link],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=tab],[role=option],[role=switch],[role=checkbox]";
const NATIVE = "input,select,textarea,label,option,video,audio,iframe,[contenteditable=''],[contenteditable=true]";
const DIALOG = "[role=dialog],[role=alertdialog]";
const MENU = "[role=menu],[role=listbox],[data-radix-popper-content-wrapper]";
const TERMINAL = "[data-terminal-dock],.xterm";
/** The pop-up messages in the corner ("Copied"). They sit outside any open card. */
const MESSAGES = "section[aria-live]";
const TOOLTIP = "[role=tooltip],[data-slot=tooltip-content]";

export interface Probe {
  (): Promise<{ screenUpdates: boolean; backgroundUpdates: boolean }>;
}

// Limits and clocks live for the whole page load, across board switches.
let reportsMade = 0;
let lastReportAt = -Infinity;
let lastWakeAt: number | undefined;
let wakeUncertain = false;
// These use the wall clock: the page's own clock can stop while a laptop sleeps.
let hiddenSince: number | undefined;
let hiddenMs: number | undefined;
/** The longest time nothing ran, since the board was last hidden (or opened). */
let longestGapMs = 0;
let lastOnlineAt: number | undefined;
let lastVisibleAt: number | undefined;

const now = () => performance.now();
const asElement = (t: EventTarget | Node | null): Element | null =>
  t instanceof Element ? t : t instanceof Node ? t.parentElement : null;

function place(el: Element | null): Place {
  if (!el || el === document.body || el === document.documentElement) return "page";
  if (el.closest(TERMINAL)) return "terminal";
  if (el.closest(MENU)) return "menu";
  if (el.closest(DIALOG)) return "dialog";
  if (el.closest("aside")) return "chat";
  if (el.closest("header")) return "header";
  if (el.closest("main")) return "board";
  return "other";
}

function focusWord(el: Element | null): FocusWord {
  if (!el || el === document.body || el === document.documentElement) return "none";
  const typing = el.matches("input,textarea,[contenteditable=''],[contenteditable=true]");
  return typing ? `${place(el)}:typing` : place(el);
}

/** How far everything around this element is scrolled. */
function scrolledTo(el: Element): Map<EventTarget, string> {
  const at = new Map<EventTarget, string>();
  for (let e: Element | null = el; e; e = e.parentElement) at.set(e, `${e.scrollLeft},${e.scrollTop}`);
  return at;
}

const ignoresPointer = (el: Element) => getComputedStyle(el).pointerEvents === "none";
const isShown = (el: Element) => el.getAttribute("data-state") !== "closed";

/** The page is set to ignore clicks and nothing that should take them is open. */
function pageIgnoresClicks(): boolean {
  const layers = [...document.querySelectorAll(`${DIALOG},${MENU}`)].filter(isShown);
  if (layers.length) return layers.every(ignoresPointer);
  return ignoresPointer(document.body);
}

/** The thing a person would expect to react, or null when nothing should. */
function clickableFor(target: Element): Element | null {
  if (target.closest(TERMINAL) || target.closest(NATIVE)) return null;
  const el = target.closest(CLICKABLE) ?? (getComputedStyle(target).cursor === "pointer" ? target : null);
  if (!el) return null;
  if (el.matches(":disabled")) return null;
  // Drag handles only react to dragging.
  if (/^grab/.test(getComputedStyle(el).cursor)) return null;
  // dnd-kit marks a card that can't be dragged as disabled; it still opens.
  if (el.getAttribute("aria-disabled") === "true" && !el.hasAttribute("aria-roledescription")) return null;
  // Already chosen: clicking again rightly does nothing.
  if (el.matches("[aria-selected=true],[aria-current]:not([aria-current=false]),[role=tab][data-state=active]")) return null;
  // Hovering had already opened this sub-menu.
  if (el.matches("[role=menuitem][aria-expanded=true]")) return null;
  if (el instanceof HTMLAnchorElement) {
    const to = new URL(el.href, window.location.href);
    const elsewhere = to.origin !== window.location.origin || el.hasAttribute("download") || (el.target && el.target !== "_self");
    const samePage = to.pathname === window.location.pathname && to.search === window.location.search;
    if (elsewhere || samePage) return null;
  }
  return el;
}

/** Did this change come from the page reacting, rather than from something that always moves? */
function isReaction(m: MutationRecord, dialog: Element | null): boolean {
  const el = asElement(m.target);
  if (!el || el.closest(TERMINAL) || el.closest(TOOLTIP) || el.closest("head")) return false;
  if (m.type === "childList") {
    const nodes = [...m.addedNodes, ...m.removedNodes];
    const noise = (n: Node) =>
      n instanceof Element && (n.matches("script,style,link,next-route-announcer") || !!n.querySelector(TOOLTIP) || n.matches(TOOLTIP));
    if (nodes.every(noise)) return false;
    // Menus, dialogs and messages are added straight to the body.
    if (el === document.body) return true;
  } else if (m.type === "attributes") {
    if (el === document.body || el === document.documentElement) return false;
    if (m.attributeName === "aria-describedby") return false;
    if (m.attributeName === "data-state" && el.matches("[data-slot=tooltip-trigger]")) return false;
  }
  // Behind an open card the board keeps moving by itself, so only the card counts.
  return dialog ? dialog.contains(el) || !!el.closest(MESSAGES) : true;
}

function surroundings(): Partial<FreezeReport> {
  const t = now();
  const ago = (at: number | undefined) => (at === undefined ? undefined : Math.round((t - at) / 1000));
  const dock = document.querySelector("[data-terminal-dock]");
  const dialogs = [...document.querySelectorAll(DIALOG)].filter(isShown).length;
  return {
    ...requestSnapshot(),
    terminalPresent: !!dock,
    terminalOpen: dock?.getAttribute("data-terminal-dock") === "open",
    cardOpen: dialogs > 0 && new URLSearchParams(window.location.search).has("taskId"),
    dialogsOpen: dialogs,
    menusOpen: [...document.querySelectorAll("[role=menu],[role=listbox]")].filter(isShown).length,
    dragging: !!document.querySelector("[aria-pressed=true][aria-roledescription]"),
    online: navigator.onLine,
    secondsSinceWake: ago(lastWakeAt),
    wakeUncertain: wakeUncertain || undefined,
    hiddenSeconds: hiddenMs === undefined ? undefined : Math.round(hiddenMs / 1000),
    longestGapSeconds: Math.round(longestGapMs / 1000),
    secondsSinceOnline: ago(lastOnlineAt),
    secondsSinceVisible: ago(lastVisibleAt),
    pageAgeSeconds: Math.round(t / 1000),
  };
}

function report(kind: FreezeKind, path: string, details: Partial<FreezeReport>): boolean {
  if (reportsMade >= MAX_PER_PAGE || now() - lastReportAt < MIN_BETWEEN_MS) return false;
  reportsMade++;
  lastReportAt = now();
  queueReport({ id: Math.random().toString(36).slice(2, 12).padEnd(6, "0"), kind, path, at: Date.now(), ...details });
  return true;
}

interface Watch {
  clicked: Element;
  details: Partial<FreezeReport>;
  startedAt: number;
  address: string;
  requests: number;
  clicks: number;
  reachedPage: boolean;
  trail: FocusWord[];
  scrolled: Map<EventTarget, string>;
  /** When the person last did something else, after the click. */
  actedAt: number;
  timer: ReturnType<typeof setTimeout>;
  observer: MutationObserver;
}

interface Beat {
  at: number;
  path: string;
  showing: boolean;
  state: Partial<FreezeReport>;
}

interface LongFrameScript {
  duration: number;
  pauseDuration?: number;
  sourceURL?: string;
  sourceFunctionName?: string;
  invokerType?: string;
}

function scriptName(url: string | undefined): string | undefined {
  if (!url) return undefined;
  if (/^[a-z]+-extension:/.test(url)) return "extension";
  try {
    const u = new URL(url, window.location.href);
    return u.origin === window.location.origin && u.pathname.startsWith("/_next/") ? u.pathname : "other";
  } catch {
    return "other";
  }
}

/**
 * Start recording for one board. Returns the function that stops it.
 * isRealClick is there for unit tests, which can't make a click the browser vouches for.
 */
export function startBoardFreezeRecorder(boardId: string, probe: Probe, isRealClick = (e: MouseEvent) => e.isTrusted): () => void {
  const path = `/ideas/${boardId}/board`;
  const cleanups: (() => void)[] = [];
  let stopped = false;
  const listen = (on: EventTarget, type: string, fn: (e: never) => void, opts: AddEventListenerOptions = {}) => {
    on.addEventListener(type, fn as EventListener, { passive: true, ...opts });
    cleanups.push(() => on.removeEventListener(type, fn as EventListener, opts));
  };

  watchRequests();

  // --- Dead clicks ------------------------------------------------------
  let watch: Watch | null = null;
  let press: { x: number; y: number; focus: FocusWord } | null = null;
  let cardClickAt = -Infinity;
  let lastClickAt: number | undefined;

  const endWatch = () => {
    if (!watch) return;
    clearTimeout(watch.timer);
    watch.observer.disconnect();
    watch = null;
  };

  const clickDetails = (w: Watch): Partial<FreezeReport> => ({
    ...w.details,
    ...surroundings(),
    waitedMs: now() - w.startedAt,
    clicksWhileWaiting: w.clicks - 1,
    clickSwallowed: !w.reachedPage,
    addressChanged: window.location.href !== w.address,
    requestSent: requestsStarted() > w.requests,
    focusAfter: focusWord(document.activeElement),
    focusTrail: w.trail.length ? w.trail : undefined,
  });

  const judge = async (dueAt: number) => {
    const w = watch;
    if (!w) return;
    // Very late: the page was locked up, which the lock-up report covers.
    if (now() - dueAt > 1_000) return endWatch();
    const details = clickDetails(w);
    const rest = BUSY_MS - (now() - w.startedAt);
    if ((details.addressChanged || details.requestSent) && rest > 0) {
      w.timer = setTimeout(() => void judge(dueAt + rest), rest);
      return;
    }
    endWatch();
    const alive = await probe();
    if (!stopped) report("dead_click", path, { ...details, ...alive });
  };

  // What the person does after the click isn't the page responding to it.
  const acted = () => { if (watch) watch.actedAt = now(); };
  listen(window, "wheel", acted, { capture: true });
  listen(window, "touchmove", acted, { capture: true });

  listen(window, "pointerdown", (e: PointerEvent) => {
    acted();
    press = { x: e.clientX, y: e.clientY, focus: focusWord(document.activeElement) };
    cardClickAt = -Infinity;
  }, { capture: true });
  listen(window, "keydown", () => {
    acted();
    cardClickAt = -Infinity;
  }, { capture: true });

  // Capture on window sees the click even if something cancels it further in.
  listen(window, "click", (e: MouseEvent) => {
    // A button that opens the file chooser clicks a hidden file box by script.
    if (e.target instanceof HTMLInputElement && e.target.type === "file") return endWatch();
    if (!isRealClick(e) || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const target = asElement(e.target);
    if (!target) return;
    lastClickAt = now();
    const dialog = target.closest(DIALOG);
    if (dialog) cardClickAt = lastClickAt;
    if (watch) {
      watch.clicks++;
      return;
    }
    const dragged = press && e.detail > 0 && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5;
    if (dragged || window.getSelection()?.isCollapsed === false) return;

    let clicked = clickableFor(target);
    let ignoring = false;
    if (!clicked && (target === document.documentElement || target === document.body || target.matches("[data-slot=dialog-overlay]"))) {
      ignoring = pageIgnoresClicks();
      if (ignoring) clicked = target;
    }
    if (!clicked) return;

    const startedAt = lastClickAt;
    const observer = new MutationObserver((list) => {
      if (list.some((m) => isReaction(m, dialog))) endWatch();
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    watch = {
      clicked,
      startedAt,
      address: window.location.href,
      requests: requestsStarted(),
      clicks: 1,
      reachedPage: false,
      trail: [],
      scrolled: scrolledTo(target),
      actedAt: -Infinity,
      observer,
      timer: setTimeout(() => void judge(startedAt + QUIET_MS), QUIET_MS),
      details: {
        clickedTag: clicked.tagName.toLowerCase(),
        clickedRole: clicked.getAttribute("role") ?? undefined,
        clickedSlot: clicked.getAttribute("data-slot") ?? undefined,
        clickedPlace: place(clicked),
        pageIgnoringClicks: ignoring,
        focusBefore: press?.focus ?? focusWord(document.activeElement),
      },
    };
  }, { capture: true });

  listen(document, "click", () => {
    if (watch) watch.reachedPage = true;
  });

  // Scrolling to something, or opening a file window or another app, is a response.
  listen(window, "scroll", (e: Event) => {
    const el = e.target === document ? document.scrollingElement : asElement(e.target);
    if (!watch || !el || el.closest(TERMINAL) || now() - watch.actedAt < OWN_SCROLL_MS) return;
    // A scroll from just before the click can be announced just after it.
    if (watch.scrolled.get(el) !== `${el.scrollLeft},${el.scrollTop}`) endWatch();
  }, { capture: true });
  listen(window, "blur", endWatch);

  // --- The terminal taking the cursor -----------------------------------
  let typingInCard = false;
  listen(window, "focusin", (e: FocusEvent) => {
    const el = asElement(e.target);
    const word = focusWord(el);
    if (watch) {
      if (watch.trail.length < 6) watch.trail.push(word);
      const own = now() - watch.actedAt < OWN_FOCUS_MS;
      if (el && el !== watch.clicked && !own && !el.closest(TERMINAL)) endWatch();
    }
    if (now() - cardClickAt > FOCUS_WATCH_MS) {
      typingInCard = false;
      return;
    }
    if (word === "dialog:typing") typingInCard = true;
    else if (typingInCard && el?.closest(TERMINAL)) {
      typingInCard = false;
      report("focus_taken", path, { ...surroundings(), focusBefore: "dialog:typing", focusAfter: word, msSinceClick: now() - cardClickAt });
    }
  }, { capture: true });

  // --- Lock-ups -----------------------------------------------------------
  let busy: { end: number; ms: number; script?: LongFrameScript }[] = [];
  let lockTimer: ReturnType<typeof setTimeout> | undefined;
  let inLock = false;
  /** Whether this browser times busy work, which is how a lock-up is told from a sleep. */
  let timesBusy = false;

  const noteBusy = (end: number, ms: number, script?: LongFrameScript) => {
    if (ms <= 0 || document.visibilityState !== "visible") return;
    busy = [...busy.filter((b) => end - b.end < LOCK_WINDOW_MS), { end, ms, script }];
    const total = busy.reduce((sum, b) => sum + b.ms, 0);
    if (total < LOCK_BUSY_MS) {
      if (total < LOCK_BUSY_MS / 5) inLock = false;
      return;
    }
    if (inLock) return;
    inLock = true;
    endWatch();
    // Let the burst finish so the report carries the whole of it.
    clearTimeout(lockTimer);
    lockTimer = setTimeout(() => {
      const worst = busy.reduce((a, b) => (b.ms > a.ms ? b : a));
      report("locked_up", path, {
        ...surroundings(),
        focusNow: focusWord(document.activeElement),
        busyMs: busy.reduce((sum, b) => sum + b.ms, 0),
        longestMs: worst.ms,
        script: scriptName(worst.script?.sourceURL),
        scriptFunction: worst.script?.sourceFunctionName || undefined,
        trigger: worst.script?.invokerType,
        msSinceClick: lastClickAt === undefined ? undefined : now() - lastClickAt,
      });
    }, 500);
  };

  try {
    const longFrames = PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame");
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const frame = entry as PerformanceEntry & { blockingDuration?: number; scripts?: LongFrameScript[] };
        const scripts = frame.scripts ?? [];
        // A browser message box ("Are you sure?") waits for the person; that isn't a lock-up.
        const paused = scripts.reduce((sum, s) => sum + (s.pauseDuration ?? 0), 0);
        const worst = scripts.length ? scripts.reduce((a, b) => (b.duration > a.duration ? b : a)) : undefined;
        noteBusy(entry.startTime + entry.duration, (frame.blockingDuration ?? entry.duration) - paused, worst);
      }
    });
    observer.observe({ type: longFrames ? "long-animation-frame" : "longtask" });
    timesBusy = longFrames || !!PerformanceObserver.supportedEntryTypes?.includes("longtask");
    cleanups.push(() => observer.disconnect());
  } catch {
    /* not supported: the reload check below still works */
  }

  // --- Locked up until a reload, sleep and wake ---------------------------
  let beatWall = Date.now();
  let beatShowing = false;
  const writeBeat = (showing: boolean) => {
    beatWall = Date.now();
    beatShowing = showing;
    try {
      const beat: Beat = { at: Date.now(), path, showing, state: showing ? { ...surroundings(), focusNow: focusWord(document.activeElement) } : {} };
      if (showing && lastClickAt !== undefined) beat.state.msSinceClick = now() - lastClickAt;
      window.sessionStorage.setItem(BEAT_KEY, JSON.stringify(beat));
    } catch {
      /* storage blocked: only the reload check is lost */
    }
  };

  try {
    const last = JSON.parse(window.sessionStorage.getItem(BEAT_KEY) ?? "null") as Beat | null;
    const discarded = (document as Document & { wasDiscarded?: boolean }).wasDiscarded === true;
    // Only a beat left by an earlier page load counts, never this one's.
    if (last?.showing && !discarded && last.at < performance.timeOrigin) {
      const silentMs = performance.timeOrigin - last.at;
      if (silentMs >= MIN_SILENT_MS && silentMs <= MAX_SILENT_MS) {
        report("locked_up_until_reload", last.path, { ...last.state, silentMs });
      }
    }
  } catch {
    /* unreadable: nothing to report */
  }

  // A hard refresh while a click was still waiting: the last page load kept it.
  try {
    const pending = window.sessionStorage.getItem(PENDING_KEY);
    window.sessionStorage.removeItem(PENDING_KEY);
    const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    if (pending && entry?.type === "reload") {
      const kept = JSON.parse(pending) as { at: number; path: string; details: Partial<FreezeReport> };
      if (performance.timeOrigin - kept.at < MAX_PENDING_AGE_MS) report("dead_click", kept.path, { ...kept.details, reloadedWhileWaiting: true });
    }
  } catch {
    /* storage blocked or unreadable: nothing to report */
  }
  const keepPending = () => {
    if (!watch || now() - watch.startedAt < MIN_PENDING_MS) return;
    try {
      window.sessionStorage.setItem(PENDING_KEY, JSON.stringify({ at: Date.now(), path, details: clickDetails(watch) }));
    } catch {
      /* storage blocked: this one is lost */
    }
  };

  // Leaving normally marks the page as fine. But if it was locked right up to
  // now, leave the last sign of life in place so the next load reports it.
  const leave = () => {
    if (beatShowing && Date.now() - beatWall > MIN_SILENT_MS) return;
    writeBeat(false);
  };

  let tickWall = Date.now();
  if (document.visibilityState === "visible") hiddenSince = undefined;
  else hiddenSince ??= Date.now();

  // A long time with nothing running means the laptop slept. The timer below and the
  // page being hidden or shown all check, as any of them can be first to run on waking.
  const lookForSleep = () => {
    const silent = Math.max(0, Date.now() - tickWall);
    tickWall = Date.now();
    longestGapMs = Math.max(longestGapMs, silent);
    const gap = silent - BEAT_MS;
    const hidden = hiddenSince !== undefined || document.visibilityState !== "visible";
    if (gap <= (hidden ? HIDDEN_SLEEP_GAP_MS : SLEEP_GAP_MS)) return;
    const worked = busy.filter((b) => now() - b.end < gap + LOCK_WINDOW_MS).reduce((sum, b) => sum + b.ms, 0);
    if (worked >= gap / 2) return;
    lastWakeAt = now();
    // Hidden, the browser may have suspended just this tab. Without timings, it may have been a lock-up.
    wakeUncertain = hidden || !timesBusy;
  };

  const tick = () => {
    lookForSleep();
    if (document.visibilityState === "visible") writeBeat(true);
    else if (beatShowing) writeBeat(false);
  };
  const beatTimer = setInterval(tick, BEAT_MS);
  writeBeat(document.visibilityState === "visible");

  listen(document, "visibilitychange", () => {
    endWatch();
    if (document.visibilityState === "visible") {
      lastVisibleAt = now();
      lookForSleep();
      if (hiddenSince !== undefined) hiddenMs = Math.max(0, Date.now() - hiddenSince);
      hiddenSince = undefined;
      writeBeat(true);
    } else {
      hiddenSince = Date.now();
      longestGapMs = 0;
      lookForSleep();
      leave();
    }
  });
  listen(window, "pagehide", () => {
    keepPending();
    endWatch();
    leave();
  });
  listen(window, "pageshow", () => writeBeat(document.visibilityState === "visible"));
  listen(window, "online", () => {
    lastOnlineAt = now();
    void sendQueued();
  });

  void sendQueued();

  return () => {
    stopped = true;
    endWatch();
    clearInterval(beatTimer);
    clearTimeout(lockTimer);
    stopSending();
    writeBeat(false);
    for (const fn of cleanups) fn();
  };
}

export function resetRecorderForTests() {
  reportsMade = 0;
  lastReportAt = -Infinity;
  lastWakeAt = lastOnlineAt = lastVisibleAt = hiddenSince = hiddenMs = undefined;
  wakeUncertain = false;
  longestGapMs = 0;
}
