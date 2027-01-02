export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { requireAuth } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { initializeBoardColumns } from "@/actions/board";
import { getIdeaTeam } from "@/lib/idea-team";
import { KanbanBoard } from "@/components/board/kanban-board";
import { STARTER_RUN_COLUMNS, type StarterRun } from "@/lib/starter-tasks";
import { BoardRealtime } from "@/components/board/board-realtime";
import { BoardFreezeRecorder } from "@/components/board/board-freeze-recorder";
import { GuestBoardBanner } from "@/components/board/guest-board-banner";
import { BoardPageTabs } from "@/components/board/board-page-tabs";
import { AnnounceBoardIdea } from "@/components/board/terminal-dock-shell";
import { McpConnectionBanner } from "@/components/shared/mcp-connection-banner";
import { computeIdeaHealth } from "@/lib/idea-health";
import { fetchAllRows } from "@/lib/db-helpers";
import { loadUnmeasuredAlertData, toUnmeasuredAlert } from "@/lib/step-cost/unmeasured-alert-loader";
import {
  composeBoardColumns,
  composeSuggestionsByTask,
  fetchTaskLabelsByLabelIds,
  fetchArchivedCount,
  COVER_URL_TTL_SECONDS,
} from "@/lib/board-refetch";
import type { BoardLabel } from "@/types";
import type { Metadata } from "next";

const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://vibecodes.co.uk";

export const maxDuration = 120;

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ taskId?: string; tab?: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const supabase = await createClient();
  const { data: idea } = await supabase
    .from("ideas")
    .select("title, visibility")
    .eq("id", id)
    .single();

  if (!idea) return { title: "Board Not Found" };

  if (idea.visibility === "private") {
    return {
      title: "Private Board",
      description: "Sign in to VibeCodes to view this board.",
      robots: { index: false, follow: false },
    };
  }

  const ogTitle = `${idea.title} — Board`;
  const ogDescription = `Kanban board for ${idea.title} — plan, track, and ship on VibeCodes`;

  return {
    title: `${idea.title} — Board`,
    description: ogDescription,
    alternates: { canonical: `${appUrl}/ideas/${id}/board` },
    openGraph: {
      title: ogTitle,
      description: ogDescription,
      url: `${appUrl}/ideas/${id}/board`,
    },
    twitter: {
      card: "summary_large_image",
      title: ogTitle,
      description: ogDescription,
    },
  };
}

export default async function BoardPage({ params, searchParams }: PageProps) {
  const { id } = await params;
  const { taskId: initialTaskId } = await searchParams;
  const { user, supabase } = await requireAuth();

  // Fetch idea (include visibility for access control)
  const { data: idea } = await supabase
    .from("ideas")
    .select("id, title, description, github_url, author_id, visibility, project_kit_id, project_kit:project_kits!ideas_project_kit_id_fkey(name, icon)")
    .eq("id", id)
    .single();

  if (!idea) notFound();

  // Check if user is author or collaborator
  const isAuthor = user.id === idea.author_id;
  let isCollaborator = false;
  if (!isAuthor) {
    const { data: collab } = await supabase
      .from("collaborators")
      .select("id")
      .eq("idea_id", id)
      .eq("user_id", user.id)
      .maybeSingle();
    isCollaborator = !!collab;
  }

  const isTeamMember = isAuthor || isCollaborator;
  const isReadOnly = !isTeamMember;

  // Non-team-members can only view public idea boards
  if (isReadOnly && idea.visibility !== "public") {
    notFound();
  }

  // Check if guest has a pending collaboration request
  let hasRequested = false;
  if (isReadOnly) {
    const { data: pendingRequest } = await supabase
      .from("collaboration_requests")
      .select("id")
      .eq("idea_id", id)
      .eq("requester_id", user.id)
      .eq("status", "pending")
      .maybeSingle();
    hasRequested = !!pendingRequest;
  }

  // Only initialize columns for team members (guests see what exists)
  if (isTeamMember) {
    await initializeBoardColumns(id);
  }

  // Taken before the cards are read, so a change made during the reads is not missed.
  // eslint-disable-next-line react-hooks/purity -- async Server Component: one-time render-time timestamp, not client render state
  const renderedAt = Date.now();

  // Phase 2: Parallel fetch of all board data + team info
  const [
    { data: rawColumns },
    { data: rawTasks },
    { data: boardLabels },
    { data: userProfile },
    ideaTeam,
    { data: userBotProfiles },
    { count: workflowTemplateCount },
    { count: autoRuleCount },
    { data: recordedProjectPaths },
    unmeasuredData,
    archivedCount,
    { data: starterRun },
  ] = await Promise.all([
    supabase.from("board_columns").select("*").eq("idea_id", id).order("position", { ascending: true }),
    // Assignee join column-scoped to what board-task-card.tsx / task-detail-dialog.tsx render.
    // Paged (fetchAllRows): the database returns at most 1,000 rows per request with no
    // error, so a board past 1,000 cards (archived included) silently lost the rest.
    fetchAllRows((from, to) =>
      supabase
        .from("board_tasks")
        .select("*, assignee:users!board_tasks_assignee_id_fkey(id, full_name, email, avatar_url, is_bot)")
        .eq("idea_id", id)
        // Live cards only (card 71f71404): archived cards are most of a board's bytes.
        // They load on demand in the browser; only their count comes with the page.
        // Keep in step with fetchBoardRefreshData in src/lib/board-refetch.ts.
        .eq("archived", false)
        .order("position", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    ),
    supabase
      .from("board_labels")
      .select("*")
      .eq("idea_id", id)
      .order("created_at", { ascending: true }),
    // `has_anthropic_key` (generated column, migration 00152) replaces
    // `encrypted_anthropic_key`, which `authenticated` no longer has SELECT
    // on — this page only ever needs the BYOK/Platform truthiness.
    isTeamMember
      ? supabase
          .from("users")
          .select("has_anthropic_key, ai_starter_credits, is_admin, mcp_connected_at")
          .eq("id", user.id)
          .single()
      : Promise.resolve({ data: null }),
    getIdeaTeam(supabase, id, idea.author_id, user.id),
    isTeamMember
      ? supabase
          .from("bot_profiles")
          .select("*")
          .eq("owner_id", user.id)
          .eq("is_active", true)
      : Promise.resolve({ data: null }),
    // Workflow template count for nudge banners
    supabase
      .from("workflow_templates")
      .select("*", { head: true, count: "exact" })
      .eq("idea_id", id),
    // Auto-rule count for idea health
    supabase
      .from("workflow_auto_rules")
      .select("*", { head: true, count: "exact" })
      .eq("idea_id", id),
    // No-repo launch folder: paths the agent recorded for this user + idea, one
    // per machine. RLS scopes idea_project_paths to the human (owner_user_id),
    // so this only returns the current user's rows. Drives the launch cwd choice.
    isTeamMember
      ? supabase
          .from("idea_project_paths")
          .select("absolute_path, hostname")
          .eq("idea_id", id)
          .eq("owner_user_id", user.id)
      : Promise.resolve({ data: null }),
    // Card fe1896ee: finished steps with no cost recorded. Team members only (the
    // table's read rule allows them); a failed read just means no strip.
    isTeamMember ? loadUnmeasuredAlertData(supabase, id) : Promise.resolve(null),
    fetchArchivedCount(supabase, id),
    // Card 34c59f67: the background starter-tasks run (team members only; the table's
    // read rule allows them). A failed read just means no strip.
    isTeamMember
      ? supabase.from("starter_task_runs").select(STARTER_RUN_COLUMNS).eq("idea_id", id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const hasWorkflowTemplates = (workflowTemplateCount ?? 0) > 0;
  const { teamMembers, ideaAgents, botProfiles: ideaAgentBotProfiles, ideaAgentDetails } = ideaTeam;

  // Compute idea health for the setup completeness banner
  const ideaHealth = computeIdeaHealth({
    taskCount: (rawTasks ?? []).filter((t) => !t.archived).length,
    allocatedAgentCount: ideaAgents.length,
    ownedAgentCount: (userBotProfiles ?? []).length,
    workflowTemplateCount: workflowTemplateCount ?? 0,
    autoRuleCount: autoRuleCount ?? 0,
    labelCount: (boardLabels ?? []).length,
    unmatchedRoleCount: 0, // Computed separately in agents tab — lightweight health check skips this
    hasKit: !!(idea as unknown as { project_kit: { name: string } | null }).project_kit,
  });

  // Phase 3: Queries that depend on Phase 2 results

  // Filter by label_id (board_labels already fetched in Phase 2 above), not
  // by joining through board_tasks — see fetchTaskLabelsByLabelIds for why:
  // the join-through-tasks shape forced RLS to scan the whole platform-wide
  // board_task_labels table (71x slower in prod). label_id is a safe filter
  // because every board_labels row belongs to exactly one idea.
  const { data: taskLabelRows } = await fetchTaskLabelsByLabelIds(
    supabase,
    (boardLabels ?? []).map((l) => l.id)
  );

  // Open workflow suggestions for this board — single query, mapped per task so
  // the card can render its (distinct) indicator. Realtime on the
  // workflow_suggestions table (subscribed in BoardRealtime) triggers a refresh.
  // Scoped by idea_id alone — every open suggestion for the idea belongs to a
  // task on this board, so the .in(taskIds) list was redundant (and grew the URL).
  const { data: suggestionRows } = await supabase
    .from("workflow_suggestions")
    .select("task_id, source, reason, adjudication_started_at")
    .eq("idea_id", id)
    .eq("status", "suggested");

  // Shared with the client-side realtime refetch (src/lib/board-refetch.ts) so
  // the two paths that assemble this same shape cannot drift apart.
  const suggestionsByTask = composeSuggestionsByTask(
    suggestionRows,
    // eslint-disable-next-line react-hooks/purity -- async Server Component: one-time render-time timestamp, not client render state
    Date.now()
  );

  const userHasByokKey = !isReadOnly && !!userProfile?.has_anthropic_key;
  const starterCredits = userProfile?.ai_starter_credits ?? 0;
  const userCanUseAi = !isReadOnly && (userHasByokKey || starterCredits > 0);

  // Batch-create signed URLs for cover images (single API call instead of N)
  const coverPaths = (rawTasks ?? []).map((t) => t.cover_image_path).filter((p): p is string => !!p);
  const coverImageUrls: Record<string, string> = {};
  if (coverPaths.length > 0) {
    const { data: signedUrls } = await supabase.storage.from("task-attachments").createSignedUrls(coverPaths, COVER_URL_TTL_SECONDS);
    if (signedUrls) {
      for (const entry of signedUrls) {
        if (entry.signedUrl && entry.path) {
          coverImageUrls[entry.path] = entry.signedUrl;
        }
      }
    }
  }

  // Assemble columns with tasks (including labels) — shared with the
  // client-side realtime refetch so the two paths cannot drift apart.
  const columns = composeBoardColumns(rawColumns ?? [], rawTasks ?? [], taskLabelRows);

  return (
    // `pb-[var(--vc-term-dock-inset,0px)]` keeps the page's content box clear
    // of the terminal dock, which is `position: fixed` and so contributes no
    // height of its own. Without it the board's flex chain sizes to the whole
    // viewport, the dock paints over the bottom, and the last cards of every
    // column sit outside the scroll range entirely — unreachable (card 534d2049).
    // The dock publishes its live height into that variable (terminal-dock-inset.ts);
    // with no dock mounted it is absent and the `0px` default restores the
    // original layout exactly.
    //
    // No `overflow-hidden` here: the board's pinned sideways scrollbar
    // (board-horizontal-scrollbar.tsx) is `position: sticky`, which pins to
    // the nearest *scrolling* ancestor — `main`. Any overflow other than
    // `visible` on this root would make it the sticky container instead, and
    // the bar would sit uselessly at the bottom of the full-height board.
    // Columns are full height and the page scrolls vertically by design; do
    // not bound this root to the viewport (that was a2035c9, reverted).
    <div className="flex h-full flex-col px-4 pb-[var(--vc-term-dock-inset,0px)] sm:px-6 md:pr-[calc(var(--vc-chat-inset,0px)+1.5rem)] lg:px-8 lg:pr-[calc(var(--vc-chat-inset,0px)+2rem)]">
      <BoardRealtime ideaId={id} taskIds={(rawTasks ?? []).map((t) => t.id)} renderedAt={renderedAt} />
      <BoardFreezeRecorder ideaId={id} />

      {/* Breadcrumb header */}
      <nav aria-label="Breadcrumb" className="flex shrink-0 items-center gap-1.5 py-4 text-sm">
        <Link href="/dashboard" className="text-muted-foreground transition-colors hover:text-foreground">
          Dashboard
        </Link>
        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/50" />
        <Link href={`/ideas/${id}`} className="text-muted-foreground transition-colors hover:text-foreground">
          {idea.title}
        </Link>
        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/50" />
        <span className="font-medium text-foreground">Board</span>
      </nav>

      {/* Guest banner */}
      {isReadOnly && (
        <div className="mb-4 shrink-0">
          <GuestBoardBanner ideaId={id} hasRequested={hasRequested} />
        </div>
      )}

      {/* MCP connection banner (compact) for team members */}
      {isTeamMember && !userProfile?.mcp_connected_at && (
        <div className="mb-3 shrink-0">
          <McpConnectionBanner
            agentCount={ideaAgents.length}
            taskCount={(rawTasks ?? []).length}
            ideaId={id}
            ideaTitle={idea.title}
            ideaGithubUrl={idea.github_url}
            compact
          />
        </div>
      )}

      {/* Tabbed board content */}
      <BoardPageTabs
        ideaId={id}
        boardLabels={(boardLabels ?? []) as BoardLabel[]}
        isReadOnly={isReadOnly}
        ideaAgentDetails={ideaAgentDetails}
        userBotProfiles={(userBotProfiles ?? []) as import("@/types").BotProfile[]}
        currentUserId={user.id}
        isAuthor={isAuthor}
        isTeamMember={isTeamMember}
        kitName={(idea as unknown as { project_kit: { name: string; icon: string } | null }).project_kit ? `${(idea as unknown as { project_kit: { icon: string; name: string } }).project_kit.icon} ${(idea as unknown as { project_kit: { name: string } }).project_kit.name}` : null}
        appliedKitId={idea.project_kit_id ?? null}
        chat={
          isTeamMember
            ? {
                mentionable: ideaTeam.allMentionable,
                ideaTitle: idea.title,
                ideaGithubUrl: idea.github_url,
                recordedProjectPaths: recordedProjectPaths ?? [],
                cards: (rawTasks ?? [])
                  .filter((t) => !t.archived)
                  .map((t) => ({ id: t.id, number: t.task_number, title: t.title })),
              }
            : undefined
        }
      >
        <KanbanBoard
          columns={columns}
          ideaId={id}
          ideaTitle={idea.title}
          ideaGithubUrl={idea.github_url}
          recordedProjectPaths={recordedProjectPaths ?? []}
          ideaDescription={idea.description}
          teamMembers={teamMembers}
          boardLabels={(boardLabels ?? []) as BoardLabel[]}
          currentUserId={user.id}
          initialTaskId={initialTaskId}
          ideaAgents={ideaAgents}
          canUseAi={userCanUseAi}
          hasByokKey={userHasByokKey}
          starterCredits={starterCredits}
          botProfiles={ideaAgentBotProfiles}
          coverImageUrls={coverImageUrls}
          suggestionsByTask={suggestionsByTask}
          archivedCount={archivedCount ?? 0}
          isReadOnly={isReadOnly}
          hasWorkflowTemplates={hasWorkflowTemplates}
          hasKit={!!(idea as unknown as { project_kit: { name: string } | null }).project_kit}
          appliedKitId={idea.project_kit_id ?? null}
          ideaHealth={ideaHealth}
          unmeasuredAlert={toUnmeasuredAlert(unmeasuredData, rawTasks ?? [])}
          starterRun={(starterRun as StarterRun | null) ?? null}
          renderedAt={renderedAt}
        />
      </BoardPageTabs>

      {/* In-app local Claude Code terminal — team-members only.
          Card b70bcbeb follow-up: the dock itself now lives in the shared
          (main) layout (TerminalDockShell) so it survives a board switch —
          this just announces this page as its current target. */}
      {isTeamMember && (
        <AnnounceBoardIdea
          ideaId={id}
          ideaTitle={idea.title}
          ideaGithubUrl={idea.github_url}
          recordedProjectPaths={recordedProjectPaths ?? []}
        />
      )}
    </div>
  );
}
