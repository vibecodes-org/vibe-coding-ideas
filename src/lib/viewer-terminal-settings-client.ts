import { getViewerTerminalSettings, type ViewerTerminalSettings } from "@/actions/viewer-terminal-settings";
import { boardIdeaIdFromPath, readBoardLoad } from "@/lib/board-load-reads-client";

// One shared fetch per page load for every per-viewer / platform terminal
// setting hook (card 1174). Next.js runs a client's server actions strictly
// one after another, so the ~14 separate lookups used to queue for ~12s.
let inFlight: Promise<ViewerTerminalSettings> | null = null;

function loadAll(): Promise<ViewerTerminalSettings> {
  if (!inFlight) {
    // On a board page the settings ride along in the board's single load call
    // (card 1174, stage 2); anywhere else they keep their own call.
    const boardId = typeof window === "undefined" ? null : boardIdeaIdFromPath(window.location.pathname);
    const fetched: Promise<ViewerTerminalSettings> = boardId
      ? // undefined means the board's part was already reported failed: ask the server directly.
        readBoardLoad(boardId, "viewerSettings").then((v) => v ?? getViewerTerminalSettings())
      : getViewerTerminalSettings();
    inFlight = fetched.catch((error) => {
      // Let a later hook try again, but make every waiting hook fall back now.
      inFlight = null;
      throw error;
    });
  }
  return inFlight;
}

type Keys = keyof ViewerTerminalSettings;
type ValueOf<K extends Keys> = ViewerTerminalSettings[K] extends { ok: true; value: infer V } | { ok: false }
  ? V
  : never;

/**
 * Reads one setting from the shared fetch. REJECTS when the whole fetch or
 * that one setting failed, so each hook's existing `.catch` keeps applying its
 * own fallback exactly as before.
 */
export async function readSharedSetting<K extends Keys>(key: K): Promise<ValueOf<K>> {
  const all = await loadAll();
  const result = all[key] as { ok: true; value: ValueOf<K> } | { ok: false };
  if (!result.ok) throw new Error(`Setting unavailable: ${key}`);
  return result.value;
}

/** Test-only: forget the shared fetch. */
export function resetSharedSettingsForTests(): void {
  inFlight = null;
}
