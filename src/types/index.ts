import type { Database } from "./database";

// Base row types
export type User = Database["public"]["Tables"]["users"]["Row"];
export type Idea = Database["public"]["Tables"]["ideas"]["Row"];
export type Comment = Database["public"]["Tables"]["comments"]["Row"];
export type Collaborator = Database["public"]["Tables"]["collaborators"]["Row"];
export type Vote = Database["public"]["Tables"]["votes"]["Row"];
export type Notification = Database["public"]["Tables"]["notifications"]["Row"];

// Enums
export type IdeaStatus = Database["public"]["Enums"]["idea_status"];
export type IdeaVisibility = Database["public"]["Enums"]["idea_visibility"];
export type CommentType = Database["public"]["Enums"]["comment_type"];
export type VoteType = Database["public"]["Enums"]["vote_type"];
export type NotificationType = Database["public"]["Enums"]["notification_type"];

// Derived types
export type IdeaWithAuthor = Idea & {
  author: User;
};

export type CommentWithAuthor = Comment & {
  author: User;
  replies?: CommentWithAuthor[];
};

export type IdeaDetail = Idea & {
  author: User;
  comments: CommentWithAuthor[];
  collaborators: CollaboratorWithUser[];
  user_vote?: Vote | null;
  is_collaborator?: boolean;
};

export type CollaboratorWithUser = Collaborator & {
  user: User;
};

export type NotificationWithDetails = Notification & {
  actor: User;
  idea: { id: string; title: string } | null;
  /** The card a task notification is about (its short number), when there is one. */
  task?: { task_number: number } | null;
};

// Notification preferences
export type NotificationPreferences = User["notification_preferences"];

// Ideas feed filter preferences (view/status/sort), synced across devices
export type IdeaFeedPreferences = User["feed_preferences"];

// Board types
export type BoardColumn = Database["public"]["Tables"]["board_columns"]["Row"];
export type BoardTask = Database["public"]["Tables"]["board_tasks"]["Row"];
export type BoardLabel = Database["public"]["Tables"]["board_labels"]["Row"];
export type BoardTaskLabel = Database["public"]["Tables"]["board_task_labels"]["Row"];
export type AiPromptTemplate = Database["public"]["Tables"]["ai_prompt_templates"]["Row"];
export type TaskWorkflowStep = Database["public"]["Tables"]["task_workflow_steps"]["Row"];
export type WorkflowStepComment = Database["public"]["Tables"]["workflow_step_comments"]["Row"];
export type WorkflowStepUsage = Database["public"]["Tables"]["workflow_step_usage"]["Row"];
export type WorkflowStepUnmeasured = Database["public"]["Tables"]["workflow_step_unmeasured"]["Row"];
export type WorkflowTemplate = Database["public"]["Tables"]["workflow_templates"]["Row"];
export type WorkflowAutoRule = Database["public"]["Tables"]["workflow_auto_rules"]["Row"];
export type WorkflowRun = Database["public"]["Tables"]["workflow_runs"]["Row"];
export type WorkflowSuggestion = Database["public"]["Tables"]["workflow_suggestions"]["Row"];
export type BoardTaskActivity = Database["public"]["Tables"]["board_task_activity"]["Row"];

// In-app terminal — multi-session registry (stage 3)
export type TerminalSession = Database["public"]["Tables"]["terminal_sessions"]["Row"];
export type TerminalSessionEvent = Database["public"]["Tables"]["terminal_session_events"]["Row"];
export type BoardTaskComment = Database["public"]["Tables"]["board_task_comments"]["Row"];
export type BoardTaskAttachment = Database["public"]["Tables"]["board_task_attachments"]["Row"];
export type IdeaAttachment = Database["public"]["Tables"]["idea_attachments"]["Row"];
export type IdeaProjectPath = Database["public"]["Tables"]["idea_project_paths"]["Row"];
export type DiscussionAttachment = Database["public"]["Tables"]["discussion_attachments"]["Row"];
export type BotProfile = Database["public"]["Tables"]["bot_profiles"]["Row"];
export type AgentVote = Database["public"]["Tables"]["agent_votes"]["Row"];
export type AgentSkill = Database["public"]["Tables"]["agent_skills"]["Row"];
export type BotProfileWithOwner = BotProfile & {
  owner: { id: string; full_name: string | null; avatar_url: string | null };
};
export type BoardTaskWithAssignee = BoardTask & {
  assignee: User | null;
  labels: BoardLabel[];
};
export type BoardColumnWithTasks = BoardColumn & { tasks: BoardTaskWithAssignee[] };

/**
 * Per-task open-suggestion summary for the board card indicator. Distinct from an
 * active run's progress chip. `adjudicating` marks an async AI verdict still in
 * flight (shows "Checking workflow fit…" instead of "Workflow suggested").
 */
export type BoardSuggestionIndicator = {
  source: WorkflowSuggestion["source"];
  adjudicating: boolean;
};
export type BoardTaskActivityWithActor = BoardTaskActivity & { actor: User };
export type BoardTaskCommentWithAuthor = BoardTaskComment & { author: User };

// Dashboard types
export type DashboardTask = BoardTask & {
  assignee: User | null;
  labels: BoardLabel[];
  column: { id: string; title: string; is_done_column: boolean };
  idea: { id: string; title: string };
};

// Dashboard bot types
export type DashboardBotTask = {
  id: string;
  title: string;
  idea: { id: string; title: string };
  column: { title: string };
};

export type DashboardBotActivity = {
  action: string;
  created_at: string;
};

export type DashboardBot = BotProfile & {
  currentTask: DashboardBotTask | null;
  lastActivity: DashboardBotActivity | null;
  isActiveMcpBot: boolean;
  /** Workflow-aware status (preferred over currentTask). Computed via getAgentStatus. */
  currentStatus: import("@/lib/agent-status").AgentStatus;
};

// Discussion types
export type IdeaDiscussion = Database["public"]["Tables"]["idea_discussions"]["Row"];
export type IdeaDiscussionReply = Database["public"]["Tables"]["idea_discussion_replies"]["Row"];
export type DiscussionVote = Database["public"]["Tables"]["discussion_votes"]["Row"];
export type DiscussionStatus = Database["public"]["Enums"]["discussion_status"];
export type IdeaDiscussionWithAuthor = IdeaDiscussion & {
  author: User;
};
export type IdeaDiscussionReplyWithAuthor = IdeaDiscussionReply & {
  author: User;
};
export type IdeaDiscussionReplyWithChildren = IdeaDiscussionReplyWithAuthor & {
  children: IdeaDiscussionReplyWithAuthor[];
};
export type IdeaDiscussionDetail = IdeaDiscussion & {
  author: User;
  replies: IdeaDiscussionReplyWithAuthor[];
};

// Idea Agent Pool types
export type IdeaAgent = Database["public"]["Tables"]["idea_agents"]["Row"];
export type IdeaAgentWithDetails = IdeaAgent & {
  bot: BotProfile & { owner: { id: string; full_name: string | null } };
};
export type IdeaAgentUser = User & { ownerName: string; ownerId: string };

// Featured Teams types
export type FeaturedTeam = Database["public"]["Tables"]["featured_teams"]["Row"];
export type FeaturedTeamAgent = Database["public"]["Tables"]["featured_team_agents"]["Row"];
export type FeaturedTeamWithAgents = FeaturedTeam & {
  agents: (FeaturedTeamAgent & { bot: BotProfile })[];
};

// AI usage types
export type AiUsageLog = Database["public"]["Tables"]["ai_usage_log"]["Row"];

// Platform settings (admin-configurable, greenfield key/value store)
export type PlatformSetting = Database["public"]["Tables"]["platform_settings"]["Row"];

// Collaboration request types
export type CollaborationRequest = Database["public"]["Tables"]["collaboration_requests"]["Row"];
export type CollaborationRequestStatus = Database["public"]["Enums"]["collaboration_request_status"];
export type CollaborationRequestWithRequester = CollaborationRequest & {
  requester: User;
};

// Workflow Library
export type WorkflowLibraryTemplate = Database["public"]["Tables"]["workflow_library_templates"]["Row"];

// User Workflow Templates (personal saved templates)
export type UserWorkflowTemplate = Database["public"]["Tables"]["user_workflow_templates"]["Row"];

// Sort options
export type SortOption = "newest" | "popular" | "discussed";

export type ChatAppLink = Database["public"]["Tables"]["chat_app_links"]["Row"];
export type ChatAppDelivery = Database["public"]["Tables"]["chat_app_deliveries"]["Row"];
export type ChatAppInbound = Database["public"]["Tables"]["chat_app_inbound"]["Row"];
export type ChatAppSetup = Database["public"]["Tables"]["chat_app_setups"]["Row"];
export type TeamChatMessageSession = Database["public"]["Tables"]["team_chat_message_sessions"]["Row"];
export type TeamChatHandover = Database["public"]["Tables"]["team_chat_handovers"]["Row"];
export type HandoverTool = TeamChatHandover["tool"];
export type HandoverState = TeamChatHandover["state"];
