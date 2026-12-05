// Pure helpers for the background "starter tasks" run (card 34c59f67).
// Safe to import from client components: no server-only imports here.

export const STARTER_TASKS_MAX_ATTEMPTS = 3;
export const STARTER_TASKS_STALE_MS = 5 * 60_000;

export type StarterRunStatus = "generating" | "done" | "failed";
export type StarterErrorCode = "timeout" | "daily_limit" | "no_tasks" | "error";

/** The columns the board and the strip read from public.starter_task_runs. */
export interface StarterRun {
  status: StarterRunStatus;
  attempts: number;
  task_count: number | null;
  error: string | null;
  started_at: string;
  user_id: string;
}

export const STARTER_RUN_COLUMNS = "status, attempts, task_count, error, started_at, user_id";

/** An error carrying a short, user-safe reason code that is stored on the run. */
export class StarterTaskError extends Error {
  readonly code: StarterErrorCode;
  constructor(code: StarterErrorCode, message: string) {
    super(message);
    this.name = "StarterTaskError";
    this.code = code;
  }
}

/**
 * What the board should show for a run. A run stuck on "generating" for more
 * than five minutes counts as failed, so the strip never spins for ever.
 */
export function effectiveStarterStatus(
  run: Pick<StarterRun, "status" | "started_at"> | null | undefined,
  now: number = Date.now()
): StarterRunStatus | null {
  if (!run) return null;
  if (run.status === "generating") {
    const started = Date.parse(run.started_at);
    if (Number.isFinite(started) && now - started > STARTER_TASKS_STALE_MS) return "failed";
    return "generating";
  }
  return run.status;
}

const NOTHING_ADDED = "Nothing was added to your board, so trying again won't double anything up.";

export function starterFailureText(code: string | null | undefined): string {
  let reason: string;
  switch (code) {
    case "timeout":
      reason = "The AI took too long to answer.";
      break;
    case "daily_limit":
      reason = "Today's free AI limit has been reached; try again tomorrow.";
      break;
    default:
      reason = "Something went wrong on our side.";
  }
  return `${reason} ${NOTHING_ADDED}`;
}

/** The "Get started with AI" pop-up on an empty board stays closed while starter tasks are being written. */
export function shouldShowEmptyBoardPrompt(
  isBoardEmpty: boolean,
  dismissed: boolean,
  starterStatus: StarterRunStatus | null
): boolean {
  return isBoardEmpty && !dismissed && starterStatus !== "generating";
}
