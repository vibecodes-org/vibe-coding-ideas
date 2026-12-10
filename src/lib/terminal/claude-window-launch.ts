// Claude in a Terminal window (the claude-cli:// link) — the BACKUP launch.
//
// Card #1121: browser sessions are the normal route. This path stays because it
// needs neither the helper nor the relay, so it still works when they are down.
// FIXES ONLY: do not build new features on it. This module holds the pieces the
// launch button and the terminal dock share, so the two can't drift.

import { toast } from "sonner";
import {
  MAX_DEEP_LINK_URL_LENGTH,
  buildBoardBootstrapPrompt,
  buildBoundedDeepLink,
  buildClaudeDeepLink,
  buildCompactPromptEssentials,
  buildLaunchCommand,
  buildTaskBootstrapPrompt,
  resolveAppUrl,
  resolveDefaultLaunchState,
  resolveEffectiveLaunchTarget,
  resolveLaunchCwd,
  type LaunchPathState,
  type RecordedProjectPath,
} from "@/lib/launch-claude-code";
import { listRecordedProjectPaths } from "@/actions/launch-path";
import { getMachineIdentities } from "@/lib/terminal/machine-identity";
import { leadingCardNumber } from "@/lib/card-number";
import { logger } from "@/lib/logger";

/** Visibility-race window: if the page never blurs/hides within this, assume no handler. */
export const SCHEME_RACE_MS = 1200;

export interface ClaudeWindowTask {
  id: string;
  title: string;
  number?: number;
}

export interface ClaudeWindowLinkInput {
  ideaId: string;
  ideaTitle: string;
  ideaGithubUrl: string | null;
  state: LaunchPathState;
  cwd: string | undefined;
  task?: ClaudeWindowTask;
}

/**
 * Build the size-bounded claude-cli:// link for a launch. Pure. The prompt is
 * the compact essentials plus the shared-folder advisory (this scheme has no
 * worktree flag, so the prompt text is the only lever).
 */
export function buildClaudeWindowLink(input: ClaudeWindowLinkInput): ReturnType<typeof buildBoundedDeepLink> {
  const { ideaId, ideaTitle, ideaGithubUrl, state, cwd, task } = input;
  const newProject = state.mode === "new" ? { newProjectPath: state.path } : undefined;
  const existingPath = state.mode === "existing" && state.path.trim() ? state.path.trim() : undefined;
  const essentials = buildCompactPromptEssentials({
    appUrl: resolveAppUrl(),
    ideaId,
    ideaTitle,
    mode: state.mode,
    repoUrl: ideaGithubUrl,
    newProject,
    existingPath,
    taskId: task?.id,
    taskNumber: task?.number,
    includeIsolationAdvisory: true,
    agent: "claude",
    guideBootstrap: false,
  });
  const repo = ideaGithubUrl ?? undefined;
  return buildBoundedDeepLink({
    essentials,
    cwd,
    cap: MAX_DEEP_LINK_URL_LENGTH,
    buildLink: ({ prompt, cwd: linkCwd }) => buildClaudeDeepLink({ prompt, cwd: linkCwd, repo }),
  });
}

/**
 * Hand the link to the browser and watch whether anything took it. Calls
 * `onBlocked` if the browser throws, `onNoConfirm` if the page kept focus
 * (likely nothing opened), and `onSettled` once the attempt is over.
 */
export function fireClaudeWindowLink(
  link: string,
  callbacks: { onBlocked: () => void; onNoConfirm: () => void; onSettled: () => void },
): void {
  let handled = false;
  const markHandled = () => {
    handled = true;
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") handled = true;
  };
  const cleanup = () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("blur", markHandled);
    window.removeEventListener("pagehide", markHandled);
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("blur", markHandled);
  window.addEventListener("pagehide", markHandled);
  try {
    window.location.assign(link);
  } catch {
    cleanup();
    callbacks.onSettled();
    callbacks.onBlocked();
    return;
  }
  window.setTimeout(() => {
    cleanup();
    callbacks.onSettled();
    // A custom-scheme launch can't be reliably confirmed: the browser's own
    // "Open Claude Code?" prompt fires no blur, so a lost focus counts as success.
    if (handled || !document.hasFocus()) return;
    callbacks.onNoConfirm();
  }, SCHEME_RACE_MS);
}

let dockLaunching = false;

/**
 * The launch the terminal dock uses from a failed browser session. Re-reads the
 * recorded folders and this computer's names right now (like the button does),
 * then opens Claude in a Terminal window for the card, or the board.
 */
export async function launchClaudeInTerminalWindow(input: {
  ideaId: string;
  ideaTitle: string;
  ideaGithubUrl: string | null;
  recordedProjectPaths?: RecordedProjectPath[];
  task?: { id: string; title: string };
}): Promise<void> {
  if (dockLaunching) return;
  dockLaunching = true;
  try {
    const { ideaId, ideaTitle, ideaGithubUrl } = input;
    const names = getMachineIdentities();
    let paths: RecordedProjectPath[] = input.recordedProjectPaths ?? [];
    try {
      const fresh = await listRecordedProjectPaths(ideaId);
      if (fresh) paths = fresh;
    } catch (err) {
      logger.warn("Could not refresh project folders for the terminal-window backup", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    const target = resolveEffectiveLaunchTarget({
      hasRepo: !!ideaGithubUrl,
      recordedPaths: paths,
      machineNames: names,
    });
    const state = resolveDefaultLaunchState(ideaId, ideaTitle, ideaGithubUrl, target);
    const cwd = resolveLaunchCwd(state, target.cwd);
    const task = input.task
      ? { id: input.task.id, title: input.task.title, number: leadingCardNumber(input.task.title) }
      : undefined;

    let result: ReturnType<typeof buildClaudeWindowLink>;
    try {
      result = buildClaudeWindowLink({ ideaId, ideaTitle, ideaGithubUrl, state, cwd, task });
    } catch {
      toast.error("Couldn't build the launch link. Try again.");
      dockLaunching = false;
      return;
    }
    if (!result.ok) {
      toast.error("Project path too long to launch. Open the folder manually and run Claude Code there.");
      dockLaunching = false;
      return;
    }

    const copyCommand = async () => {
      const newProject = state.mode === "new" ? { newProjectPath: state.path } : undefined;
      const prompt = task
        ? buildTaskBootstrapPrompt({
            appUrl: resolveAppUrl(),
            ideaId,
            taskId: task.id,
            taskTitle: task.title,
            taskNumber: task.number,
            mode: state.mode,
            repoUrl: ideaGithubUrl,
            newProject,
          })
        : buildBoardBootstrapPrompt({
            appUrl: resolveAppUrl(),
            ideaId,
            ideaTitle,
            mode: state.mode,
            repoUrl: ideaGithubUrl,
            newProject,
          });
      const command = buildLaunchCommand({
        prompt,
        cwd: state.mode === "new" ? undefined : state.path,
        mode: state.mode,
        newProject,
        repoUrl: ideaGithubUrl,
        agent: "claude",
      });
      try {
        await navigator.clipboard.writeText(command);
        toast.success("Launch command copied. Paste it in your terminal.");
      } catch {
        toast.error("Couldn't copy the launch command");
      }
    };

    fireClaudeWindowLink(result.url, {
      onSettled: () => {
        dockLaunching = false;
      },
      onBlocked: () => {
        toast.error("Your browser blocked the launch", {
          description: "Copy the command and run it in your terminal instead.",
          action: { label: "Copy command", onClick: () => void copyCommand() },
        });
      },
      onNoConfirm: () => {
        toast("Opening Claude Code…", {
          description: "Didn't open? Copy the command and run it in your terminal.",
          action: { label: "Copy command", onClick: () => void copyCommand() },
        });
      },
    });
  } catch (err) {
    dockLaunching = false;
    logger.warn("Terminal-window backup launch failed", { error: err instanceof Error ? err.message : String(err) });
    toast.error("Couldn't open a Terminal window. Try again.");
  }
}
