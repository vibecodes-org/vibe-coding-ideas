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

const BUCKET = "task-attachments";

/** One day: matches the board's cover addresses, so one signing serves a session. */
export const SIGNED_URL_TTL_SECONDS = 86_400;
const REFRESH_MARGIN_MS = 10 * 60 * 1000;

interface Entry {
  url: string;
  expiresAt: number;
}

const cache = new Map<string, Entry>();
const inFlight = new Map<string, Promise<string>>();

function fresh(entry: Entry | undefined): entry is Entry {
  return !!entry && entry.expiresAt - REFRESH_MARGIN_MS > Date.now();
}

/** Remember an address the server (or a refetch) already signed, valid for `ttlSeconds` from now. */
export function seedSignedUrl(path: string, url: string, ttlSeconds = SIGNED_URL_TTL_SECONDS): void {
  const existing = cache.get(path);
  if (fresh(existing)) return; // keep the address the browser may already hold
  cache.set(path, { url, expiresAt: Date.now() + ttlSeconds * 1000 });
}

/** The remembered address for a path, if still good. */
export function peekSignedUrl(path: string): string | null {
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
    return data.signedUrl;
  })().finally(() => inFlight.delete(path));
  inFlight.set(path, promise);
  return promise;
}

/** Test helper. */
export function resetSignedUrlCache(): void {
  cache.clear();
  inFlight.clear();
}
