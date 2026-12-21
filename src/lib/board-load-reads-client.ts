import { getBoardLoadReads, type BoardLoadReads } from "@/actions/board-load-reads";

// One shared fetch for everything a board reads on load (card 1174, stage 2).
// Next.js runs a client's server actions strictly one after another, so these
// reads used to queue ahead of the AI Team tab's role matching.
let inFlight: { ideaId: string; promise: Promise<BoardLoadReads> } | null = null;
const handedOut = new Set<string>();

const BOARD_PATH = /^\/ideas\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/board(?:\/|$)/i;

/** The board id when the page is a board, else null (other pages keep their own calls). */
export function boardIdeaIdFromPath(pathname: string): string | null {
  return BOARD_PATH.exec(pathname)?.[1] ?? null;
}

type Key = keyof BoardLoadReads;
type ValueOf<K extends Key> = BoardLoadReads[K] extends { ok: true; value: infer V } | { ok: false } ? V : never;

// The first lookup of these is answered from the shared fetch; later ones
// (the chat's refresh timers, the board picker opening) must ask the server.
const ONE_SHOT: Key[] = ["chatSummary", "chatSessions", "chatAppGuess", "recentBoards"];

function load(ideaId: string): Promise<BoardLoadReads> {
  if (!inFlight || inFlight.ideaId !== ideaId) {
    handedOut.clear();
    const promise = getBoardLoadReads(ideaId).catch((error) => {
      // Let a later caller try again, but fail every waiting one now.
      if (inFlight?.promise === promise) inFlight = null;
      throw error;
    });
    inFlight = { ideaId, promise };
  }
  return inFlight.promise;
}

/**
 * Reads one slice of the shared board-load fetch. REJECTS when the whole call
 * or that slice failed, so each caller's existing catch applies its fallback.
 * Resolves `undefined` for a one-shot slice already handed out: ask the server.
 */
export async function readBoardLoad<K extends Key>(ideaId: string, key: K): Promise<ValueOf<K> | undefined> {
  const all = await load(ideaId);
  const slice = all[key] as { ok: true; value: ValueOf<K> } | { ok: false };
  if (!slice.ok) throw new Error(`Board load read unavailable: ${key}`);
  if (ONE_SHOT.includes(key)) {
    if (handedOut.has(key)) return undefined;
    handedOut.add(key);
  }
  return slice.value;
}

/** Test-only: forget the shared fetch. */
export function resetBoardLoadReadsForTests(): void {
  inFlight = null;
  handedOut.clear();
}
