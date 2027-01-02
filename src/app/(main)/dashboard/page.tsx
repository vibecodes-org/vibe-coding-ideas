import type React from "react";
import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  Bell,
  Bot,
  CheckSquare,
  Compass,
  LayoutDashboard,
  Lightbulb,
  Plus,
  Users,
  MessagesSquare,
} from "lucide-react";
import { requireAuth } from "@/lib/auth";
import { getDueDateStatus } from "@/lib/utils";
import { pickCurrentRunKey } from "@/lib/workflow-current-run";
import { DEFAULT_PANEL_ORDER } from "@/lib/dashboard-order";
import { StatsCards } from "@/components/dashboard/stats-cards";
import { OnboardingWrapper } from "@/components/onboarding/onboarding-wrapper";
import { SetupChecklist } from "@/components/dashboard/setup-checklist";
import { ActiveBoards } from "@/components/dashboard/active-boards";
import type { ActiveBoard } from "@/components/dashboard/active-boards";
import { computeIdeaHealth } from "@/lib/idea-health";
import { MyBots } from "@/components/dashboard/my-bots";
import { MyTasksList } from "@/components/dashboard/my-tasks-list";
import { ActivityFeed } from "@/components/dashboard/activity-feed";
import { ActiveDiscussions } from "@/components/dashboard/active-discussions";
import type { ActiveDiscussion } from "@/components/dashboard/active-discussions";
import { CollapsibleSection } from "@/components/dashboard/collapsible-section";
import { DashboardGrid } from "@/components/dashboard/dashboard-grid";
import { IdeaCard } from "@/components/ideas/idea-card";
import { getActiveKitsWithSteps } from "@/actions/kits";
import { fetchTaskLabelsByLabelIds } from "@/lib/board-refetch";
import { fetchAllRows } from "@/lib/db-helpers";
import { getAiAccess } from "@/actions/ai";
import { getAgentStatus, type AgentWorkflowStep } from "@/lib/agent-status";
import { Button } from "@/components/ui/button";
import type {
  IdeaWithAuthor,
  NotificationWithDetails,
  DashboardTask,
  DashboardBot,
  DashboardBotTask,
  DashboardBotActivity,
  BoardLabel,
  BotProfile,
} from "@/types";

export const metadata: Metadata = {
  title: "Dashboard",
  robots: { index: false, follow: false },
};

export default async function DashboardPage() {
  const { user, supabase } = await requireAuth();

  // Phase 1: Independent queries
  const [
    myIdeasResult,
    ideasCountResult,
    myIdeaIdsResult,
    collabResult,
    upvotesResult,
    votesResult,
    notificationsResult,
    tasksResult,
    botProfilesResult,
    userProfileResult,
    publicIdeasCountResult,
    onboardingKitsResult,
    aiAccessResult,
  ] = await Promise.all([
    // My ideas (limit 5) — author join is column-scoped (id/full_name/
    // avatar_url/is_admin), not select("*"): that's everything IdeaCard renders.
    supabase
      .from("ideas")
      .select("*, author:users!ideas_author_id_fkey(id, full_name, avatar_url, is_admin)")
      .eq("author_id", user.id)
      .order("updated_at", { ascending: false })
      .limit(5),
    // Total ideas count
    supabase
      .from("ideas")
      .select("*", { head: true, count: "exact" })
      .eq("author_id", user.id),
    // All my idea IDs (for board + stats queries)
    supabase
      .from("ideas")
      .select("id")
      .eq("author_id", user.id),
    // Collaborations with count
    supabase
      .from("collaborators")
      .select("idea_id", { count: "exact" })
      .eq("user_id", user.id),
    // Upvotes on user's ideas
    supabase
      .from("ideas")
      .select("upvotes")
      .eq("author_id", user.id),
    // User's votes (for IdeaCard hasVoted)
    supabase
      .from("votes")
      .select("idea_id")
      .eq("user_id", user.id),
    // Recent notifications
    supabase
      .from("notifications")
      .select(
        "*, actor:users!notifications_actor_id_fkey(id, full_name, avatar_url, email, bio, github_username, created_at, updated_at), idea:ideas!notifications_idea_id_fkey(id, title), task:board_tasks!notifications_task_id_fkey(task_number)"
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(15),
    // Tasks assigned to user (exclude archived and tasks in done columns).
    // The assignee join is scoped to `id` only — this is "my tasks", so the
    // assignee is always the current user and MyTasksList never renders it;
    // `id` is kept purely to satisfy the DashboardTask.assignee shape.
    supabase
      .from("board_tasks")
      .select(
        "*, column:board_columns!board_tasks_column_id_fkey(id, title, is_done_column), idea:ideas!board_tasks_idea_id_fkey(id, title), assignee:users!board_tasks_assignee_id_fkey(id)"
      )
      .eq("assignee_id", user.id)
      .eq("archived", false),
    // Bot profiles owned by user
    supabase
      .from("bot_profiles")
      .select("*")
      .eq("owner_id", user.id)
      .order("created_at"),
    // User profile for onboarding state
    supabase
      .from("users")
      .select("onboarding_completed_at, mcp_connected_at, full_name, avatar_url, github_username")
      .eq("id", user.id)
      .maybeSingle(),
    // Public ideas count (for community-aware empty states)
    supabase
      .from("ideas")
      .select("*", { head: true, count: "exact" })
      .eq("visibility", "public"),
    // Project kits for onboarding
    getActiveKitsWithSteps(),
    // AI access (for onboarding enhance dialog)
    getAiAccess(),
  ]);

  const myIdeas = (myIdeasResult.data ?? []) as unknown as IdeaWithAuthor[];
  const ideasCount = ideasCountResult.count ?? 0;
  const collabIdeaIds = (collabResult.data ?? []).map((c) => c.idea_id);
  const collaborationsCount = collabResult.count ?? 0;
  const totalUpvotes = (upvotesResult.data ?? []).reduce(
    (sum, idea) => sum + idea.upvotes,
    0
  );
  const votedIdeaIds = new Set((votesResult.data ?? []).map((v) => v.idea_id));
  const publicIdeasCount = publicIdeasCountResult.count ?? 0;
  const notifications = (notificationsResult.data ?? []) as unknown as NotificationWithDetails[];

  // Process tasks — exclude tasks in done columns
  const rawTasks = (
    (tasksResult.data ?? []) as unknown as DashboardTask[]
  ).filter((t) => !t.column.is_done_column);

  // Bot profiles
  const botProfiles = (botProfilesResult.data ?? []) as BotProfile[];
  const botUserIds = botProfiles.map((b) => b.id);

  // User profile for onboarding
  const userProfile = userProfileResult.data as {
    onboarding_completed_at: string | null;
    mcp_connected_at: string | null;
    full_name: string | null;
    avatar_url: string | null;
    github_username: string | null;
  } | null;
  const onboardingCompleted = !!userProfile?.onboarding_completed_at;
  // Users who have content (ideas/collabs) but no onboarding_completed_at predate the wizard — treat as activated
  const hasExistingContent = ideasCount > 0 || collaborationsCount > 0;
  const isNewUser = !onboardingCompleted && !hasExistingContent;
  const onboardingKits = onboardingKitsResult;
  const aiAccess = aiAccessResult;

  // All idea IDs the user owns or collaborates on (for board queries)
  const myIdeaIds = (myIdeaIdsResult.data ?? []).map((i) => i.id);
  const allUserIdeaIds = [...new Set([...myIdeaIds, ...collabIdeaIds])];

  // Board labels across every idea the user owns or collaborates on. Kicked
  // off here but NOT awaited — only the task-labels sub-fetch below needs
  // these ids (to filter by label_id instead of joining through
  // board_tasks; see fetchTaskLabelsByLabelIds for why), the other 8 Phase 2
  // queries don't depend on it at all. Awaiting it here would serialise a
  // whole extra round-trip in front of every dashboard load. `.then((r) =>
  // r)` turns the lazy Supabase query builder into a real Promise right
  // now — starting the request immediately, concurrently with the rest of
  // Phase 2 below — so it's safe to await/chain more than once (here, and
  // again for the per-idea label counts further down) without re-issuing
  // the query the way re-invoking the builder's own `.then()` would.
  const userBoardLabelsPromise = (
    allUserIdeaIds.length > 0
      ? fetchAllRows((from, to) => supabase.from("board_labels").select("id, idea_id").in("idea_id", allUserIdeaIds).order("id").range(from, to))
      : Promise.resolve({ data: [] as { id: string; idea_id: string }[], error: null })
  ).then((r) => r);

  // Phase 2: Dependent queries
  const [collabIdeasResult, taskLabelsResult, boardColumnsResult, boardTasksResult, botTasksResult, botActivityResult, botWorkflowStepsResult, displayedTaskCountsResult, activeDiscussionsResult] = await Promise.all([
    // Collaboration idea details — same column-scoped author join as "my ideas" above.
    collabIdeaIds.length > 0
      ? supabase
          .from("ideas")
          .select("*, author:users!ideas_author_id_fkey(id, full_name, avatar_url, is_admin)")
          .in("id", collabIdeaIds)
          .order("created_at", { ascending: false })
          .limit(5)
      : Promise.resolve({ data: [] }),
    // Task labels — filtered by label_id (from userBoardLabelsPromise, kicked
    // off above, not awaited until here), not by joining through
    // board_tasks. The old board_tasks!inner(idea_id) join forced Postgres
    // RLS to run its per-row EXISTS check against the ENTIRE platform-wide
    // board_task_labels table before narrowing to this user's ideas — 71x
    // slower in prod. Chunked internally (fetchTaskLabelsByLabelIds) because
    // this unions labels across every
    // idea the user owns or collaborates on, unlike the single-board call
    // sites where the label count is small by construction. We filter back
    // to the shown tasks (shownTaskIds) below.
    userBoardLabelsPromise.then(({ data }) => fetchTaskLabelsByLabelIds(supabase, (data ?? []).map((l) => l.id))),
    // Board columns for user's ideas (with idea title for active boards)
    allUserIdeaIds.length > 0
      ? supabase
          .from("board_columns")
          .select("id, idea_id, title, is_done_column, position, idea:ideas!board_columns_idea_id_fkey(id, title, status)")
          .in("idea_id", allUserIdeaIds)
          .order("position")
      : Promise.resolve({ data: [] }),
    // Board tasks for user's ideas (non-archived only, with title for first-run preview)
    allUserIdeaIds.length > 0
      ? fetchAllRows((from, to) =>
          supabase
            .from("board_tasks")
            .select("idea_id, column_id, title, updated_at")
            .in("idea_id", allUserIdeaIds)
            .eq("archived", false)
            .order("id")
            .range(from, to)
        )
      : Promise.resolve({ data: [] }),
    // Tasks assigned to bots (non-archived, with column + idea info)
    botUserIds.length > 0
      ? supabase
          .from("board_tasks")
          .select(
            "id, title, task_number, assignee_id, updated_at, column:board_columns!board_tasks_column_id_fkey(title, is_done_column), idea:ideas!board_tasks_idea_id_fkey(id, title)"
          )
          .in("assignee_id", botUserIds)
          .eq("archived", false)
          .order("updated_at", { ascending: false })
      : Promise.resolve({ data: [] }),
    // Recent activity by bots
    botUserIds.length > 0
      ? supabase
          .from("board_task_activity")
          .select("actor_id, action, created_at")
          .in("actor_id", botUserIds)
          .order("created_at", { ascending: false })
          .limit(botUserIds.length * 3)
      : Promise.resolve({ data: [] }),
    // Active workflow steps assigned to user's bots — drives the workflow-aware
    // status on the My Agents panel. Only fetch steps in non-terminal states.
    botUserIds.length > 0
      ? supabase
          .from("task_workflow_steps")
          .select(
            "id, title, status, started_at, completed_at, position, bot_id, run_id, task:board_tasks!task_workflow_steps_task_id_fkey(id, title, task_number, archived, idea_id, workflow_step_completed, workflow_step_total, last_activity_at, idea:ideas!board_tasks_idea_id_fkey(id, title), steps:task_workflow_steps!task_workflow_steps_task_id_fkey(run_id, created_at))"
          )
          .in("bot_id", botUserIds)
          .in("status", ["pending", "in_progress", "failed", "awaiting_approval"])
      : Promise.resolve({ data: [] }),
    // Task counts for all user ideas (for IdeaCard badge) — covers displayed ideas
    allUserIdeaIds.length > 0
      ? fetchAllRows((from, to) =>
          supabase
            .from("board_tasks")
            .select("idea_id")
            .in("idea_id", allUserIdeaIds)
            .order("id")
            .range(from, to)
        )
      : Promise.resolve({ data: [] }),
    // Active discussions across user's ideas
    allUserIdeaIds.length > 0
      ? supabase
          .from("idea_discussions")
          .select("id, idea_id, title, status, reply_count, last_activity_at, idea:ideas!idea_discussions_idea_id_fkey(id, title)")
          .in("idea_id", allUserIdeaIds)
          .in("status", ["open", "ready_to_convert"])
          .order("last_activity_at", { ascending: false })
          .limit(5)
      : Promise.resolve({ data: [] }),
  ]);

  const collabIdeas = (collabIdeasResult.data ?? []) as unknown as IdeaWithAuthor[];

  // Process active discussions
  type DiscussionRow = { id: string; idea_id: string; title: string; status: string; reply_count: number; last_activity_at: string; idea: { id: string; title: string } };
  const activeDiscussions: ActiveDiscussion[] = ((activeDiscussionsResult.data ?? []) as unknown as DiscussionRow[]).map((d) => ({
    id: d.id,
    idea_id: d.idea_id,
    title: d.title,
    status: d.status,
    reply_count: d.reply_count,
    last_activity_at: d.last_activity_at,
    idea_title: d.idea.title,
  }));

  // Process bot dashboard data
  type BotTaskRow = { id: string; title: string; task_number: number; assignee_id: string; updated_at: string; column: { title: string; is_done_column: boolean }; idea: { id: string; title: string } };
  type BotActivityRow = { actor_id: string; action: string; created_at: string };
  type BotWorkflowStepRow = {
    id: string;
    title: string;
    status: "pending" | "in_progress" | "failed" | "awaiting_approval";
    started_at: string | null;
    completed_at: string | null;
    position: number;
    bot_id: string;
    run_id: string | null;
    task: {
      id: string;
      title: string;
      archived: boolean;
      task_number: number;
      idea_id: string;
      workflow_step_completed: number | null;
      workflow_step_total: number | null;
      last_activity_at: string | null;
      idea: { id: string; title: string };
      steps: Array<{ run_id: string | null; created_at: string }> | null;
    } | null;
  };
  const botTaskRows = (botTasksResult.data ?? []) as unknown as BotTaskRow[];
  const botActivityRows = (botActivityResult.data ?? []) as BotActivityRow[];
  const botWorkflowStepRows = (botWorkflowStepsResult.data ?? []) as unknown as BotWorkflowStepRow[];

  // Find most recent non-done-column task per bot (used as the AC6 fallback —
  // shown only when the bot has no active workflow steps)
  const botFallbackTask = new Map<string, { taskId: string; taskTitle: string; ideaId: string; ideaTitle: string; columnTitle: string }>();
  const botCurrentTask = new Map<string, DashboardBotTask>();
  for (const t of botTaskRows) {
    if (t.column.is_done_column) continue;
    if (!botFallbackTask.has(t.assignee_id)) {
      botFallbackTask.set(t.assignee_id, {
        taskId: t.id,
        taskTitle: t.task_number > 0 ? `#${t.task_number} ${t.title}` : t.title,
        ideaId: t.idea.id,
        ideaTitle: t.idea.title,
        columnTitle: t.column.title,
      });
      botCurrentTask.set(t.assignee_id, {
        id: t.id,
        title: t.title,
        idea: t.idea,
        column: { title: t.column.title },
      });
    }
  }

  // Group workflow steps by bot_id, skipping steps on archived tasks
  const stepsByBot = new Map<string, AgentWorkflowStep[]>();
  for (const row of botWorkflowStepRows) {
    if (!row.task || row.task.archived) continue;
    // Skip steps left behind by an earlier run: only the card's live run counts.
    if ((row.run_id ?? null) !== pickCurrentRunKey(row.task.steps ?? [])) continue;
    const list = stepsByBot.get(row.bot_id) ?? [];
    list.push({
      stepId: row.id,
      stepTitle: row.title,
      status: row.status,
      startedAt: row.started_at,
      lastActivityAt: row.task.last_activity_at,
      completedAt: row.completed_at,
      position: row.position,
      taskId: row.task.id,
      taskTitle: row.task.task_number > 0 ? `#${row.task.task_number} ${row.task.title}` : row.task.title,
      ideaId: row.task.idea.id,
      ideaTitle: row.task.idea.title,
      runStepsCompleted: row.task.workflow_step_completed ?? 0,
      runStepsTotal: row.task.workflow_step_total ?? 0,
    });
    stepsByBot.set(row.bot_id, list);
  }

  // Find most recent activity per bot
  const botLastActivity = new Map<string, DashboardBotActivity>();
  for (const a of botActivityRows) {
    if (!botLastActivity.has(a.actor_id)) {
      botLastActivity.set(a.actor_id, {
        action: a.action,
        created_at: a.created_at,
      });
    }
  }

  // Assemble DashboardBot[] — sorted by latest activity (most recent first),
  // bots with no activity fall to the bottom sorted by creation date
  const MCP_ACTIVE_THRESHOLD_MS = 10 * 60 * 1000; // 10 minutes
  // eslint-disable-next-line react-hooks/purity -- async Server Component: one-time render-time timestamp, not client render state
  const now = Date.now();
  const dashboardBots: DashboardBot[] = botProfiles
    .map((bot) => {
      const lastActivity = botLastActivity.get(bot.id) ?? null;
      const lastActivityAge = lastActivity
        ? now - new Date(lastActivity.created_at).getTime()
        : Infinity;
      const currentStatus = getAgentStatus(
        stepsByBot.get(bot.id) ?? [],
        botFallbackTask.get(bot.id) ?? null,
      );
      return {
        ...bot,
        currentTask: botCurrentTask.get(bot.id) ?? null,
        lastActivity,
        isActiveMcpBot: lastActivityAge < MCP_ACTIVE_THRESHOLD_MS,
        currentStatus,
      };
    })
    .sort((a, b) => {
      const aTime = a.lastActivity?.created_at;
      const bTime = b.lastActivity?.created_at;
      if (aTime && bTime) return bTime.localeCompare(aTime);
      if (aTime && !bTime) return -1;
      if (!aTime && bTime) return 1;
      return a.created_at.localeCompare(b.created_at);
    });

  // Process active boards data
  type BoardColumnRow = { id: string; idea_id: string; title: string; is_done_column: boolean; position: number; idea: { id: string; title: string; status: string } };
  const boardColumns = (boardColumnsResult.data ?? []) as unknown as BoardColumnRow[];
  const boardTasks = (boardTasksResult.data ?? []) as { idea_id: string; column_id: string; title: string; updated_at: string }[];

  // Build idea title map from column joins — exclude completed/archived ideas
  const ideaTitleMap = new Map<string, string>();
  const activeIdeaIds = new Set<string>();
  for (const col of boardColumns) {
    if (col.idea && !ideaTitleMap.has(col.idea_id)) {
      if (col.idea.status === "completed" || col.idea.status === "archived") continue;
      ideaTitleMap.set(col.idea_id, col.idea.title);
      activeIdeaIds.add(col.idea_id);
    }
  }

  // Group columns by idea (only active ideas)
  const columnsByIdea = new Map<string, BoardColumnRow[]>();
  for (const col of boardColumns) {
    if (!activeIdeaIds.has(col.idea_id)) continue;
    const arr = columnsByIdea.get(col.idea_id) ?? [];
    arr.push(col);
    columnsByIdea.set(col.idea_id, arr);
  }

  // Count tasks per column and track most recent activity per idea
  const taskCountByColumn = new Map<string, number>();
  const lastActivityByIdea = new Map<string, string>();
  for (const task of boardTasks) {
    taskCountByColumn.set(task.column_id, (taskCountByColumn.get(task.column_id) ?? 0) + 1);
    const existing = lastActivityByIdea.get(task.idea_id);
    if (!existing || task.updated_at > existing) {
      lastActivityByIdea.set(task.idea_id, task.updated_at);
    }
  }

  // Per-idea health data: agent counts, workflow counts, auto-rule counts, label counts
  const agentCountByIdea = new Map<string, number>();
  const workflowCountByIdea = new Map<string, number>();
  const autoRuleCountByIdea = new Map<string, number>();
  const labelCountByIdea = new Map<string, number>();

  if (allUserIdeaIds.length > 0) {
    // userBoardLabelsPromise was kicked off back at the top of Phase 2 (and
    // already awaited once, inside that Promise.all, for the task-labels
    // fetch) — awaiting the same Promise here again resolves instantly and
    // does not re-issue the query. Reused instead of a second board_labels
    // query.
    const [agentData, workflowData, autoRuleData, labelData] = await Promise.all([
      supabase.from("idea_agents").select("idea_id").in("idea_id", allUserIdeaIds),
      supabase.from("workflow_templates").select("idea_id").in("idea_id", allUserIdeaIds),
      supabase.from("workflow_auto_rules").select("idea_id").in("idea_id", allUserIdeaIds),
      userBoardLabelsPromise,
    ]);
    for (const row of agentData.data ?? []) {
      agentCountByIdea.set(row.idea_id, (agentCountByIdea.get(row.idea_id) ?? 0) + 1);
    }
    for (const row of workflowData.data ?? []) {
      workflowCountByIdea.set(row.idea_id, (workflowCountByIdea.get(row.idea_id) ?? 0) + 1);
    }
    for (const row of autoRuleData.data ?? []) {
      autoRuleCountByIdea.set(row.idea_id, (autoRuleCountByIdea.get(row.idea_id) ?? 0) + 1);
    }
    for (const row of labelData.data ?? []) {
      labelCountByIdea.set(row.idea_id, (labelCountByIdea.get(row.idea_id) ?? 0) + 1);
    }
  }

  // Build active boards — only ideas with at least one task
  const activeBoards: ActiveBoard[] = [];
  for (const [ideaId, columns] of columnsByIdea) {
    const totalTasks = columns.reduce((sum, col) => sum + (taskCountByColumn.get(col.id) ?? 0), 0);
    if (totalTasks === 0) continue;

    const title = ideaTitleMap.get(ideaId);
    if (!title) continue;

    const columnSummary = columns
      .map((col) => ({
        title: col.title,
        count: taskCountByColumn.get(col.id) ?? 0,
        isDone: col.is_done_column,
      }))
      .filter((c) => c.count > 0);

    const ideaAgentCount = agentCountByIdea.get(ideaId) ?? 0;
    const ideaWorkflowCount = workflowCountByIdea.get(ideaId) ?? 0;
    const ideaAutoRuleCount = autoRuleCountByIdea.get(ideaId) ?? 0;
    const ideaLabelCount = labelCountByIdea.get(ideaId) ?? 0;

    const health = computeIdeaHealth({
      taskCount: totalTasks,
      allocatedAgentCount: ideaAgentCount,
      ownedAgentCount: botProfiles.length,
      workflowTemplateCount: ideaWorkflowCount,
      autoRuleCount: ideaAutoRuleCount,
      labelCount: ideaLabelCount,
      unmatchedRoleCount: 0,
      hasKit: false, // Not tracked at dashboard level — conservative
    });

    const healthLabel =
      health.status === "complete" || health.status === "ready"
        ? "Ready"
        : health.missing.length > 0
          ? health.missing[0].title
          : "Needs setup";

    activeBoards.push({
      ideaId,
      ideaTitle: title,
      totalTasks,
      columnSummary,
      lastActivity: lastActivityByIdea.get(ideaId) ?? new Date().toISOString(),
      healthStatus: health.status,
      healthLabel,
      agentCount: ideaAgentCount,
      workflowCount: ideaWorkflowCount,
    });
  }

  // Sort by most recent activity
  activeBoards.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));

  // "Getting set up" checklist signals (one merged dashboard — no first-run fork).
  const hasMcpConnection = !!userProfile?.mcp_connected_at;
  const hasIdea = ideasCount > 0;
  // A board "with tasks" = at least one active board surfaced any tasks.
  const hasBoardWithTasks = activeBoards.some((b) => b.totalTasks > 0);

  // "First task moved" signal (audit F3.4 fix): based on REAL board progress —
  // any `moved` activity row on the user's ideas, logged whether the move was
  // made by a human in the UI or by an agent via MCP `move_task`. Crucially NOT
  // derived from human-assigned task count, which mis-ticked for AI-created
  // tasks the user never touched.
  let hasTaskMoved = false;
  if (allUserIdeaIds.length > 0) {
    const { count } = await supabase
      .from("board_task_activity")
      .select("*", { head: true, count: "exact" })
      .in("idea_id", allUserIdeaIds)
      .eq("action", "moved");
    hasTaskMoved = (count ?? 0) > 0;
  }

  // Build task counts from Phase 2 result (no extra sequential query needed)
  const taskCounts: Record<string, number> = {};
  for (const row of displayedTaskCountsResult.data ?? []) {
    const r = row as { idea_id: string };
    taskCounts[r.idea_id] = (taskCounts[r.idea_id] ?? 0) + 1;
  }

  // Build labels map — the idea-scoped fetch returns labels for every task on
  // the user's boards, so restrict to the tasks actually shown (rawTasks) to
  // keep dashboard behaviour identical to the old per-task fetch.
  const shownTaskIds = new Set(rawTasks.map((t) => t.id));
  const labelsMap = new Map<string, BoardLabel[]>();
  for (const row of taskLabelsResult.data ?? []) {
    const r = row as unknown as { task_id: string; label: BoardLabel };
    if (!shownTaskIds.has(r.task_id)) continue;
    const existing = labelsMap.get(r.task_id) ?? [];
    existing.push(r.label);
    labelsMap.set(r.task_id, existing);
  }

  // Attach labels & sort tasks by urgency
  const duePriority = { overdue: 0, due_soon: 1, on_track: 2 };
  const tasks: DashboardTask[] = rawTasks
    .map((t) => ({ ...t, labels: labelsMap.get(t.id) ?? [] }))
    .sort((a, b) => {
      const aPri = a.due_date
        ? duePriority[getDueDateStatus(a.due_date)]
        : 3;
      const bPri = b.due_date
        ? duePriority[getDueDateStatus(b.due_date)]
        : 3;
      return aPri - bPri;
    });

  // Build sections record — order controlled by DashboardGrid
  const sections: Record<string, React.ReactNode> = {
    "active-boards": (
      <CollapsibleSection
        sectionId="active-boards"
        title="Active Boards"
        icon={<LayoutDashboard className="h-5 w-5 text-blue-400" />}
        count={activeBoards.length}
      >
        <ActiveBoards boards={activeBoards} />
      </CollapsibleSection>
    ),
    "my-tasks": (
      <CollapsibleSection
        sectionId="my-tasks"
        title="My Tasks"
        icon={<CheckSquare className="h-5 w-5 text-blue-400" />}
        count={tasks.length}
      >
        <MyTasksList tasks={tasks} />
      </CollapsibleSection>
    ),
    "my-ideas": (
      <CollapsibleSection
        sectionId="my-ideas"
        title="My Ideas"
        icon={<Lightbulb className="h-5 w-5 text-amber-400" />}
        count={ideasCount}
        headerRight={
          myIdeas.length > 0 ? (
            <Link
              href="/ideas?view=mine"
              className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
            >
              View all
              <ArrowRight className="h-4 w-4" />
            </Link>
          ) : undefined
        }
      >
        {myIdeas.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-8 text-center">
            <Lightbulb className="mx-auto h-8 w-8 text-muted-foreground/50" />
            <p className="mt-3 text-sm font-medium">
              Share your first idea
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Describe a project and use AI to generate a full task board.
            </p>
            <div className="mt-4 flex flex-col sm:flex-row items-center justify-center gap-2">
              <Link href="/ideas/new">
                <Button size="sm" className="gap-2">
                  <Plus className="h-4 w-4" />
                  Create an idea
                </Button>
              </Link>
              {publicIdeasCount > 0 && (
                <Link href="/ideas">
                  <Button variant="outline" size="sm" className="gap-2">
                    <Compass className="h-4 w-4" />
                    Explore {publicIdeasCount} community idea{publicIdeasCount !== 1 ? "s" : ""}
                  </Button>
                </Link>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {myIdeas.map((idea) => (
              <IdeaCard
                key={idea.id}
                idea={idea}
                hasVoted={votedIdeaIds.has(idea.id)}
                taskCount={taskCounts[idea.id]}
              />
            ))}
          </div>
        )}
      </CollapsibleSection>
    ),
    collaborations: (
      <CollapsibleSection
        sectionId="collaborations"
        title="Collaborations"
        icon={<Users className="h-5 w-5 text-blue-400" />}
        count={collaborationsCount}
        headerRight={
          collabIdeas.length > 0 ? (
            <Link
              href="/ideas?view=collaborating"
              className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
            >
              View all
              <ArrowRight className="h-4 w-4" />
            </Link>
          ) : undefined
        }
      >
        {collabIdeas.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-8 text-center">
            <Users className="mx-auto h-8 w-8 text-muted-foreground/50" />
            <p className="mt-3 text-sm font-medium">
              Join a project
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Request to collaborate on public ideas and help build them out.
            </p>
            {publicIdeasCount > 0 && (
              <Link href="/ideas">
                <Button variant="outline" size="sm" className="mt-4 gap-2">
                  <Compass className="h-4 w-4" />
                  Explore {publicIdeasCount} community idea{publicIdeasCount !== 1 ? "s" : ""}
                </Button>
              </Link>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {collabIdeas.map((idea) => (
              <IdeaCard
                key={idea.id}
                idea={idea}
                hasVoted={votedIdeaIds.has(idea.id)}
                taskCount={taskCounts[idea.id]}
              />
            ))}
          </div>
        )}
      </CollapsibleSection>
    ),
    "recent-activity": (
      <CollapsibleSection
        sectionId="recent-activity"
        title="Recent Activity"
        icon={<Bell className="h-5 w-5 text-amber-400" />}
        count={notifications.length}
      >
        <ActivityFeed notifications={notifications} />
      </CollapsibleSection>
    ),
  };

  // Always show active-discussions section (even when empty — F7)
  sections["active-discussions"] = (
    <CollapsibleSection
      sectionId="active-discussions"
      title="Active Discussions"
      icon={<MessagesSquare className="h-5 w-5 text-violet-400" />}
      count={activeDiscussions.length || undefined}
    >
      <ActiveDiscussions discussions={activeDiscussions} />
    </CollapsibleSection>
  );

  // Always show my-bots section (even when empty — F7)
  sections["my-bots"] = (
    <CollapsibleSection
      sectionId="my-bots"
      title="My Agents"
      icon={<Bot className="h-5 w-5 text-emerald-400" />}
      count={dashboardBots.length || undefined}
      headerRight={
        <Link
          href="/agents"
          className="text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          Manage
        </Link>
      }
    >
      <MyBots bots={dashboardBots} />
    </CollapsibleSection>
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:py-8 sm:px-6 lg:px-8">
      <h1 className="mb-4 sm:mb-6 text-2xl sm:text-3xl font-bold">Dashboard</h1>

      {/* Onboarding wizard for brand new users */}
      {isNewUser && (
        <OnboardingWrapper
          userFullName={userProfile?.full_name ?? null}
          userAvatarUrl={userProfile?.avatar_url ?? null}
          userGithubUsername={userProfile?.github_username ?? null}
          kits={onboardingKits}
          canUseAi={aiAccess.canUseAi}
          hasByokKey={aiAccess.hasApiKey}
          starterCredits={aiAccess.starterCredits}
          bots={botProfiles
            .filter((b) => b.is_active)
            .map((b) => ({
              id: b.id,
              full_name: b.name,
              role: b.role,
              system_prompt: b.system_prompt,
              is_active: b.is_active,
            }))}
        />
      )}

      {/* One merged dashboard for everyone past onboarding. A self-completing
          "Getting set up" checklist guides setup and auto-hides on completion;
          the standard panels render underneath with their own empty states. */}
      {!isNewUser && (
        <>
          <SetupChecklist
            hasIdea={hasIdea}
            hasBoardWithTasks={hasBoardWithTasks}
            hasMcpConnection={hasMcpConnection}
            hasTaskMoved={hasTaskMoved}
            firstIdea={myIdeas[0] ? { id: myIdeas[0].id, title: myIdeas[0].title, github_url: myIdeas[0].github_url } : null}
          />
          {/* MCP connection lives in the "Getting set up" checklist's Connect step
              now (Launch-first), so the standalone dashboard banner is redundant
              here and showed a nonsensical "0 tasks" message for brand-new users.
              The contextual banner still appears on the board page. */}
          <StatsCards
            ideasCount={ideasCount}
            collaborationsCount={collaborationsCount}
            upvotesReceived={totalUpvotes}
            tasksAssigned={tasks.length}
          />
          <DashboardGrid sections={sections} defaultOrder={DEFAULT_PANEL_ORDER} />
        </>
      )}
    </div>
  );
}
