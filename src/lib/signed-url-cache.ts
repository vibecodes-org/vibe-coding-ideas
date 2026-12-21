/**
 * Browser-side memory of signed attachment addresses (card 1154).
 *
 * Every signed address carries a fresh token, so the browser (and Supabase's
 * cache) treats each one as a new file and downloads the picture again. Minting
 * one per card open / preview click / re-render re-downloaded the same ~40
 * pictures over a thousand times. Here an address is signed once per path and
 * reused until it is within 10 minutes of expiring. The bucket stays private:
 * every address is still a signed, expiring link.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { logger } from "@/lib/logger";

const BUCKET = "task-attachments";

/** One day: matches the board's cover addresses, so one signing serves a session. */
export const SIGNED_URL_TTL_SECONDS = 86_400;
const REFRESH_MARGIN_MS = 10 * 60 * 1000;

interface Entry {
  url: string;
  expiresAt: number;
}

const STORAGE_KEY = "vc-signed-urls-v1";

const cache = new Map<string, Entry>();
const inFlight = new Map<string, Promise<string>>();
let loaded = false;

/**
 * Addresses survive a full page reload in the same tab (sessionStorage, gone
 * when the tab closes). The board page signs every cover again on each load; if
 * we kept only memory, a reload would hand the cards new addresses and download
 * every picture again. The addresses are already in the page and the browser's
 * own cache, so keeping them for the tab exposes nothing new.
 */
function load(): void {
  if (loaded) return;
  loaded = true;
  if (typeof window === "undefined") return;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, Entry>;
    for (const [path, e] of Object.entries(parsed)) {
      if (e && typeof e.url === "string" && typeof e.expiresAt === "number" && fresh(e)) cache.set(path, e);
    }
  } catch (err) {
    logger.warn("Could not read remembered picture addresses", { error: err instanceof Error ? err.message : String(err) });
  }
}

function persist(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(cache)));
  } catch (err) {
    // Storage full or blocked: memory still works for this page view.
    logger.warn("Could not save picture addresses for this tab", { error: err instanceof Error ? err.message : String(err) });
  }
}

function fresh(entry: Entry | undefined): entry is Entry {
  return !!entry && entry.expiresAt - REFRESH_MARGIN_MS > Date.now();
}

/** Remember an address the server (or a refetch) already signed, valid for `ttlSeconds` from now. */
export function seedSignedUrl(path: string, url: string, ttlSeconds = SIGNED_URL_TTL_SECONDS): void {
  load();
  if (seedOne(path, url, ttlSeconds)) persist();
}

function seedOne(path: string, url: string, ttlSeconds: number): boolean {
  if (fresh(cache.get(path))) return false; // keep the address the browser may already hold
  cache.set(path, { url, expiresAt: Date.now() + ttlSeconds * 1000 });
  return true;
}

/**
 * Turn the server's cover addresses into the ones the board should show: the
 * address already remembered for a path wins, and the server's is remembered
 * (and used) only when nothing good is held. Every render of the board page
 * signs all covers again with new tokens; without this each render swapped every
 * card to a new address and the browser downloaded every cover again.
 */
export function resolveCoverUrls(serverUrls: Record<string, string>): Record<string, string> {
  load();
  let changed = false;
  const out: Record<string, string> = {};
  for (const [path, url] of Object.entries(serverUrls)) {
    if (seedOne(path, url, SIGNED_URL_TTL_SECONDS)) changed = true;
    out[path] = cache.get(path)?.url ?? url;
  }
  if (changed) persist();
  return out;
}

/** The remembered address for a path, if still good. */
export function peekSignedUrl(path: string): string | null {
  load();
  const entry = cache.get(path);
  return fresh(entry) ? entry.url : null;
}

/** Reuse a good address for the path, or sign one (shared between simultaneous callers). Throws on failure. */
export async function getOrCreateSignedUrl(
  supabase: SupabaseClient<Database>,
  path: string
): Promise<string> {
  const hit = peekSignedUrl(path);
  if (hit) return hit;
  const pending = inFlight.get(path);
  if (pending) return pending;

  const promise = (async () => {
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
    if (error || !data?.signedUrl) {
      throw new Error(error?.message ?? "Failed to create signed URL");
    }
    cache.set(path, { url: data.signedUrl, expiresAt: Date.now() + SIGNED_URL_TTL_SECONDS * 1000 });
    persist();
    return data.signedUrl;
  })().finally(() => inFlight.delete(path));
  inFlight.set(path, promise);
  return promise;
}

/** Test helper. */
export function resetSignedUrlCache(): void {
  cache.clear();
  inFlight.clear();
  loaded = false;
  if (typeof window !== "undefined") window.sessionStorage.removeItem(STORAGE_KEY);
}

/** Test helper: what a full page reload does (memory gone, tab storage kept). */
export function forgetMemoryOnlyForTests(): void {
  cache.clear();
  inFlight.clear();
  loaded = false;
}
