"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Terminal, ChevronDown, Copy, FolderCog, FolderPlus, ExternalLink, Globe } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePostHog } from "posthog-js/react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useViewerTerminalAgent, persistViewerTerminalAgent } from "@/hooks/use-viewer-terminal-agent";
import { useViewerTerminalAutoCompact } from "@/hooks/use-viewer-terminal-auto-compact";
import { usePlatformTerminalAutoCompactDefault } from "@/hooks/use-platform-terminal-auto-compact-default";
import { resolveTerminalAutoCompact } from "@/lib/terminal/auto-compact";
import { AGENT_LABEL } from "@/lib/terminal/agent-copy";
import { type LaunchAgent } from "@/lib/terminal/agent-launch";
import {
  type CompactPromptEssentials,
  type LaunchMode,
  type LaunchPathState,
  type RecordedProjectPath,
  MAX_DEEP_LINK_URL_LENGTH,
  buildBoundedDeepLink,
  buildClaudeDeepLink,
  buildLaunchCommand,
  buildBoardBootstrapPrompt,
  buildTaskBootstrapPrompt,
  buildCompactPromptEssentials,
  formEncodedLength,
  mergeRecordedPath,
  readLaunchPath,
  resolveAppUrl,
  resolveDefaultLaunchState,
  resolveEffectiveLaunchTarget,
  resolveLaunchCwd,
} from "@/lib/launch-claude-code";
import { buildTaskBrowserLaunchPayload } from "@/lib/terminal/task-launch-payload";
import { buildClaudeWindowLink, fireClaudeWindowLink } from "@/lib/terminal/claude-window-launch";
import { LaunchPathDialog } from "./launch-path-dialog";
import { listRecordedProjectPaths } from "@/actions/launch-path";
import { relayBaseUrl } from "@/lib/terminal/connection";
import { getMachineIdentities } from "@/lib/terminal/machine-identity";
import {
  defaultLaunchTarget,
  launchModeOptions,
  requestBrowserLaunch,
  type LaunchTarget,
} from "@/lib/terminal/launch-mode";
import { readPlatformSignals, resolveTerminalPlatform } from "@/lib/terminal/platform";
import { buildOpenTerminalDeepLink, MAX_OPEN_TERMINAL_URL_LENGTH } from "@/lib/terminal/deep-link";
import { fetchHelperStatus } from "@/lib/terminal/helper-row";
import { AGENT_INSTALL_GUIDE_URLS } from "@/lib/terminal/agent-install";
import { MINIMUM_RECOMMENDED_HELPER_VERSION, shouldShowHelperUpdateNudge } from "@/lib/terminal/helper-version";

const APP_URL = resolveAppUrl();
// Card 63a60792: both install pages now come from the one shared table (the old
// docs.claude.com and developers.openai.com addresses redirect elsewhere).
const INSTALL_GUIDE_URL = AGENT_INSTALL_GUIDE_URLS.claude;
// Codex support (docs/codex-terminal-ux-design.html §2/§10).
export const CODEX_INSTALL_GUIDE_URL = AGENT_INSTALL_GUIDE_URLS.codex;

export const ANTIGRAVITY_IN_APP_ONLY = "Antigravity only runs in the in-app terminal";

// Copy for the default-destination work (card 5a24479e). Exported for tests.
export const BOARD_PRIMARY_TITLE_BROWSER = "Opens the browser terminal on this board";
export const BOARD_PRIMARY_TITLE_WINDOW = "Opens a Terminal window on your computer";
export const TASK_ICON_LABEL_BROWSER = "Launch in browser terminal";
export const TASK_ICON_LABEL_WINDOW = "Launch in Claude Code";
export const CLAUDE_WINDOW_SUBLINE = "Opens a Terminal window on your computer";
// Card #1121: the terminal-window launches are a tucked-away backup on a supported
// computer. Claude's needs neither the helper nor the relay, which is the point.
export const BACKUP_SUBMENU_LABEL = "Open in a terminal instead";
export const BACKUP_SUBMENU_SUBLINE = "Backup if the browser can't start";
export const CLAUDE_BACKUP_SUBLINE = "Opens a Terminal window on your computer. Works without the helper.";
// Codex's terminal-window launch goes through the Mac helper, so it names the Mac.
export const CODEX_WINDOW_SUBLINE = "Opens Terminal on this Mac — needs the VibeCodes helper";

// Visibility-race window: if the page never blurs/hides within this, assume no handler.
const SCHEME_RACE_MS = 1200;

interface BaseProps {
  ideaId: string;
  ideaTitle: string;
  ideaGithubUrl: string | null;
  /**
   * Absolute paths the agent recorded for this user + idea (one per machine).
   * Injected as cwd via chooseLaunchCwd — for repo-backed ideas too, not just
   * no-repo — whenever the records dedupe to exactly one DISTINCT path (any
   * number of records is fine as long as they all agree on that one path;
   * more than one distinct path is genuinely ambiguous and falls back to no
   * cwd). Empty/omitted, or ambiguous, → first-launch/clone flow.
   */
  recordedProjectPaths?: RecordedProjectPath[];
}

interface BoardLaunchProps extends BaseProps {
  variant: "board";
  /**
   * "chat-guide": the empty chat's one plain button ("Launch <agent>"), with the same launch
   * rules as the toolbar's primary button and nothing of its menu. Absent: the toolbar split button.
   */
  appearance?: "chat-guide";
}

interface TaskLaunchProps extends BaseProps {
  variant: "task-icon" | "task-menu-item";
  taskId: string;
  taskTitle: string;
  /** The card's short number (#42), named in the launch text. */
  taskNumber?: number;
  /**
   * task-icon only: called once the default launch has been handed to the
   * in-app terminal dock, so the host (the task detail dialog) can close and
   * leave the dock visible (the dock sits under the dialog's overlay).
   */
  onLaunchedInBrowser?: () => void;
}

type LaunchClaudeCodeButtonProps = BoardLaunchProps | TaskLaunchProps;

export function LaunchClaudeCodeButton(props: LaunchClaudeCodeButtonProps) {
  const { ideaId, ideaTitle, ideaGithubUrl, recordedProjectPaths } = props;
  const isDesktop = useMediaQuery("(min-width: 768px)");

  // Card c4c27987 (Option A) — the primary Launch button follows the
  // account's remembered agent. `undefined` while loading: FR-1 says show
  // the Claude label until the hook resolves rather than a spinner/skeleton
  // (mock: "there is no unknown state"). Loading reads as Claude — see the
  // hook's own comment.
  const rememberedAgentRaw = useViewerTerminalAgent();
  const rememberedAgent: LaunchAgent = rememberedAgentRaw ?? "claude";
  const otherAgents: LaunchAgent[] = (["claude", "codex", "antigravity"] as const).filter((a) => a !== rememberedAgent);

  // The user's saved localStorage config — CREATE-NEW mode only now (an
  // existing-mode pin is retired as a read source; see resolveDefaultLaunchState).
  // Mirrored into state so a save in the dialog (or an open from another tab)
  // re-renders the dropdown immediately. Lazily initialised — readLaunchPath is
  // SSR-safe (returns null on the server).
  const [savedState, setSavedState] = useState<LaunchPathState | null>(() =>
    readLaunchPath(ideaId)
  );

  // An existing-mode path just saved through the dialog (server write — see
  // saveManualProjectPath) or migrated from a pre-existing pin, mirrored here so
  // the dropdown/launch reflect it immediately without waiting for the next SSR
  // load of `recordedProjectPaths`. Merged into the recorded set below.
  const [manualPin, setManualPin] = useState<RecordedProjectPath | null>(null);

  // The recorded folders re-read from the server at launch-click time (see
  // resolveFreshLaunch below). `recordedProjectPaths` is the board page's
  // one-shot SSR snapshot; a folder the agent records DURING a session on this
  // page (record_project_path over MCP) isn't in it until the next reload.
  // Nick, 3 Sep 2026: that gap sent a relaunch down the "new project" path —
  // no `cwd=`, a prompt too long to keep its task — moments after the previous
  // session had recorded the folder. Null until the first launch click.
  const [freshPaths, setFreshPaths] = useState<RecordedProjectPath[] | null>(null);

  // Every name this browser's Mac is known by, learned from sessions launched
  // from this browser. The resolver below only ever uses a folder saved under
  // one of these names (card 6b2cb8ac: never another Mac's folder). Lazily
  // initialised like savedState above (getMachineIdentities is SSR-safe — []
  // on the server) and re-read at launch-click time alongside the recorded
  // folders: a session launched earlier on THIS page may have added a name.
  const [machineNames, setMachineNames] = useState<string[]>(() => getMachineIdentities());

  // Re-read localStorage (call after a dialog save or when the dropdown opens, so
  // we never show a stale new-mode path).
  const refreshSaved = useCallback(() => {
    setSavedState(readLaunchPath(ideaId));
  }, [ideaId]);

  const effectiveRecordedPaths = useMemo(
    () => mergeRecordedPath(freshPaths ?? recordedProjectPaths, manualPin),
    [freshPaths, recordedProjectPaths, manualPin]
  );

  // Single source of truth for DISPLAY + LAUNCH cwd — server-recorded paths
  // only (idea_project_paths, including any manual pin above). Repo-backed
  // ideas resolve via the `repo` slug when nothing is known → no cwd.
  const effectiveTarget = useMemo(
    () =>
      resolveEffectiveLaunchTarget({
        hasRepo: !!ideaGithubUrl,
        recordedPaths: effectiveRecordedPaths,
        machineNames,
      }),
    [ideaGithubUrl, effectiveRecordedPaths, machineNames]
  );

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<LaunchMode | undefined>(undefined);
  // The agent the dialog should continue launching after a successful save —
  // null when the dialog was opened for a reason other than "finish this
  // launch" (e.g. "Set exact folder (advanced)…"). Card c4c27987 AC-4: a
  // Codex primary click with no recorded folder opens this SAME dialog
  // (existing-folder mode) and continues the Codex launch after save.
  const [pendingLaunchAgent, setPendingLaunchAgent] = useState<LaunchAgent | null>(null);
  // In-flight guard: blocks a second launch during the visibility-race window so
  // rapid double-clicks don't fire two window.location.assign + two fallback timers.
  const launchingRef = useRef(false);
  const browserLaunchingRef = useRef(false);

  // The launch state used when the user hasn't pinned one (reads localStorage
  // fresh on each interaction — it may change in another tab/window). The SHARED
  // resolver is also what the terminal dock uses for its dock-initiated launches,
  // so the two paths can never resolve different states for the same idea.
  const resolveState = useCallback(
    (): LaunchPathState =>
      resolveDefaultLaunchState(ideaId, ideaTitle, ideaGithubUrl, effectiveTarget),
    [ideaId, ideaTitle, ideaGithubUrl, effectiveTarget]
  );

  // The launch-time counterpart of resolveState (Nick, 3 Sep 2026): re-read
  // the recorded folders from the server AND this machine's identity RIGHT
  // NOW, then resolve the launch state + cwd from those — so a folder recorded
  // by the previous session on this very page (see `freshPaths`) is honoured
  // without a reload. Falls back to the render-time snapshot when the read
  // fails, so a launch is never blocked on it. Both destinations (terminal
  // window and in-browser) go through this.
  const resolveFreshLaunch = useCallback(async (): Promise<{
    state: LaunchPathState;
    cwd: string | undefined;
    paths: RecordedProjectPath[];
    names: string[];
  }> => {
    const names = getMachineIdentities();
    if (names.join("\n") !== machineNames.join("\n")) setMachineNames(names);
    let paths = effectiveRecordedPaths;
    try {
      const fresh = await listRecordedProjectPaths(ideaId);
      if (fresh) {
        setFreshPaths(fresh);
        paths = mergeRecordedPath(fresh, manualPin);
      }
    } catch {
      // Keep the snapshot — a stale folder list beats no launch at all.
    }
    const target = resolveEffectiveLaunchTarget({
      hasRepo: !!ideaGithubUrl,
      recordedPaths: paths,
      machineNames: names,
    });
    const state = resolveDefaultLaunchState(ideaId, ideaTitle, ideaGithubUrl, target);
    return { state, cwd: resolveLaunchCwd(state, target.cwd), paths, names };
  }, [ideaId, ideaTitle, ideaGithubUrl, effectiveRecordedPaths, manualPin, machineNames]);

  const buildPrompt = useCallback(
    (state: LaunchPathState): string => {
      const newProject =
        state.mode === "new" ? { newProjectPath: state.path } : undefined;
      if (props.variant === "board") {
        return buildBoardBootstrapPrompt({
          appUrl: APP_URL,
          ideaId,
          ideaTitle,
          mode: state.mode,
          repoUrl: ideaGithubUrl,
          newProject,
        });
      }
      return buildTaskBootstrapPrompt({
        appUrl: APP_URL,
        ideaId,
        taskId: props.taskId,
        taskTitle: props.taskTitle,
        taskNumber: props.taskNumber,
        mode: state.mode,
        repoUrl: ideaGithubUrl,
        newProject,
      });
    },
    [props, ideaId, ideaTitle, ideaGithubUrl]
  );

  // Shared derivation of the compact builders' newProject/existingPath args
  // from a LaunchPathState — feeds buildCompactEssentials below.
  const compactDirArgsFor = useCallback(
    (state: LaunchPathState) => {
      const newProject =
        state.mode === "new" ? { newProjectPath: state.path } : undefined;
      // Existing-mode absolute path (recorded/pinned) → the prompt's verify-folder
      // step. resolveDefaultLaunchState already promoted a recorded no-repo idea
      // to existing mode, so this carries that path into the compact prompt.
      const existingPath =
        state.mode === "existing" && state.path.trim() ? state.path.trim() : undefined;
      return { newProject, existingPath };
    },
    []
  );

  // Compact variant for URL-limited launches — the claude-cli:// deep link and
  // the in-browser terminal's vibecodes:// launch both have OS URL ceilings and
  // an over-long URL silently fails to launch. BUG1 fix: NEITHER destination
  // can use the unconditional buildCompactBootstrapPromptParts (which bakes
  // the raw cwd echo into a never-trimmed head) — essentials-only
  // (path-length-independent head/tail) via fitCompactEssentials (never
  // overflow, never half-truncate) is what both openInClaudeCode AND the
  // in-browser launch (via the bus payload — see handleLaunchInBrowser below)
  // budget against. ONE builder, so every launch destination carries a
  // byte-identical essentials set for the same state — including `isolate`,
  // the concurrent-session-isolation flag the in-browser (bridge) launch
  // reads to decide whether to fire `claude --worktree`.
  //
  // `includeIsolationAdvisory` is the ONE deliberate divergence: the
  // claude-cli:// scheme is a third-party handler VibeCodes doesn't control,
  // so it has no `--worktree`-flag plumbing (unlike vibecodes://, our own
  // bridge) — the prompt TEXT it fully owns is the only lever left to warn
  // about a possibly-shared folder. Safe as advisory prose here specifically
  // because this scheme always shows the user the prefilled prompt before
  // Claude Code runs it (human-in-the-loop), unlike the old removed
  // worktree-isolation protocol, which had no review step. openInClaudeCode
  // passes `true`; handleLaunchInBrowser leaves it `false` (default) so the
  // note never rides alongside vibecodes://'s real, enforced flag.
  const buildCompactEssentials = useCallback(
    (
      state: LaunchPathState,
      includeIsolationAdvisory = false,
      agent: "claude" | "codex" | "antigravity" = "claude",
      guideBootstrap = false
    ): CompactPromptEssentials => {
      const { newProject, existingPath } = compactDirArgsFor(state);
      return buildCompactPromptEssentials({
        appUrl: APP_URL,
        ideaId,
        ideaTitle,
        mode: state.mode,
        repoUrl: ideaGithubUrl,
        newProject,
        existingPath,
        taskId: props.variant === "board" ? undefined : props.taskId,
        taskNumber: props.variant === "board" ? undefined : props.taskNumber,
        includeIsolationAdvisory,
        agent,
        guideBootstrap,
      });
    },
    [props, ideaId, ideaTitle, ideaGithubUrl, compactDirArgsFor]
  );

  const posthog = usePostHog();

  // The copied command carries the same memory limit an in-app launch would
  // (task 5e654dd1): the user's own, else the site default, per agent.
  const viewerAutoCompact = useViewerTerminalAutoCompact();
  const platformClaudeAutoCompact = usePlatformTerminalAutoCompactDefault("claude");
  const platformCodexAutoCompact = usePlatformTerminalAutoCompactDefault("codex");

  const copyCommand = useCallback(
    async (state: LaunchPathState, agent: LaunchAgent = "claude") => {
      // Antigravity is in-app terminal only (decisions 5 and 9): a pasted
      // command would skip the paid-credits-off settings, so copy nothing.
      if (agent === "antigravity") {
        toast.error(ANTIGRAVITY_IN_APP_ONLY);
        return;
      }
      const prompt = buildPrompt(state);
      const cwd = state.mode === "new" ? undefined : state.path;
      const command = buildLaunchCommand({
        prompt,
        cwd,
        mode: state.mode,
        newProject: state.mode === "new" ? { newProjectPath: state.path } : undefined,
        repoUrl: ideaGithubUrl,
        agent,
        autoCompactWindow: resolveTerminalAutoCompact({
          userValue: agent === "codex" ? viewerAutoCompact?.codex : viewerAutoCompact?.claude,
          platformValue: agent === "codex" ? platformCodexAutoCompact : platformClaudeAutoCompact,
        }).window,
      });
      // Copying the command = the user fell back from the one-click deep link to
      // the terminal — a key signal of local-launch friction (desktop/mobile via
      // PostHog's $device_type).
      posthog?.capture("launch_command_copied", { mode: state.mode, has_repo: !!ideaGithubUrl, agent });
      try {
        await navigator.clipboard.writeText(command);
        toast.success("Launch command copied — paste it in your terminal");
      } catch {
        toast.error("Couldn't copy the launch command");
      }
    },
    [buildPrompt, ideaGithubUrl, posthog, viewerAutoCompact, platformClaudeAutoCompact, platformCodexAutoCompact]
  );

  const openInClaudeCode = useCallback(
    (state: LaunchPathState, freshCwd?: string) => {
      // Ignore re-entry while a launch is mid-flight (double-click / Enter+click).
      if (launchingRef.current) return;
      launchingRef.current = true;
      posthog?.capture("launch_claude_code_clicked", {
        method: "deep_link",
        mode: state.mode,
        has_repo: !!ideaGithubUrl,
        agent: "claude",
      });

      // cwd resolution — the SHARED rule (resolveLaunchCwd): pinned existing path
      // → that path; new mode → the effective target's cwd (the saved path or
      // the agent-recorded path for THIS machine — the SAME value the dropdown
      // displays, so display and launch can't diverge). This now applies to
      // repo-backed ideas too: a repo-backed idea with a known folder (pinned
      // or recorded) injects that cwd exactly like a no-repo idea — the `repo`
      // slug only resolves the working copy when NO folder is known yet
      // (effectiveTarget.cwd is undefined in that case). Previously cwd was
      // unconditionally dropped for any repo-backed idea, which reopened a
      // fresh/wrong clone on every relaunch even when the real working copy's
      // path was already known — that's the bug this fix corrects. The
      // in-browser launch payload uses the same rule, so both destinations
      // open in the same folder.
      // `freshCwd` is resolveFreshLaunch's launch-time answer (handleLaunch);
      // the dialog-save path (handleSaved) has no fresher read and uses the
      // render-time target.
      const cwd = freshCwd ?? resolveLaunchCwd(state, effectiveTarget.cwd);
      const repo = ideaGithubUrl ?? undefined;

      // Budget the prompt against the claude-cli:// URL ceiling via
      // buildBoundedDeepLink (FIX A, QA BUG A): it keeps the essentials
      // path-length-independent (BUG1) — and, new this cycle, it also
      // guarantees the FIRED url is never over-cap even when `cwd` ITSELF
      // (not just the prompt) is long enough to blow the cap alone: it
      // degrades by dropping the `cwd=` param and folding a `cd '<path>'`
      // line into the prompt instead, falling all the way back to a
      // directory-less launch (or, in the extraordinarily unlikely case even
      // that can't fit, no launch at all — see the toast below) rather than
      // ever firing an over-cap URL Chromium would silently no-op.
      // Building the link can throw (e.g. encodeURIComponent on malformed
      // text); never let that fail silently — release the lock and tell the user.
      let result: ReturnType<typeof buildClaudeWindowLink>;
      try {
        result = buildClaudeWindowLink({
          ideaId,
          ideaTitle,
          ideaGithubUrl,
          state,
          cwd,
          task:
            props.variant === "board"
              ? undefined
              : { id: props.taskId, title: props.taskTitle, number: props.taskNumber },
        });
      } catch {
        launchingRef.current = false;
        toast.error("Couldn't build the launch link — try again, or copy the launch command instead");
        return;
      }
      if (!result.ok) {
        launchingRef.current = false;
        posthog?.capture("launch_claude_code_fallback", {
          reason: "path_too_long",
          mode: state.mode,
          has_repo: !!ideaGithubUrl,
        });
        toast.error("Project path too long to launch — open the folder manually and run Claude Code there");
        return;
      }

      // The race between the browser handing the link to Claude Code and the
      // page keeping focus lives in the shared module (also used by the dock).
      fireClaudeWindowLink(result.url, {
        onSettled: () => {
          launchingRef.current = false;
        },
        onBlocked: () => {
          posthog?.capture("launch_claude_code_fallback", {
            reason: "blocked",
            mode: state.mode,
            has_repo: !!ideaGithubUrl,
          });
          toast.error("Your browser blocked the launch", {
            description: "Copy the command and run it in your terminal instead.",
            action: { label: "Copy command", onClick: () => void copyCommand(state) },
          });
        },
        onNoConfirm: () => {
          posthog?.capture("launch_claude_code_fallback", {
            reason: "no_confirm",
            mode: state.mode,
            has_repo: !!ideaGithubUrl,
          });
          toast("Opening Claude Code…", {
            description: "Didn't open? Copy the command and run it in your terminal.",
            action: { label: "Copy command", onClick: () => void copyCommand(state) },
          });
        },
      });
    },
    [props, ideaId, ideaTitle, ideaGithubUrl, effectiveTarget.cwd, copyCommand, posthog]
  );

  // Primary action: always launch. No path needed — repo-backed ideas resolve via
  // the `repo` param; repo-less ideas default to a new ~/projects/<slug> the agent creates.
  const handleLaunch = useCallback(() => {
    // Ignore re-entry while a launch is mid-flight (openInClaudeCode has the
    // same guard, but the fresh read below is async — a second click during
    // it would otherwise queue a second launch).
    if (launchingRef.current) return;
    void resolveFreshLaunch().then(({ state, cwd }) => openInClaudeCode(state, cwd));
  }, [resolveFreshLaunch, openInClaudeCode]);

  const handleCopy = useCallback(() => {
    void copyCommand(resolveState(), rememberedAgent);
  }, [resolveState, copyCommand, rememberedAgent]);

  // Picking "In the browser" asks the board's terminal dock (a page-level sibling)
  // to open a NEW tab + auto-launch via the vibecodes:// deep link; it does NOT also
  // run the terminal-window flow for THIS click — each click still starts exactly
  // one session in exactly one destination. That's no longer a claim about the app
  // as a whole, though: multiple sessions (terminal windows and/or browser tabs) can
  // run concurrently — see the terminal dock's "My sessions" / pop-out support.
  //
  // Codex support (docs/codex-terminal-requirements.md FR-1, implementation
  // slice 2) — the ONE browser-launch builder, agent-parameterised. "claude"
  // (the default) produces the byte-identical payload/event this always
  // fired before `agent` existed.
  const handleLaunchInBrowser = useCallback(
    (agent: "claude" | "codex" | "antigravity" = "claude"): Promise<boolean> => {
      // Own in-flight guard (not launchingRef, which belongs to the claude-cli://
      // path): the fresh read below is async, so a double-click would otherwise
      // dispatch two launch requests. Resolves true once the request is dispatched.
      if (browserLaunchingRef.current) return Promise.resolve(false);
      browserLaunchingRef.current = true;
      posthog?.capture("launch_claude_code_clicked", { method: "in_browser", agent });
      // Carry the SAME compact bootstrap ESSENTIALS AND cwd the terminal-window
      // deep link would use for this state (bootstrap-prompt + folder parity).
      // Sent as essentials (not the unconditional head/tail parts) so the dock
      // can hand off to fitCompactEssentials against its OWN vibecodes:// URL
      // budget, exactly like openInClaudeCode does for the claude-cli:// deep
      // link. `essentials.isolate` also rides along — the dock reads it to
      // decide whether to fire the launch with `claude --worktree` (this
      // destination, unlike claude-cli://, is our own bridge, so it can act on
      // it). cwd rides the payload so a pinned/recorded existing folder is
      // honoured in the browser too.
      return resolveFreshLaunch().then(({ state, cwd, paths, names }) => {
        if (props.variant !== "board") {
          // A card's launch is built by the shared pure builder, so the offer
          // strip's "Start in a new tab" produces the same payload.
          requestBrowserLaunch(
            buildTaskBrowserLaunchPayload({
              ideaId,
              ideaTitle,
              ideaGithubUrl,
              recordedPaths: paths,
              machineNames: names,
              taskId: props.taskId,
              taskTitle: props.taskTitle,
              agent,
            })
          );
          return true;
        }
        // Task b563f4da: a fresh browser session also bootstraps the agent's
        // own guide (CLAUDE.md / AGENTS.md) — see buildGuideBootstrapStep.
        const essentials = buildCompactEssentials(state, false, agent, true);
        requestBrowserLaunch({
          essentials,
          cwd,
          // Multi-session stage 2 (B10 dedupe, B3 tab labels): only task-scoped
          // variants carry a task identity — a board-level launch never does, so
          // B10's dedupe never mistakes two board launches for the same task.
          taskId: undefined,
          taskTitle: undefined,
          // Carry the EXPLICIT agent choice verbatim — including "claude". A
          // launch fired from "Launch Claude Code in browser" MUST record
          // agent:"claude" so the dock's task-launch dialog pre-selects Claude
          // (it reads `pendingLaunch.agent ?? rememberedPick`; sending undefined
          // here silently dropped the explicit choice and fell back to the
          // remembered agent — e.g. showing Codex after a Codex launch). The
          // final vibecodes:// link is still byte-identical for "claude" vs
          // absent (deep-link.ts treats them the same), so the wire format is
          // unchanged — only the internal choice is now preserved.
          agent,
        });
        return true;
      }).finally(() => {
        browserLaunchingRef.current = false;
      });
    },
    [posthog, buildCompactEssentials, resolveFreshLaunch, props, ideaId, ideaTitle, ideaGithubUrl],
  );

  // Menu footer "Switch to …" link (spec §2b) — writes the remembered
  // preference and NOTHING else: it never launches (precedence rule 3). On
  // failure, nothing changes and an error toast fires; on success the hook's
  // cache update re-renders every label/group/chip/footer live. Never shows
  // the one-time toast — `source: "footer"` is the one value
  // persistViewerTerminalAgent never toasts for.
  const handleSwitchDefaultAgent = useCallback((agent: LaunchAgent) => {
    void persistViewerTerminalAgent(agent, { source: "footer" }).catch(() => {
      toast.error("Couldn't switch your default agent — try again");
    });
  }, []);

  const openDialog = useCallback((mode: LaunchMode, launchAgent: LaunchAgent | null) => {
    setPendingLaunchAgent(launchAgent);
    setDialogMode(mode);
    setDialogOpen(true);
  }, []);

  // Codex support (docs/codex-terminal-requirements.md §12, FR-11–FR-14,
  // implementation slice 3) — the helper now handles a `vibecodes://open-terminal`
  // link by opening a real Terminal.app window running `codex`. This mirrors
  // openInClaudeCode's claude-cli:// flow (same cwd resolution, same
  // budgeted-deep-link discipline via buildBoundedDeepLink with
  // cwdPolicy:"keep" — FR-12), but through OUR OWN scheme + helper instead of
  // a third-party handler, since Codex has no scheme of its own (§2.3).
  //
  // FR-6 (now implemented): the prompt below reuses the SAME essentials
  // builder as the "in the browser" Codex launch (buildCompactEssentials),
  // passing agent: "codex" so the board-connect step uses Codex's own
  // connector commands (`codex mcp add … --url` / `codex mcp login`) instead
  // of Claude's `claude mcp add`/`/mcp`.
  //
  // Pre-flight gating here is deliberately MINIMAL (fails toward "let the
  // helper's own runtime checks decide" rather than a full disabled-menu-item
  // treatment — UX design §7b/§12d/§12f describe the richer version, which is
  // a follow-up): unknown helper/codex state never blocks the click, matching
  // the design's "unknown must read as enabled, never disabled" rule.
  // `stateOverride`/`cwdOverride` (AC-4, card c4c27987): when the folder
  // dialog just saved a folder for a Codex primary-button launch, handleSaved
  // calls back in here with that FRESH state/cwd instead of re-resolving —
  // continuing the SAME launch rather than requiring a second click.
  const launchCodexInTerminal = useCallback((stateOverride?: LaunchPathState, cwdOverride?: string) => {
    posthog?.capture("launch_claude_code_clicked", { method: "desktop_window", agent: "codex" });
    if (launchingRef.current) return;
    launchingRef.current = true;
    void (async () => {
      try {
        // Helper-status is a PRE-flight courtesy, never a hard gate. The helper
        // sleeps when idle, so it is usually NOT connected at click time — and
        // firing the vibecodes://open-terminal link is exactly what cold-
        // launches it (macOS routes the scheme to the installed app), after
        // which it runs its OWN codex/version pre-checks at attach and the
        // relay-authenticated gate decides. So a null/disconnected/unknown
        // status must fall through to the launch — the design's "unknown reads
        // as enabled" rule (§7b/§12d). We only short-circuit on a POSITIVE
        // negative from a LIVE helper (too old, or codex definitely absent),
        // where we can give a better message than the cold-launch would.
        const status = await fetchHelperStatus();
        if (status?.connected) {
          if (shouldShowHelperUpdateNudge(status.version)) {
            toast(`Your VibeCodes helper needs an update to open Codex (v${MINIMUM_RECOMMENDED_HELPER_VERSION}+)`, {
              description: "Update the helper from the terminal dock, then try again.",
            });
            return;
          }
          if (status.codexInstalled === false) {
            toast("Codex isn't installed on this Mac", {
              description: 'Use "Launch Codex in browser terminal" for now, or install Codex.',
              action: {
                label: "How to install Codex",
                onClick: () => window.open(CODEX_INSTALL_GUIDE_URL, "_blank", "noopener,noreferrer"),
              },
            });
            return;
          }
        }

        const resolved = stateOverride ? { state: stateOverride, cwd: cwdOverride } : await resolveFreshLaunch();
        const { state } = resolved;
        const resolvedCwd = resolved.cwd ?? effectiveTarget.cwd;
        if (!resolvedCwd) {
          // FR-12/AC-4: "If the board has no recorded folder, the launch goes
          // through the existing 'pick a folder' dialog first — same as
          // Claude today." Unlike Claude's own desktop launch (which can
          // proceed folder-less in "new" mode — the agent creates it), the
          // Codex Terminal-window script always needs a REAL, existing
          // folder to `cd` into (FR-11's fixed-binary/existing-directory
          // security posture), so there is no folder-less fallback here.
          // Opens the SAME dialog in existing-folder mode and CONTINUES the
          // Codex launch after save (handleSaved reads pendingLaunchAgent) —
          // no second click needed. Cancel / Escape / outside-click / ✕
          // close it and fire nothing (never-trap rule).
          openDialog("existing", "codex");
          return;
        }

        const tokenRes = await fetch("/api/terminal/helper/token", { method: "POST" });
        const tokenBody: { helperToken?: string } = tokenRes.ok ? await tokenRes.json() : {};
        if (!tokenRes.ok || !tokenBody.helperToken) {
          toast.error("Couldn't reach VibeCodes to start this launch");
          return;
        }
        const helperToken = tokenBody.helperToken;

        const essentials = buildCompactEssentials(state, true, "codex");
        const result = buildBoundedDeepLink({
          essentials,
          cwd: resolvedCwd,
          cap: MAX_OPEN_TERMINAL_URL_LENGTH,
          promptKeyOverhead: "&prompt=".length,
          // FR-12: the folder is never traded away to make the prompt fit —
          // same rule the in-browser vibecodes:// launch already follows.
          cwdPolicy: "keep",
          promptMeasure: formEncodedLength,
          buildLink: ({ prompt, cwd: linkCwd }) =>
            buildOpenTerminalDeepLink({
              relay: relayBaseUrl(),
              helperToken,
              cwd: linkCwd ?? resolvedCwd,
              agent: "codex",
              prompt,
            }),
        });
        if (!result.ok) {
          toast.error("Project path too long to launch — open the folder manually and run Codex there");
          return;
        }

        window.location.assign(result.url);
        window.setTimeout(() => {
          if (!document.hasFocus()) return;
          toast("Opening Codex in a Terminal window…", {
            description:
              "Look for a new Terminal window and press Enter there. Didn't open? Check the VibeCodes helper is installed and running.",
          });
        }, SCHEME_RACE_MS);
      } catch {
        toast.error("Couldn't open Codex in a Terminal window");
      } finally {
        launchingRef.current = false;
      }
    })();
  }, [posthog, resolveFreshLaunch, effectiveTarget.cwd, buildCompactEssentials, openDialog]);

  const handleLaunchCodexDesktop = useCallback(() => {
    void launchCodexInTerminal();
  }, [launchCodexInTerminal]);

  const handleSaved = useCallback(
    (state: LaunchPathState, recordedPath?: RecordedProjectPath) => {
      // New-mode saves still mirror into the localStorage-backed state (the
      // browser store's one surviving job). Existing-mode saves now write to
      // the server (see LaunchPathDialog); `recordedPath` is that write's
      // optimistic echo, merged into `effectiveRecordedPaths` so the dropdown's
      // path line + launch cwd update immediately, without waiting on a fresh
      // SSR load of `recordedProjectPaths`.
      if (state.mode === "new") {
        setSavedState(state);
      } else if (recordedPath) {
        setManualPin(recordedPath);
      }
      const launchAgent = pendingLaunchAgent;
      setPendingLaunchAgent(null);
      if (launchAgent === "codex") {
        // AC-4: the Codex primary click continues into the SAME Codex
        // launch after the folder is saved. The just-saved path is the
        // freshest cwd we have — pass it straight through rather than
        // re-resolving (which would race the still-in-flight local state
        // update above).
        const cwd = recordedPath?.absolute_path ?? (state.mode === "existing" ? state.path : undefined);
        void launchCodexInTerminal(state, cwd);
      } else if (launchAgent === "claude") {
        openInClaudeCode(state);
      }
    },
    [pendingLaunchAgent, openInClaudeCode, launchCodexInTerminal]
  );

  // The dialog's prefill: a create-new draft still comes from localStorage
  // (savedState); an existing-folder prefill now comes from the server-derived
  // effectiveTarget instead of the retired localStorage pin, so editing "Set
  // exact folder" always starts from the CURRENT authoritative path, not a
  // stale browser value.
  const initialForDialog: LaunchPathState | null = useMemo(() => {
    if (savedState && savedState.mode === "new") return savedState;
    if (effectiveTarget.source !== "none" && effectiveTarget.displayPath) {
      return { mode: "existing", path: effectiveTarget.displayPath };
    }
    return null;
  }, [savedState, effectiveTarget]);

  // Default destination for a plain click (board primary + task icon): the
  // in-app terminal on a supported Mac else a Terminal window.
  // Initialised from the browser (this component loads client-only) and re-read
  // at click time in handleDefaultLaunch.
  const [platformSupported] = useState<boolean>(
    () => resolveTerminalPlatform(readPlatformSignals()).supported
  );
  // Card 51d424f7 (Windows release 1b): the Codex desktop window opens the
  // Mac's Terminal app; its Windows version is release 1c. Until then a
  // Windows PC doesn't see it (Nick, 24 Nov 2026). Release 1c removes this.
  const [codexWindowAvailable] = useState<boolean>(
    () => resolveTerminalPlatform(readPlatformSignals()).os !== "windows"
  );
  const launchTarget: LaunchTarget = defaultLaunchTarget({ platformSupported });
  const orderedModes = launchModeOptions(platformSupported);
  // On a supported computer every agent group offers only "In the browser"; the
  // terminal-window launches move into the backup submenu (card #1121).
  const modesFor = (agent: LaunchAgent) =>
    platformSupported
      ? orderedModes.filter((mode) => mode === "browser")
      : orderedModes.filter((mode) =>
          agent === "antigravity" ? mode === "browser" : codexWindowAvailable || agent !== "codex" || mode === "browser"
        );
  const backupSubmenu = (subContentProps?: React.ComponentProps<typeof DropdownMenuSubContent>, withSubline = true) => (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Terminal className="mr-2 h-4 w-4" />
        <div className="flex flex-col">
          <span>{BACKUP_SUBMENU_LABEL}</span>
          {withSubline && <span className="text-[11px] text-muted-foreground">{BACKUP_SUBMENU_SUBLINE}</span>}
        </div>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent {...subContentProps}>
        <DropdownMenuItem onSelect={handleLaunch}>
          <Terminal className="mr-2 h-4 w-4" />
          <div className="flex flex-col">
            <span>Claude Code</span>
            <span className="text-[11px] text-muted-foreground">{CLAUDE_BACKUP_SUBLINE}</span>
          </div>
        </DropdownMenuItem>
        {codexWindowAvailable && (
          <DropdownMenuItem onSelect={handleLaunchCodexDesktop}>
            <Terminal className="mr-2 h-4 w-4" />
            <div className="flex flex-col">
              <span>Codex</span>
              <span className="text-[11px] text-muted-foreground">{CODEX_WINDOW_SUBLINE}</span>
            </div>
          </DropdownMenuItem>
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
  const onLaunchedInBrowser = props.variant === "task-icon" ? props.onLaunchedInBrowser : undefined;
  const handleDefaultLaunch = useCallback(() => {
    const target = defaultLaunchTarget({
      platformSupported: resolveTerminalPlatform(readPlatformSignals()).supported,
    });
    if (target === "browser") {
      void handleLaunchInBrowser("claude")
        .then((dispatched) => {
          if (dispatched) onLaunchedInBrowser?.();
        })
        .catch(() => toast.error("Couldn't start the browser terminal"));
      return;
    }
    handleLaunch();
  }, [handleLaunchInBrowser, handleLaunch, onLaunchedInBrowser]);

  // Board primary (card c4c27987 + 5a24479e): the label names the remembered
  // agent; the destination follows the default target, re-read at click time.
  const handlePrimaryLaunch = useCallback(() => {
    const target = defaultLaunchTarget({
      platformSupported: resolveTerminalPlatform(readPlatformSignals()).supported,
    });
    if (target === "browser") {
      void handleLaunchInBrowser(rememberedAgent).catch(() =>
        toast.error("Couldn't start the browser terminal")
      );
      return;
    }
    if (rememberedAgent === "antigravity") {
      toast.error(ANTIGRAVITY_IN_APP_ONLY);
      return;
    }
    if (rememberedAgent === "codex") {
      handleLaunchCodexDesktop();
      return;
    }
    handleLaunch();
  }, [rememberedAgent, handleLaunchInBrowser, handleLaunchCodexDesktop, handleLaunch]);

  const dialog = (
    <LaunchPathDialog
      open={dialogOpen}
      onOpenChange={setDialogOpen}
      ideaId={ideaId}
      ideaGithubUrl={ideaGithubUrl}
      initial={initialForDialog}
      initialMode={dialogMode}
      launchOnSave={pendingLaunchAgent !== null}
      onSaved={handleSaved}
    />
  );

  // ── Per-task: card menu item ──────────────────────────────────────────────
  if (props.variant === "task-menu-item") {
    if (!isDesktop) {
      // Card c4c27987 §4 — replaces the old disabled "Open on desktop…"
      // item: launching only ever runs on the user's Mac, so a phone gets a
      // non-interactive explanation (persona rule: no disabled control
      // without an adjacent reason — the reason here is this replacement)
      // plus a WORKING copy action for the remembered agent's command. Never
      // launches anything on a phone.
      return (
        <>
          <div className="px-2.5 pt-2 pb-1 text-[12.5px] text-muted-foreground">
            Launching runs on your Mac, so it isn&apos;t available here.
          </div>
          {rememberedAgent === "antigravity" ? (
            <div className="px-2.5 pb-2 text-[12.5px] text-muted-foreground">{ANTIGRAVITY_IN_APP_ONLY}.</div>
          ) : (
            <DropdownMenuItem onSelect={handleCopy} className="min-h-11 py-2.5">
              <Copy className="mr-2 h-4 w-4" />
              <div className="flex flex-col">
                <span>Copy {AGENT_LABEL[rememberedAgent]} command for this task</span>
                <span className="text-[11px] text-muted-foreground">Paste it into Terminal on your Mac</span>
              </div>
            </DropdownMenuItem>
          )}
        </>
      );
    }
    if (platformSupported) {
      // Card #1121: a supported computer launches in the browser. The
      // terminal-window launches live in one "Open in a terminal instead" list.
      return (
        <>
          {/* Card #1171: one heading, then each agent by its own name. The
              aria-label keeps each item's spoken name a full sentence, so it
              can't be mistaken for the same agent in the submenu below. */}
          <DropdownMenuGroup>
            <DropdownMenuLabel className="px-2 py-1.5 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground/70">
              {TASK_ICON_LABEL_BROWSER}
            </DropdownMenuLabel>
            {(["claude", "codex", "antigravity"] as const).map((agent) => (
              <DropdownMenuItem
                key={agent}
                onSelect={() => handleLaunchInBrowser(agent)}
                aria-label={`Launch ${AGENT_LABEL[agent]} in browser terminal`}
                className="py-2.5 sm:py-1.5"
              >
                <Globe className="mr-2 h-4 w-4" />
                {AGENT_LABEL[agent]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          {backupSubmenu(
            {
              // The submenu renders in its own portal, so it needs the card menu's
              // own guards: a click must not open the card.
              onClick: (e) => e.stopPropagation(),
            },
            false,
          )}
          {dialog}
        </>
      );
    }
    return (
      <>
        <DropdownMenuItem onSelect={handleLaunch} className="py-2.5 sm:py-1.5">
          <Terminal className="mr-2 h-4 w-4" />
          Launch in Claude Code
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => handleLaunchInBrowser("claude")} className="py-2.5 sm:py-1.5">
          <Globe className="mr-2 h-4 w-4" />
          Launch in browser terminal
        </DropdownMenuItem>
        {/* Codex support (design §7b) — twins of the two Claude items above:
            "Launch in <agent>" = a Terminal window, "…browser terminal" = the
            dock. Slice 3 TODO: the desktop item can't fire a real
            helper action yet — see handleLaunchCodexDesktop's doc. */}
        <>
            <DropdownMenuSeparator />
            {codexWindowAvailable && (
              <DropdownMenuItem onSelect={handleLaunchCodexDesktop} className="py-2.5 sm:py-1.5">
                <Terminal className="mr-2 h-4 w-4" />
                <div className="flex flex-col">
                  <span>Launch in Codex</span>
                  <span className="text-[11px] text-muted-foreground">{CODEX_WINDOW_SUBLINE}</span>
                </div>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => handleLaunchInBrowser("codex")} className="py-2.5 sm:py-1.5">
              <Globe className="mr-2 h-4 w-4" />
              Launch Codex in browser terminal
            </DropdownMenuItem>
            {/* Antigravity (card 9aabd771): in-app terminal only, so it gets
                the browser twin and no Terminal-window item. */}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => handleLaunchInBrowser("antigravity")} className="py-2.5 sm:py-1.5">
              <Globe className="mr-2 h-4 w-4" />
              Launch Antigravity in browser terminal
            </DropdownMenuItem>
        </>
        {dialog}
      </>
    );
  }

  // ── Per-task: detail header icon ──────────────────────────────────────────
  if (props.variant === "task-icon") {
    if (!isDesktop) return null;
    return (
      <>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
          onClick={handleDefaultLaunch}
          aria-label={launchTarget === "browser" ? TASK_ICON_LABEL_BROWSER : TASK_ICON_LABEL_WINDOW}
          title={launchTarget === "browser" ? TASK_ICON_LABEL_BROWSER : TASK_ICON_LABEL_WINDOW}
        >
          <Terminal className="h-4 w-4" />
        </Button>
        {dialog}
      </>
    );
  }

  // ── Board toolbar: labelled split-button ──────────────────────────────────
  // Desktop-only — hidden below md (matches the existing action cluster recipe).
  if (!isDesktop) return null;

  // The empty chat's offer to start a session: the same launch as the toolbar's primary button
  // (same target, folder, agent and phone rules: nothing on a phone), as one plain button.
  if (props.variant === "board" && props.appearance === "chat-guide") {
    return (
      <>
        <button
          type="button"
          onClick={handlePrimaryLaunch}
          title={launchTarget === "browser" ? BOARD_PRIMARY_TITLE_BROWSER : BOARD_PRIMARY_TITLE_WINDOW}
          className="min-h-10 rounded-md border border-zinc-700 px-3 text-xs font-medium text-zinc-100 hover:bg-zinc-800 sm:min-h-8"
        >
          Launch {AGENT_LABEL[rememberedAgent]}
        </button>
        {dialog}
      </>
    );
  }

  return (
    <>
      <div className="hidden items-center md:inline-flex">
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 rounded-r-none border border-emerald-500/25 bg-emerald-500/10 text-xs text-emerald-400 hover:bg-emerald-500/20 hover:text-emerald-300"
          onClick={handlePrimaryLaunch}
          title={launchTarget === "browser" ? BOARD_PRIMARY_TITLE_BROWSER : BOARD_PRIMARY_TITLE_WINDOW}
        >
          <Terminal className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Launch {AGENT_LABEL[rememberedAgent]}</span>
        </Button>
        <DropdownMenu
          onOpenChange={(o) => {
            // Re-read localStorage on open so a save from another tab is reflected.
            if (o) refreshSaved();
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-7 rounded-l-none border border-l-0 border-emerald-500/25 bg-emerald-500/10 px-0 text-emerald-400 hover:bg-emerald-500/20 hover:text-emerald-300"
              aria-label="More ways to launch"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            {/* Card c4c27987 (Option A) — the remembered agent's group
               renders FIRST, with a "Your default" chip on its heading;
               the other agent's group follows. Every item inside a group
               launches exactly that agent, unconditionally, and NEVER
               writes the remembered preference (precedence rule 2 — see
               PR #281's chooser-default tests). Headings are
               DropdownMenuLabel inside a DropdownMenuGroup (role="group"). */}
              <>
                {([rememberedAgent, ...otherAgents] as LaunchAgent[]).map((agent) => (
                  <DropdownMenuGroup key={agent}>
                    <DropdownMenuLabel className="flex items-center gap-2 px-2 py-1.5 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground/70">
                      {AGENT_LABEL[agent]}
                      {agent === rememberedAgent && (
                        <span className="rounded bg-emerald-500/15 px-[5px] py-px text-[10.5px] font-semibold normal-case tracking-normal leading-[1.3] text-emerald-300">
                          Your default
                        </span>
                      )}
                    </DropdownMenuLabel>
                    {modesFor(agent).map((mode) =>
                      mode === "browser" ? (
                        <DropdownMenuItem key={mode} onSelect={() => handleLaunchInBrowser(agent)}>
                          <Globe className="mr-2 h-4 w-4" />
                          <div className="flex flex-col">
                            <span className="inline-flex items-center gap-1.5">
                              <span className="sr-only">{AGENT_LABEL[agent]}, </span>In the browser
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              A live terminal docked on this board
                            </span>
                          </div>
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem key={mode} onSelect={agent === "codex" ? handleLaunchCodexDesktop : handleLaunch}>
                          <Terminal className="mr-2 h-4 w-4" />
                          <div className="flex flex-col">
                            <span>
                              <span className="sr-only">{AGENT_LABEL[agent]}, </span>In a terminal window
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {agent === "codex"
                                ? CODEX_WINDOW_SUBLINE
                                : CLAUDE_WINDOW_SUBLINE}
                            </span>
                          </div>
                        </DropdownMenuItem>
                      )
                    )}
                    {agent === rememberedAgent && <DropdownMenuSeparator />}
                  </DropdownMenuGroup>
                ))}
                <DropdownMenuSeparator />
                {/* Footer: "Default agent: X · Switch to Y" — X/Y from
                    AGENT_LABEL only. The link is a real, keyboard-reachable
                    DropdownMenuItem (Radix ↑/↓ + Enter) that ONLY writes the
                    preference — it never launches (precedence rules 3–4). */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1.5 text-xs text-muted-foreground">
                  <span>
                    Default agent: <b className="font-semibold text-foreground/90">{AGENT_LABEL[rememberedAgent]}</b>
                    {" · "}
                  </span>
                  {otherAgents.map((other) => (
                    <DropdownMenuItem
                      key={other}
                      onSelect={() => handleSwitchDefaultAgent(other)}
                      className="inline h-auto cursor-pointer rounded-none p-0 text-xs text-sky-300 underline underline-offset-2 hover:text-sky-400 focus:bg-transparent focus:text-sky-400"
                    >
                      Switch to {AGENT_LABEL[other]}
                    </DropdownMenuItem>
                  ))}
                </div>
                <DropdownMenuSeparator />
              </>
            {effectiveTarget.source !== "none" && effectiveTarget.displayPath && (
              <>
                <div className="px-2 py-1.5 text-xs text-muted-foreground">
                  <div className="font-medium text-foreground/80">
                    {effectiveTarget.displayLabel}
                  </div>
                  <code className="mt-0.5 block break-all font-mono text-[11px]">
                    {effectiveTarget.displayPath}
                  </code>
                </div>
              </>
            )}
            <DropdownMenuItem onSelect={() => openDialog("new", "claude")}>
              <FolderPlus className="mr-2 h-4 w-4" />
              Start a new project…
            </DropdownMenuItem>
            {platformSupported && backupSubmenu()}
            {rememberedAgent === "antigravity" ? (
              <div className="px-2 py-1.5 text-[11px] text-muted-foreground">{ANTIGRAVITY_IN_APP_ONLY}.</div>
            ) : (
              <DropdownMenuItem onSelect={handleCopy}>
                <Copy className="mr-2 h-4 w-4" />
                <div className="flex flex-col">
                  <span>Copy launch command</span>
                  <span className="text-[11px] text-muted-foreground">For {AGENT_LABEL[rememberedAgent]}</span>
                </div>
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => openDialog("existing", null)}>
              <FolderCog className="mr-2 h-4 w-4" />
              Set exact folder (advanced)…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <a
                href={rememberedAgent === "codex" ? CODEX_INSTALL_GUIDE_URL : rememberedAgent === "antigravity" ? AGENT_INSTALL_GUIDE_URLS.antigravity : INSTALL_GUIDE_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink className="mr-2 h-4 w-4" />
                <div className="flex flex-col">
                  <span>Install guide</span>
                  <span className="text-[11px] text-muted-foreground">
                    {rememberedAgent === "codex" ? "Codex CLI docs" : rememberedAgent === "antigravity" ? "Antigravity CLI docs" : "Claude Code docs"}
                  </span>
                </div>
              </a>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {dialog}
    </>
  );
}
