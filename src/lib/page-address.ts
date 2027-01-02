/**
 * Change the page's address without loading anything: an open card, a board tab.
 * On a board, use these, never `window.history.pushState/replaceState`.
 *
 * Why (card 677c6ddf): Next (16.1) tells its router about such a change in an
 * urgent update. While a page refresh waits for its answer, the router's state
 * holds the not-yet-loaded page, so that update can't be drawn, and React puts
 * every later click behind it. The board ignored everything until a reload.
 *
 * So while a refresh is waiting, only the address bar is changed. The router is
 * told once the refresh is on screen (`PageAddressSync`).
 *
 * Next 16.4 makes that update in the background, which should make this file
 * unnecessary. `page-address.test.tsx` runs against the real router.
 */
export function replaceAddress(url: string): void {
  change("replaceState", url);
}

/** As `replaceAddress`, but Back returns to the address before it. */
export function pushAddress(url: string): void {
  change("pushState", url);
}

/** What is read here of the router's own state. */
export interface RouterState {
  canonicalUrl: string;
  tree: unknown;
  cache: { rsc: unknown };
}

/** The router's latest state, on screen or not. Nothing until `PageAddressSync` is up. */
let latest: () => RouterState | null = () => null;
/** The page the router last drew. A refresh makes a new one; following a link doesn't. */
let pageOnScreen: unknown = null;
let addressOnScreen = "";
/** An address the router hasn't been told about, and the one it was drawn with. */
let untold: { url: string; drawnWith: string } | null = null;

function change(method: "pushState" | "replaceState", url: string): void {
  const router = latest();
  const refreshWaiting = router !== null && pageOnScreen !== null && router.cache.rsc !== pageOnScreen;
  if (!refreshWaiting) {
    untold = null;
    window.history[method](null, "", url);
    return;
  }
  untold = { url: new URL(url, window.location.href).href, drawnWith: addressOnScreen };
  // Next's own mark on the entry: its router leaves a change that carries it alone.
  window.history[method]({ ...window.history.state, __NA: true }, "", url);
}

/** Called each time one of the router's states reaches the screen; `tree` says which. */
export function routerDrawn(tree: unknown, latestState: () => RouterState | null): void {
  latest = latestState;
  const router = latest();
  if (!router) return;
  if (router.tree === tree) {
    pageOnScreen = router.cache.rsc;
    addressOnScreen = router.canonicalUrl;
  }
  // Drawing wrote the router's older address back into the bar. Put ours back,
  // unless the person has gone somewhere else since.
  if (untold && untold.drawnWith === router.canonicalUrl) replaceAddress(untold.url);
  else untold = null;
}

/** Back or Forward was used: that address wins. */
export function forgetUntoldAddress(): void {
  untold = null;
}
