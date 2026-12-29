const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;

// Extract the project ref from the URL (e.g. "irqbqxspxxzvuczhujzg" from "https://irqbqxspxxzvuczhujzg.supabase.co")
const PROJECT_REF = new URL(SUPABASE_URL).hostname.split(".")[0];
const COOKIE_NAME = `sb-${PROJECT_REF}-auth-token`;

/** Max cookie size before Supabase SSR chunks the value */
const MAX_CHUNK_SIZE = 3180;

/**
 * Build Supabase SSR auth cookies from a session.
 * Supabase SSR stores the full session object as a JSON-encoded cookie value.
 * If the value exceeds ~3180 bytes, it's chunked into .0, .1, etc.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildAuthCookies(session: any) {
  const value = JSON.stringify(session);
  const cookies: { name: string; value: string; domain: string; path: string; httpOnly: boolean; secure: boolean; sameSite: "Lax" }[] = [];

  if (value.length <= MAX_CHUNK_SIZE) {
    cookies.push({
      name: COOKIE_NAME,
      value: encodeURIComponent(value),
      domain: "localhost",
      path: "/",
      httpOnly: false,
      secure: false,
      sameSite: "Lax",
    });
  } else {
    // Chunk the value
    const chunks: string[] = [];
    for (let i = 0; i < value.length; i += MAX_CHUNK_SIZE) {
      chunks.push(value.slice(i, i + MAX_CHUNK_SIZE));
    }
    for (let i = 0; i < chunks.length; i++) {
      cookies.push({
        name: `${COOKIE_NAME}.${i}`,
        value: encodeURIComponent(chunks[i]),
        domain: "localhost",
        path: "/",
        httpOnly: false,
        secure: false,
        sameSite: "Lax",
      });
    }
  }

  return cookies;
}
