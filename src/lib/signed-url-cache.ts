/**
 * Browser-side memory of signed attachment addresses (card 1154).
 *
 * Every signed address carries a fresh token, so the browser (and Supabase's
 * cache) treats each one as a new file and downloads the picture again. Minting
 * one per card open / preview click / re-render re-downloaded the same ~40
 * pictures over a thousand times. Here an address is signed once per path and
 * reused until it is within 10 minutes of expiring. Memory only: a full page
 * reload starts empty, so the server's first render and the browser's first
 * render agree (card 1154, decision: one download per cover per reload). The bucket stays private:
 * every address is still a signed, expiring link.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

const BUCKET = "task-attachments";

/** One day: matches the board's cover addresses, so one signing serves a session. */
export const SIGNED_URL_TTL_SECONDS = 86_400;
const REFRESH_MARGIN_MS = 10 * 60 * 1000;

interface Entry {
  url: string;
  expiresAt: number;
}

/**
 * The store is for the browser only. On the server one module instance serves
 * many requests and users, so remembering there would hand one request another's
 * addresses (and mismatch the browser's first render). No window = no store.
 */
function inBrowser(): boolean {
  return typeof window !== "undefined";
}

const cache = new Map<string, Entry>();
const inFlight = new Map<string, Promise<string>>();

function fresh(entry: Entry | undefined): entry is Entry {
  return !!entry && entry.expiresAt - REFRESH_MARGIN_MS > Date.now();
}

/** Remember an address the server (or a refetch) already signed, valid for `ttlSeconds` from now. */
export function seedSignedUrl(path: string, url: string, ttlSeconds = SIGNED_URL_TTL_SECONDS): void {
  seedOne(path, url, ttlSeconds);
}

function seedOne(path: string, url: string, ttlSeconds: number): boolean {
  if (!inBrowser()) return false;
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
export interface ResolvedCovers {
  /** The address to show for each cover path. */
  urls: Record<string, string>;
  /** When each of those addresses was really signed (epoch ms), for the board's "still good" stamps. */
  signedAt: Record<string, number>;
}

export function resolveCoverUrls(serverUrls: Record<string, string>): ResolvedCovers {
  if (!inBrowser()) {
    // Server: nothing remembered, nothing stored. Each request keeps its own addresses.
    const now = Date.now();
    const signedAt: Record<string, number> = {};
    for (const path of Object.keys(serverUrls)) signedAt[path] = now;
    return { urls: { ...serverUrls }, signedAt };
  }
  const urls: Record<string, string> = {};
  const signedAt: Record<string, number> = {};
  for (const [path, url] of Object.entries(serverUrls)) {
    seedOne(path, url, SIGNED_URL_TTL_SECONDS);
    urls[path] = cache.get(path)?.url ?? url;
    signedAt[path] = signedAtOf(path) ?? Date.now();
  }
  return { urls, signedAt };
}

/** The remembered address for a path, if still good. */
export function peekSignedUrl(path: string): string | null {
  const entry = cache.get(path);
  return fresh(entry) ? entry.url : null;
}

/**
 * When the remembered address for a path was really signed (epoch ms), worked
 * out from its expiry, or null if none is held. The board uses this for its
 * "is this address still good" stamps, so an address signed hours ago is not
 * mistaken for a new one.
 */
export function signedAtOf(path: string): number | null {
  const entry = cache.get(path);
  return entry ? entry.expiresAt - SIGNED_URL_TTL_SECONDS * 1000 : null;
}

async function signOnce(supabase: SupabaseClient<Database>, path: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    throw new Error(error?.message ?? "Failed to create signed URL");
  }
  return data.signedUrl;
}

/** Reuse a good address for the path, or sign one (shared between simultaneous callers). Throws on failure. */
export async function getOrCreateSignedUrl(
  supabase: SupabaseClient<Database>,
  path: string
): Promise<string> {
  const hit = peekSignedUrl(path);
  if (hit) return hit;
  if (!inBrowser()) return signOnce(supabase, path); // server: sign, remember nothing
  const pending = inFlight.get(path);
  if (pending) return pending;

  const promise = (async () => {
    const url = await signOnce(supabase, path);
    cache.set(path, { url, expiresAt: Date.now() + SIGNED_URL_TTL_SECONDS * 1000 });
    return url;
  })().finally(() => inFlight.delete(path));
  inFlight.set(path, promise);
  return promise;
}

/** Test helper. */
export function resetSignedUrlCache(): void {
  cache.clear();
  inFlight.clear();
}
