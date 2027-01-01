// Counts what the page is waiting for: page requests (navigation and refresh)
// and saves (server actions). Part of the board freeze recorder (card 677c6ddf).
//
// window.fetch is wrapped once, however many boards are opened; the wrapper hands
// back the very same promise, so callers see no difference. Only the kind of request
// and its timing are kept, never an address or a body.

type Kind = "page" | "save" | "other";

interface Waiting {
  kind: Kind;
  startedAt: number;
  /** Full address, used only to match the browser's "finished" entry. Never reported. */
  url: string;
  pageAddress: string;
  replied: boolean;
}

/** A reply whose "finished" entry never shows up is forgotten after this long. */
const REPLY_LIMIT_MS = 10 * 60_000;

let waiting = new Set<Waiting>();
let started = 0;
/** The fetch our wrapper sits on. Set once ours is in place. */
let plainFetch: typeof fetch | null = null;
let listening = false;

function header(input: RequestInfo | URL, init: RequestInit | undefined, name: string): string | null {
  const h = init?.headers ?? (input instanceof Request ? input.headers : undefined);
  return h ? new Headers(h).get(name) : null;
}

function kindOf(input: RequestInfo | URL, init?: RequestInit): Kind | null {
  if (header(input, init, "next-action")) return "save";
  if (header(input, init, "rsc")) {
    // Next fetches pages ahead of time in the background; nobody is waiting for those.
    return header(input, init, "next-router-prefetch") || header(input, init, "next-router-segment-prefetch") ? null : "page";
  }
  return "other";
}

function track(input: RequestInfo | URL, init: RequestInit | undefined, reply: Promise<Response>) {
  const kind = kindOf(input, init);
  if (!kind) return;
  const entry: Waiting = {
    kind,
    startedAt: performance.now(),
    url: new URL(input instanceof Request ? input.url : String(input), window.location.href).href,
    pageAddress: window.location.href,
    replied: false,
  };
  waiting.add(entry);
  if (kind !== "other") started++;
  reply.then(
    (res) => {
      if (!res?.body || kind === "other") waiting.delete(entry);
      else entry.replied = true;
    },
    () => waiting.delete(entry),
  );
}

/**
 * Safe to call more than once. Another tool may have put its own wrapper on top
 * of ours since, so looking at window.fetch can't tell whether ours is there:
 * adding it again would count every request twice. Only when the fetch below
 * ours is back in place has ours certainly been taken off.
 */
export function watchRequests() {
  const current = window.fetch;
  if (!current || (plainFetch && current !== plainFetch)) return;
  plainFetch = current;
  window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
    const reply = current.apply(this ?? window, args);
    try {
      track(args[0], args[1], reply);
    } catch {
      /* the count is best effort; the request itself is untouched */
    }
    return reply;
  } as typeof fetch;

  if (listening) return;
  listening = true;
  // The browser adds a "resource" entry once a reply has fully arrived.
  try {
    new PerformanceObserver((list) => {
      for (const done of list.getEntries()) {
        for (const w of waiting) {
          if (w.replied && w.url === done.name && done.startTime >= w.startedAt - 50) {
            waiting.delete(w);
            break;
          }
        }
      }
    }).observe({ type: "resource" });
  } catch {
    /* not supported: replies time out of the list instead */
  }
}

/** The fetch underneath the wrapper, so our own report isn't counted. */
export function sendFetch(): typeof fetch {
  return plainFetch ?? window.fetch;
}

/** Page requests and saves started since the page loaded. */
export function requestsStarted(): number {
  return started;
}

export function requestSnapshot() {
  const now = performance.now();
  for (const w of waiting) if (w.replied && now - w.startedAt > REPLY_LIMIT_MS) waiting.delete(w);
  const all = [...waiting];
  const pages = all.filter((w) => w.kind === "page");
  const saves = all.filter((w) => w.kind === "save");
  const oldest = (list: Waiting[]) => (list.length ? Math.round(now - Math.min(...list.map((w) => w.startedAt))) : undefined);
  return {
    pagesWaiting: pages.length,
    oldestPageMs: oldest(pages),
    pagesHalfReceived: pages.filter((w) => w.replied).length,
    savesWaiting: saves.length,
    oldestSaveMs: oldest(saves),
    savesHalfReceived: saves.filter((w) => w.replied).length,
    otherWaiting: all.length - pages.length - saves.length,
    addressChangedWhileWaiting: pages.some((w) => w.pageAddress !== window.location.href),
  };
}

export function resetRequestsForTests() {
  waiting = new Set();
  started = 0;
  plainFetch = null;
  listening = false;
}
