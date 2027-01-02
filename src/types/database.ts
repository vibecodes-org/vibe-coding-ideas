export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type ChatApp = "telegram" | "whatsapp";
export type ChatAppDeliveryState = "pending" | "sending" | "sent" | "skipped" | "failed" | "unknown";
export type ChatAppInboundState = "received" | "awaiting_project" | "picking" | "awaiting_words" | "posted" | "refused" | "cancelled";

export interface WorkflowTemplateStep {
  title: string;
  description?: string;
  role: string;
  requires_approval?: boolean;
  deliverables?: string[];
  /** Model tier: 'frontier' | 'standard' | 'cheap'. Absent = Auto. Steps with a tier run on the tier's mapped model (mcp-server/src/tools/workflows.ts). */
  model_tier?: string;
  effort?: string;
}

/** Codex model-tier task (FR-2): `users.model_tier_map`'s stored shape,
 *  agent-aware since migration 00171. A legacy flat row (bare
 *  `{frontier?/standard?/cheap?: string}`) reads as a Claude-only model
 *  override; the new shape nests per-agent `{ model?, effort? }` under each
 *  tier. Both shapes are valid JSON for this JSONB column — always read
 *  through `normalizeUserModelTierMap()` (src/lib/platform-model-defaults.ts),
 *  never assume one shape. */
export type ModelTierMapStored =
  | { frontier?: string; standard?: string; cheap?: string }
  | Partial<
      Record<
        "frontier" | "standard" | "cheap",
        Partial<Record<"claude" | "codex", Partial<{ model: string; effort: string }>>>
      >
    >;

export type Database = {
  public: {
    Tables: {
      users: {
        Row: {
          id: string;
          email: string;
          full_name: string | null;
          avatar_url: string | null;
          bio: string | null;
          github_username: string | null;
          contact_info: string | null;
          notification_preferences: {
            comments: boolean;
            votes: boolean;
            collaborators: boolean;
            status_changes: boolean;
            task_mentions: boolean;
            comment_mentions: boolean;
            email_notifications: boolean;
            collaboration_requests: boolean;
            collaboration_responses: boolean;
            discussion_mentions: boolean;
            discussions: boolean;
            compliance_alerts?: boolean;
            team_chat_mentions?: boolean;
          };
          default_board_columns: { title: string; is_done_column: boolean }[] | null;
          /** Saved Ideas feed filter defaults (view/status/sort), synced across
           *  devices. Empty object = no saved preference — see IdeaFeedPreferences
           *  in src/types/index.ts. */
          feed_preferences: { view?: string; status?: string; sort?: string };
          model_tier_map: ModelTierMapStored | null;
          /** In-app terminal starting-model override. NULL = platform default;
           *  '__machine_default__' = explicit opt-out (see MACHINE_DEFAULT_TERMINAL_MODEL
           *  in src/lib/terminal/model-resolution.ts); any other string = passed
           *  verbatim as `claude --model <value>` on fresh sessions only. */
          terminal_model: string | null;
          /** Independent Codex terminal pair. NULL inherits the platform
           * Standard Codex pair; '__machine_default__' omits both flags. */
          terminal_codex_model: string | null;
          terminal_codex_effort: string | null;
          /** Antigravity starting model and effort. NULL inherits the site
           *  default, else the Standard level; '__machine_default__' sends
           *  neither. */
          terminal_antigravity_model: string | null;
          terminal_antigravity_effort: string | null;
          /** Task d3de150c ("Terminal mode") — opt-in: fresh in-app terminal
           *  sessions launch with `claude --permission-mode auto`
           *  when true. Default false. Never applies to a resumed session,
           *  and has no platform-wide default (per-user only, safety
           *  setting) — see src/lib/terminal/auto-accept-mode.ts. */
          terminal_auto_accept: boolean;
          /** Task 5c8969cc — opt-in: in-app terminal Claude Code sessions launch with
           *  `claude --remote-control`. Default false. Never Codex; no platform-wide
           *  default — see src/lib/terminal/remote-control-mode.ts. */
          terminal_remote_control: boolean;
          /** Task 18a37612 — Claude starting effort (low|medium|high|xhigh|max); null = site default, else none. */
          terminal_effort: string | null;
          terminal_auto_compact: number | null;
          terminal_codex_auto_compact: number | null;
          /** Codex support (docs/codex-terminal-requirements.md FR-4a,
           *  implementation slice 1) — the last agent the user picked,
           *  remembered per account (across devices), mirroring
           *  `terminal_model`'s storage mechanism. Default `'claude'`.
           *  Checked `in ('claude', 'codex')` at the DB level; drives the
           *  picker's default and "Start with Claude Code instead" flips it
           *  back to `'claude'`. See migration 00170. */
          terminal_agent: "claude" | "codex" | "antigravity";
          /** When the one-time "your launch button now starts X" Undo toast
           *  was shown for this account (docs/launch-button-remembered-
           *  agent-option-a-spec.html §3). NULL = never shown. See
           *  migration 00193. */
          terminal_agent_toast_seen_at: string | null;
          is_admin: boolean;
          is_super_admin: boolean;
          is_bot: boolean;
          ai_enabled: boolean;
          encrypted_anthropic_key: string | null;
          /** `GENERATED ALWAYS AS (encrypted_anthropic_key IS NOT NULL) STORED`
           *  (migration 00152) — read-only truthiness flag for the 7 call
           *  sites that only need "does this user have a BYOK key", now that
           *  `authenticated` no longer has SELECT on the ciphertext column
           *  itself. Not settable — omitted from Insert/Update below. */
          has_anthropic_key: boolean;
          ai_daily_limit: number;
          ai_starter_credits: number;
          onboarding_completed_at: string | null;
          mcp_connected_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          email: string;
          full_name?: string | null;
          avatar_url?: string | null;
          bio?: string | null;
          github_username?: string | null;
          contact_info?: string | null;
          notification_preferences?: {
            comments: boolean;
            votes: boolean;
            collaborators: boolean;
            status_changes: boolean;
            task_mentions: boolean;
            comment_mentions: boolean;
            email_notifications: boolean;
            collaboration_requests: boolean;
            collaboration_responses: boolean;
            discussion_mentions: boolean;
            discussions: boolean;
            compliance_alerts?: boolean;
            team_chat_mentions?: boolean;
          };
          default_board_columns?: { title: string; is_done_column: boolean }[] | null;
          feed_preferences?: { view?: string; status?: string; sort?: string };
          model_tier_map?: ModelTierMapStored | null;
          terminal_model?: string | null;
          terminal_codex_model?: string | null;
          terminal_codex_effort?: string | null;
          terminal_antigravity_model?: string | null;
          terminal_antigravity_effort?: string | null;
          terminal_auto_accept?: boolean;
          terminal_remote_control?: boolean;
          terminal_effort?: string | null;
          terminal_auto_compact?: number | null;
          terminal_codex_auto_compact?: number | null;
          terminal_agent?: "claude" | "codex" | "antigravity";
          terminal_agent_toast_seen_at?: string | null;
          is_admin?: boolean;
          is_super_admin?: boolean;
          is_bot?: boolean;
          ai_enabled?: boolean;
          encrypted_anthropic_key?: string | null;
          ai_daily_limit?: number;
          ai_starter_credits?: number;
          onboarding_completed_at?: string | null;
          mcp_connected_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          email?: string;
          full_name?: string | null;
          avatar_url?: string | null;
          bio?: string | null;
          github_username?: string | null;
          contact_info?: string | null;
          notification_preferences?: {
            comments: boolean;
            votes: boolean;
            collaborators: boolean;
            status_changes: boolean;
            task_mentions: boolean;
            comment_mentions: boolean;
            email_notifications: boolean;
            collaboration_requests: boolean;
            collaboration_responses: boolean;
            discussion_mentions: boolean;
            discussions: boolean;
            compliance_alerts?: boolean;
            team_chat_mentions?: boolean;
          };
          default_board_columns?: { title: string; is_done_column: boolean }[] | null;
          feed_preferences?: { view?: string; status?: string; sort?: string };
          model_tier_map?: ModelTierMapStored | null;
          terminal_model?: string | null;
          terminal_codex_model?: string | null;
          terminal_codex_effort?: string | null;
          terminal_antigravity_model?: string | null;
          terminal_antigravity_effort?: string | null;
          terminal_auto_accept?: boolean;
          terminal_remote_control?: boolean;
          terminal_effort?: string | null;
          terminal_auto_compact?: number | null;
          terminal_codex_auto_compact?: number | null;
          terminal_agent?: "claude" | "codex" | "antigravity";
          terminal_agent_toast_seen_at?: string | null;
          is_admin?: boolean;
          is_super_admin?: boolean;
          is_bot?: boolean;
          ai_enabled?: boolean;
          encrypted_anthropic_key?: string | null;
          ai_daily_limit?: number;
          ai_starter_credits?: number;
          onboarding_completed_at?: string | null;
          mcp_connected_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      ideas: {
        Row: {
          id: string;
          title: string;
          description: string;
          author_id: string;
          status: "open" | "in_progress" | "completed" | "archived";
          visibility: "public" | "private";
          tags: string[];
          github_url: string | null;
          upvotes: number;
          comment_count: number;
          collaborator_count: number;
          discussion_count: number;
          attachment_count: number;
          project_kit_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          title: string;
          description: string;
          author_id: string;
          status?: "open" | "in_progress" | "completed" | "archived";
          visibility?: "public" | "private";
          tags?: string[];
          github_url?: string | null;
          upvotes?: number;
          comment_count?: number;
          collaborator_count?: number;
          discussion_count?: number;
          attachment_count?: number;
          project_kit_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          title?: string;
          description?: string;
          author_id?: string;
          status?: "open" | "in_progress" | "completed" | "archived";
          visibility?: "public" | "private";
          tags?: string[];
          github_url?: string | null;
          upvotes?: number;
          comment_count?: number;
          collaborator_count?: number;
          discussion_count?: number;
          attachment_count?: number;
          project_kit_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ideas_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ideas_project_kit_id_fkey";
            columns: ["project_kit_id"];
            isOneToOne: false;
            referencedRelation: "project_kits";
            referencedColumns: ["id"];
          },
        ];
      };
      comments: {
        Row: {
          id: string;
          idea_id: string;
          author_id: string;
          parent_comment_id: string | null;
          content: string;
          type: "comment" | "suggestion" | "question";
          is_incorporated: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          author_id: string;
          parent_comment_id?: string | null;
          content: string;
          type?: "comment" | "suggestion" | "question";
          is_incorporated?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          author_id?: string;
          parent_comment_id?: string | null;
          content?: string;
          type?: "comment" | "suggestion" | "question";
          is_incorporated?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "comments_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "comments_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "comments_parent_comment_id_fkey";
            columns: ["parent_comment_id"];
            isOneToOne: false;
            referencedRelation: "comments";
            referencedColumns: ["id"];
          },
        ];
      };
      collaborators: {
        Row: {
          id: string;
          idea_id: string;
          user_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          user_id: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          user_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "collaborators_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "collaborators_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      votes: {
        Row: {
          id: string;
          idea_id: string;
          user_id: string;
          type: "upvote" | "downvote";
          created_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          user_id: string;
          type?: "upvote" | "downvote";
          created_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          user_id?: string;
          type?: "upvote" | "downvote";
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "votes_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "votes_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      board_columns: {
        Row: {
          id: string;
          idea_id: string;
          title: string;
          position: number;
          is_done_column: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          title: string;
          position?: number;
          is_done_column?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          title?: string;
          position?: number;
          is_done_column?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "board_columns_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      board_task_counters: {
        Row: {
          idea_id: string;
          last_number: number;
        };
        Insert: {
          idea_id: string;
          last_number?: number;
        };
        Update: {
          idea_id?: string;
          last_number?: number;
        };
        Relationships: [
          {
            foreignKeyName: "board_task_counters_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: true;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      board_tasks: {
        Row: {
          id: string;
          idea_id: string;
          column_id: string;
          title: string;
          description: string | null;
          assignee_id: string | null;
          position: number;
          task_number: number;
          due_date: string | null;
          workflow_step_total: number;
          workflow_step_completed: number;
          workflow_step_in_progress: number;
          workflow_step_failed: number;
          workflow_step_awaiting_approval: number;
          workflow_step_started_at: string | null;
          workflow_active_step_title: string | null;
          workflow_active_agent_name: string | null;
          workflow_template_name: string | null;
          archived: boolean;
          attachment_count: number;
          comment_count: number;
          cover_image_path: string | null;
          discussion_id: string | null;
          working_started_at: string | null;
          last_activity_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          column_id: string;
          title: string;
          description?: string | null;
          assignee_id?: string | null;
          position?: number;
          task_number?: number;
          due_date?: string | null;
          workflow_step_total?: number;
          workflow_step_completed?: number;
          workflow_step_in_progress?: number;
          workflow_step_failed?: number;
          workflow_step_awaiting_approval?: number;
          workflow_step_started_at?: string | null;
          workflow_active_step_title?: string | null;
          archived?: boolean;
          attachment_count?: number;
          comment_count?: number;
          cover_image_path?: string | null;
          discussion_id?: string | null;
          working_started_at?: string | null;
          last_activity_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          column_id?: string;
          title?: string;
          description?: string | null;
          assignee_id?: string | null;
          position?: number;
          task_number?: number;
          due_date?: string | null;
          workflow_step_total?: number;
          workflow_step_completed?: number;
          workflow_step_in_progress?: number;
          workflow_step_failed?: number;
          workflow_step_awaiting_approval?: number;
          workflow_step_started_at?: string | null;
          workflow_active_step_title?: string | null;
          archived?: boolean;
          attachment_count?: number;
          comment_count?: number;
          cover_image_path?: string | null;
          discussion_id?: string | null;
          working_started_at?: string | null;
          last_activity_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "board_tasks_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_tasks_column_id_fkey";
            columns: ["column_id"];
            isOneToOne: false;
            referencedRelation: "board_columns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_tasks_assignee_id_fkey";
            columns: ["assignee_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_tasks_discussion_id_fkey";
            columns: ["discussion_id"];
            isOneToOne: false;
            referencedRelation: "idea_discussions";
            referencedColumns: ["id"];
          },
        ];
      };
      board_labels: {
        Row: {
          id: string;
          idea_id: string;
          name: string;
          color: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          name: string;
          color?: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          name?: string;
          color?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "board_labels_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      board_task_labels: {
        Row: {
          id: string;
          task_id: string;
          label_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          task_id: string;
          label_id: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          task_id?: string;
          label_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "board_task_labels_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_task_labels_label_id_fkey";
            columns: ["label_id"];
            isOneToOne: false;
            referencedRelation: "board_labels";
            referencedColumns: ["id"];
          },
        ];
      };
      ai_prompt_templates: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          prompt_text: string;
          type: "enhance" | "generate";
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          prompt_text: string;
          type?: "enhance" | "generate";
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          prompt_text?: string;
          type?: "enhance" | "generate";
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ai_prompt_templates_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_templates: {
        Row: {
          id: string;
          idea_id: string;
          name: string;
          description: string | null;
          steps: WorkflowTemplateStep[];
          usage_count: number;
          created_by: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          name: string;
          description?: string | null;
          steps?: WorkflowTemplateStep[];
          usage_count?: number;
          created_by: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          name?: string;
          description?: string | null;
          steps?: WorkflowTemplateStep[];
          usage_count?: number;
          created_by?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_templates_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_templates_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_auto_rules: {
        Row: {
          id: string;
          idea_id: string;
          label_id: string;
          template_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          label_id: string;
          template_id: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          label_id?: string;
          template_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_auto_rules_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_auto_rules_label_id_fkey";
            columns: ["label_id"];
            isOneToOne: false;
            referencedRelation: "board_labels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_auto_rules_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "workflow_templates";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_suggestions: {
        Row: {
          id: string;
          idea_id: string;
          task_id: string;
          label_id: string | null;
          rule_id: string | null;
          suggested_template_id: string | null;
          recommended_template_id: string | null;
          replacement_template_id: string | null;
          status: "suggested" | "accepted" | "replaced" | "dismissed";
          source: "ai" | "heuristic" | "agent";
          ai_confidence: number | null;
          reason: string | null;
          detected_categories: Json | null;
          adjudication_started_at: string | null;
          created_at: string;
          resolved_at: string | null;
          resolved_by: string | null;
        };
        Insert: {
          id?: string;
          idea_id: string;
          task_id: string;
          label_id: string | null;
          rule_id?: string | null;
          suggested_template_id?: string | null;
          recommended_template_id?: string | null;
          replacement_template_id?: string | null;
          status?: "suggested" | "accepted" | "replaced" | "dismissed";
          source?: "ai" | "heuristic" | "agent";
          ai_confidence?: number | null;
          reason?: string | null;
          detected_categories?: Json | null;
          adjudication_started_at?: string | null;
          created_at?: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
        };
        Update: {
          id?: string;
          idea_id?: string;
          task_id?: string;
          label_id?: string | null;
          rule_id?: string | null;
          suggested_template_id?: string | null;
          recommended_template_id?: string | null;
          replacement_template_id?: string | null;
          status?: "suggested" | "accepted" | "replaced" | "dismissed";
          source?: "ai" | "heuristic" | "agent";
          ai_confidence?: number | null;
          reason?: string | null;
          detected_categories?: Json | null;
          adjudication_started_at?: string | null;
          created_at?: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_suggestions_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_suggestions_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_suggestions_label_id_fkey";
            columns: ["label_id"];
            isOneToOne: false;
            referencedRelation: "board_labels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_suggestions_rule_id_fkey";
            columns: ["rule_id"];
            isOneToOne: false;
            referencedRelation: "workflow_auto_rules";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_suggestions_suggested_template_id_fkey";
            columns: ["suggested_template_id"];
            isOneToOne: false;
            referencedRelation: "workflow_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_suggestions_recommended_template_id_fkey";
            columns: ["recommended_template_id"];
            isOneToOne: false;
            referencedRelation: "workflow_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_suggestions_replacement_template_id_fkey";
            columns: ["replacement_template_id"];
            isOneToOne: false;
            referencedRelation: "workflow_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_suggestions_resolved_by_fkey";
            columns: ["resolved_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_runs: {
        Row: {
          id: string;
          task_id: string;
          template_id: string | null;
          status: "pending" | "running" | "paused" | "completed" | "failed";
          current_step: number;
          started_by: string | null;
          started_at: string | null;
          completed_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          task_id: string;
          template_id?: string | null;
          status?: "pending" | "running" | "paused" | "completed" | "failed";
          current_step?: number;
          started_by?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          task_id?: string;
          template_id?: string | null;
          status?: "pending" | "running" | "paused" | "completed" | "failed";
          current_step?: number | null;
          started_by?: string | null;
          started_at?: string | null;
          completed_at?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_runs_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_runs_template_id_fkey";
            columns: ["template_id"];
            isOneToOne: false;
            referencedRelation: "workflow_templates";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_runs_started_by_fkey";
            columns: ["started_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      task_workflow_steps: {
        Row: {
          id: string;
          task_id: string;
          idea_id: string;
          run_id: string | null;
          bot_id: string | null;
          claimed_by: string | null;
          claim_token_hash: string | null;
          work_token_hash: string | null;
          title: string;
          description: string | null;
          status: "pending" | "in_progress" | "completed" | "failed" | "awaiting_approval" | "skipped";
          position: number;
          step_order: number | null;
          agent_role: string | null;
          output: string | null;
          human_check_required: boolean;
          comment_count: number;
          started_at: string | null;
          completed_at: string | null;
          created_at: string;
          expected_deliverables: string[];
          match_tier: string | null;
          model_tier: string | null;
          effort_override: string | null;
          executed_model: string | null;
          /** Migration 00171 (Codex model-tier task, FR-8). Self-reported
           *  reasoning-effort level ('minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'unknown')
           *  the step actually ran with, paired with executed_model. */
          reasoning_effort_used: string | null;
          tier_honored: boolean | null;
          persona_used: string | null;
          persona_honored: boolean | null;
          attested_agent_type: string | null;
          attested_agent_id: string | null;
          attested_at: string | null;
          ran_in_own_agent: "confirmed" | "other_agent" | "not_confirmed" | "cant_confirm" | null;
          /** Migration 00234 (card 1160): times this step has been claimed; a person's Retry resets it. */
          claim_count: number;
          skills_used: string[] | null;
          /** Migration 00195 (card 5d0665a2). Set once, by the code that observed
           *  the model failure (fail_step's explicit model_unavailable rescue;
           *  a reported model name never sets it). Rescue-once guard on this row; the
           *  newest same-UTC-day row across the board is the live marker. */
          model_unavailable_at: string | null;
          /** Migration 00195. The concrete model name resolved server-side at
           *  write time — paired with model_unavailable_at. */
          model_unavailable_model: string | null;
          /** Migration 00213. What the claim directed (model, effort), saved at claim time. */
          directed_model: string | null;
          directed_effort: string | null;
          updated_at: string;
        };
        Insert: {
          id?: string;
          task_id: string;
          idea_id: string;
          run_id?: string | null;
          bot_id?: string | null;
          claimed_by?: string | null;
          claim_token_hash?: string | null;
          work_token_hash?: string | null;
          title: string;
          description?: string | null;
          status?: "pending" | "in_progress" | "completed" | "failed" | "awaiting_approval" | "skipped";
          position?: number;
          step_order?: number | null;
          agent_role?: string | null;
          output?: string | null;
          human_check_required?: boolean;
          expected_deliverables?: string[];
          match_tier?: string | null;
          model_tier?: string | null;
          effort_override?: string | null;
          executed_model?: string | null;
          reasoning_effort_used?: string | null;
          tier_honored?: boolean | null;
          persona_used?: string | null;
          persona_honored?: boolean | null;
          attested_agent_type?: string | null;
          attested_agent_id?: string | null;
          attested_at?: string | null;
          ran_in_own_agent?: "confirmed" | "other_agent" | "not_confirmed" | "cant_confirm" | null;
          claim_count?: number;
          skills_used?: string[] | null;
          model_unavailable_at?: string | null;
          model_unavailable_model?: string | null;
          directed_model?: string | null;
          directed_effort?: string | null;
          comment_count?: number;
          started_at?: string | null;
          completed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          task_id?: string;
          idea_id?: string;
          run_id?: string | null;
          bot_id?: string | null;
          claimed_by?: string | null;
          claim_token_hash?: string | null;
          work_token_hash?: string | null;
          title?: string;
          description?: string | null;
          status?: "pending" | "in_progress" | "completed" | "failed" | "awaiting_approval" | "skipped";
          position?: number;
          step_order?: number | null;
          agent_role?: string | null;
          output?: string | null;
          human_check_required?: boolean;
          expected_deliverables?: string[];
          match_tier?: string | null;
          model_tier?: string | null;
          effort_override?: string | null;
          executed_model?: string | null;
          reasoning_effort_used?: string | null;
          tier_honored?: boolean | null;
          persona_used?: string | null;
          persona_honored?: boolean | null;
          attested_agent_type?: string | null;
          attested_agent_id?: string | null;
          attested_at?: string | null;
          ran_in_own_agent?: "confirmed" | "other_agent" | "not_confirmed" | "cant_confirm" | null;
          claim_count?: number;
          skills_used?: string[] | null;
          model_unavailable_at?: string | null;
          model_unavailable_model?: string | null;
          directed_model?: string | null;
          directed_effort?: string | null;
          comment_count?: number;
          started_at?: string | null;
          completed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "task_workflow_steps_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "task_workflow_steps_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "task_workflow_steps_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "workflow_runs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "task_workflow_steps_bot_id_fkey";
            columns: ["bot_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "task_workflow_steps_claimed_by_fkey";
            columns: ["claimed_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      session_main_usage_hours: {
        Row: {
          id: string;
          conversation_id: string;
          user_id: string;
          idea_id: string;
          hour: string;
          model: string;
          calls: number;
          input_tokens: number;
          output_tokens: number;
          cache_read_tokens: number;
          cache_write_5m_tokens: number;
          cache_write_1h_tokens: number;
          updated_at: string;
        };
        Insert: {
          id?: string;
          conversation_id: string;
          user_id: string;
          idea_id: string;
          hour: string;
          model: string;
          calls?: number;
          input_tokens?: number;
          output_tokens?: number;
          cache_read_tokens?: number;
          cache_write_5m_tokens?: number;
          cache_write_1h_tokens?: number;
          updated_at?: string;
        };
        Update: {
          id?: string;
          conversation_id?: string;
          user_id?: string;
          idea_id?: string;
          hour?: string;
          model?: string;
          calls?: number;
          input_tokens?: number;
          output_tokens?: number;
          cache_read_tokens?: number;
          cache_write_5m_tokens?: number;
          cache_write_1h_tokens?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "session_main_usage_hours_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "session_main_usage_hours_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      session_main_usage: {
        Row: {
          conversation_id: string;
          user_id: string;
          idea_id: string;
          machine_label: string | null;
          first_call_at: string | null;
          last_call_at: string | null;
          step_ids: string[];
          reported_at: string;
        };
        Insert: {
          conversation_id: string;
          user_id: string;
          idea_id: string;
          machine_label?: string | null;
          first_call_at?: string | null;
          last_call_at?: string | null;
          step_ids?: string[];
          reported_at?: string;
        };
        Update: {
          conversation_id?: string;
          user_id?: string;
          idea_id?: string;
          machine_label?: string | null;
          first_call_at?: string | null;
          last_call_at?: string | null;
          step_ids?: string[];
          reported_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "session_main_usage_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "session_main_usage_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_step_usage: {
        Row: {
          id: string;
          step_id: string;
          run_id: string | null;
          idea_id: string;
          outcome: "completed" | "awaiting_approval" | "failed";
          model: string;
          calls: number;
          input_tokens: number;
          output_tokens: number;
          cache_read_tokens: number;
          cache_write_5m_tokens: number;
          cache_write_1h_tokens: number;
          output_estimated: boolean;
          reported_by: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          step_id: string;
          run_id?: string | null;
          idea_id: string;
          outcome: "completed" | "awaiting_approval" | "failed";
          model: string;
          calls?: number;
          input_tokens?: number;
          output_tokens?: number;
          cache_read_tokens?: number;
          cache_write_5m_tokens?: number;
          cache_write_1h_tokens?: number;
          output_estimated?: boolean;
          reported_by?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          step_id?: string;
          run_id?: string | null;
          idea_id?: string;
          outcome?: "completed" | "awaiting_approval" | "failed";
          model?: string;
          calls?: number;
          input_tokens?: number;
          output_tokens?: number;
          cache_read_tokens?: number;
          cache_write_5m_tokens?: number;
          cache_write_1h_tokens?: number;
          output_estimated?: boolean;
          reported_by?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_step_usage_step_id_fkey";
            columns: ["step_id"];
            isOneToOne: false;
            referencedRelation: "task_workflow_steps";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_step_usage_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "workflow_runs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_step_usage_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_step_usage_reported_by_fkey";
            columns: ["reported_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_step_unmeasured: {
        Row: {
          id: string;
          step_id: string;
          run_id: string | null;
          idea_id: string;
          outcome: "completed" | "awaiting_approval" | "failed";
          kind: "unavailable" | "no_transcript" | "unreadable" | "codex" | "antigravity";
          reason: string | null;
          reported_by: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          step_id: string;
          run_id?: string | null;
          idea_id: string;
          outcome: "completed" | "awaiting_approval" | "failed";
          kind: "unavailable" | "no_transcript" | "unreadable" | "codex" | "antigravity";
          reason?: string | null;
          reported_by?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          step_id?: string;
          run_id?: string | null;
          idea_id?: string;
          outcome?: "completed" | "awaiting_approval" | "failed";
          kind?: "unavailable" | "no_transcript" | "unreadable" | "codex" | "antigravity";
          reason?: string | null;
          reported_by?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_step_unmeasured_step_id_fkey";
            columns: ["step_id"];
            isOneToOne: false;
            referencedRelation: "task_workflow_steps";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_step_unmeasured_run_id_fkey";
            columns: ["run_id"];
            isOneToOne: false;
            referencedRelation: "workflow_runs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_step_unmeasured_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_step_unmeasured_reported_by_fkey";
            columns: ["reported_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_step_comments: {
        Row: {
          id: string;
          step_id: string;
          idea_id: string;
          author_id: string;
          type: "comment" | "output" | "failure" | "approval" | "changes_requested";
          content: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          step_id: string;
          idea_id: string;
          author_id: string;
          type?: "comment" | "output" | "failure" | "approval" | "changes_requested";
          content: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          step_id?: string;
          idea_id?: string;
          author_id?: string;
          type?: "comment" | "output" | "failure" | "approval" | "changes_requested";
          content?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_step_comments_step_id_fkey";
            columns: ["step_id"];
            isOneToOne: false;
            referencedRelation: "task_workflow_steps";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_step_comments_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "workflow_step_comments_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      board_task_activity: {
        Row: {
          id: string;
          task_id: string;
          idea_id: string;
          actor_id: string;
          action: string;
          details: Json | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          task_id: string;
          idea_id: string;
          actor_id: string;
          action: string;
          details?: Json | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          task_id?: string;
          idea_id?: string;
          actor_id?: string;
          action?: string;
          details?: Json | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "board_task_activity_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_task_activity_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_task_activity_actor_id_fkey";
            columns: ["actor_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      team_chat_messages: {
        Row: {
          id: string;
          idea_id: string;
          author_id: string;
          body: string;
          posted_via: "board" | "ai_session" | "agent" | "telegram" | "whatsapp";
          mentions: string[];
          edited_at: string | null;
          deleted_at: string | null;
          deleted_by: string | null;
          created_at: string;
          search: unknown;
          session_tool: "claude" | "codex" | "antigravity" | null;
          reply_to_message_id: string | null;
          pictures: Json;
        };
        Insert: {
          id?: string;
          idea_id: string;
          author_id: string;
          body: string;
          posted_via?: "board" | "ai_session" | "agent" | "telegram" | "whatsapp";
          mentions?: string[];
          edited_at?: string | null;
          deleted_at?: string | null;
          deleted_by?: string | null;
          created_at?: string;
          session_tool?: "claude" | "codex" | "antigravity" | null;
          reply_to_message_id?: string | null;
          pictures?: Json;
        };
        Update: {
          id?: string;
          idea_id?: string;
          author_id?: string;
          body?: string;
          posted_via?: "board" | "ai_session" | "agent" | "telegram" | "whatsapp";
          mentions?: string[];
          edited_at?: string | null;
          deleted_at?: string | null;
          deleted_by?: string | null;
          created_at?: string;
          session_tool?: "claude" | "codex" | "antigravity" | null;
          reply_to_message_id?: string | null;
          pictures?: Json;
        };
        Relationships: [
          {
            foreignKeyName: "team_chat_messages_reply_fk";
            columns: ["reply_to_message_id"];
            isOneToOne: false;
            referencedRelation: "team_chat_messages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "team_chat_messages_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "team_chat_messages_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "team_chat_messages_deleted_by_fkey";
            columns: ["deleted_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      team_chat_reads: {
        Row: {
          idea_id: string;
          user_id: string;
          last_read_at: string;
          last_seen_at: string;
        };
        Insert: {
          idea_id: string;
          user_id: string;
          last_read_at?: string;
          last_seen_at?: string;
        };
        Update: {
          idea_id?: string;
          user_id?: string;
          last_read_at?: string;
          last_seen_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "team_chat_reads_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "team_chat_reads_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      chat_app_links: {
        Row: {
          user_id: string;
          app: ChatApp;
          external_id: string;
          username: string | null;
          display_name: string | null;
          connected_at: string;
          blocked_at: string | null;
          next_send_at: string;
        };
        Insert: {
          user_id: string;
          app: ChatApp;
          external_id: string;
          username?: string | null;
          display_name?: string | null;
          connected_at?: string;
          blocked_at?: string | null;
          next_send_at?: string;
        };
        Update: {
          user_id?: string;
          app?: ChatApp;
          external_id?: string;
          username?: string | null;
          display_name?: string | null;
          connected_at?: string;
          blocked_at?: string | null;
          next_send_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "chat_app_links_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      chat_app_connect_codes: {
        Row: {
          user_id: string;
          app: ChatApp;
          code_hash: string;
          expires_at: string;
          used_at: string | null;
          result: "connected" | "already_linked" | "other_connected" | null;
          created_at: string;
          idea_id: string | null;
        };
        Insert: {
          user_id: string;
          app: ChatApp;
          code_hash: string;
          expires_at: string;
          used_at?: string | null;
          result?: "connected" | "already_linked" | "other_connected" | null;
          created_at?: string;
          idea_id?: string | null;
        };
        Update: {
          user_id?: string;
          app?: ChatApp;
          code_hash?: string;
          expires_at?: string;
          used_at?: string | null;
          result?: "connected" | "already_linked" | "other_connected" | null;
          created_at?: string;
          idea_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "chat_app_connect_codes_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "chat_app_connect_codes_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      chat_app_setups: {
        Row: {
          user_id: string;
          app: ChatApp;
          first_connected_at: string;
        };
        Insert: {
          user_id: string;
          app: ChatApp;
          first_connected_at?: string;
        };
        Update: {
          user_id?: string;
          app?: ChatApp;
          first_connected_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "chat_app_setups_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      team_chat_handovers: {
        Row: {
          id: string;
          message_id: string;
          idea_id: string;
          owner_id: string;
          tool: "claude" | "codex" | "antigravity";
          target_sid: string | null;
          state: "choosing" | "waiting" | "handing" | "passed" | "unsure" | "cancelled" | "expired" | "refused";
          reason: string | null;
          claim_id: string | null;
          claimed_at: string | null;
          passed_at: string | null;
          owner_spoke_at: string | null;
          target_label: string | null;
          tg_chat_id: string | null;
          tg_question_message_id: string | null;
          tg_status_message_id: string | null;
          tg_shown_reason: string | null;
          any_tool: boolean;
          created_at: string;
          expires_at: string;
        };
        Insert: {
          id?: string;
          message_id: string;
          idea_id: string;
          owner_id: string;
          tool: "claude" | "codex" | "antigravity";
          target_sid?: string | null;
          state?: "choosing" | "waiting" | "handing" | "passed" | "unsure" | "cancelled" | "expired" | "refused";
          reason?: string | null;
          claim_id?: string | null;
          claimed_at?: string | null;
          passed_at?: string | null;
          owner_spoke_at?: string | null;
          target_label?: string | null;
          tg_chat_id?: string | null;
          tg_question_message_id?: string | null;
          tg_status_message_id?: string | null;
          tg_shown_reason?: string | null;
          any_tool?: boolean;
          created_at?: string;
          expires_at?: string;
        };
        Update: {
          id?: string;
          message_id?: string;
          idea_id?: string;
          owner_id?: string;
          tool?: "claude" | "codex" | "antigravity";
          target_sid?: string | null;
          state?: "choosing" | "waiting" | "handing" | "passed" | "unsure" | "cancelled" | "expired" | "refused";
          reason?: string | null;
          claim_id?: string | null;
          claimed_at?: string | null;
          passed_at?: string | null;
          owner_spoke_at?: string | null;
          target_label?: string | null;
          tg_chat_id?: string | null;
          tg_question_message_id?: string | null;
          tg_status_message_id?: string | null;
          tg_shown_reason?: string | null;
          any_tool?: boolean;
          created_at?: string;
          expires_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "team_chat_handovers_message_id_fkey";
            columns: ["message_id"];
            isOneToOne: false;
            referencedRelation: "team_chat_messages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "team_chat_handovers_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "team_chat_handovers_owner_id_fkey";
            columns: ["owner_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      team_chat_message_sessions: {
        Row: {
          message_id: string;
          sid: string;
          user_id: string;
          created_at: string;
        };
        Insert: {
          message_id: string;
          sid: string;
          user_id: string;
          created_at?: string;
        };
        Update: {
          message_id?: string;
          sid?: string;
          user_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "team_chat_message_sessions_message_id_fkey";
            columns: ["message_id"];
            isOneToOne: true;
            referencedRelation: "team_chat_messages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "team_chat_message_sessions_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      chat_app_mutes: {
        Row: {
          user_id: string;
          app: ChatApp;
          idea_id: string;
          created_at: string;
        };
        Insert: {
          user_id: string;
          app: ChatApp;
          idea_id: string;
          created_at?: string;
        };
        Update: {
          user_id?: string;
          app?: ChatApp;
          idea_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "chat_app_mutes_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "chat_app_mutes_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      chat_app_deliveries: {
        Row: {
          id: string;
          app: ChatApp;
          user_id: string;
          idea_id: string;
          message_id: string;
          kind: "post" | "remove";
          state: ChatAppDeliveryState;
          due_at: string;
          lease_until: string | null;
          attempts: number;
          external_chat_id: string | null;
          external_message_id: string | null;
          external_message_ids: string[] | null;
          reason: string | null;
          created_at: string;
          sent_at: string | null;
        };
        Insert: {
          id?: string;
          app: ChatApp;
          user_id: string;
          idea_id: string;
          message_id: string;
          kind: "post" | "remove";
          state?: ChatAppDeliveryState;
          due_at?: string;
          lease_until?: string | null;
          attempts?: number;
          external_chat_id?: string | null;
          external_message_id?: string | null;
          external_message_ids?: string[] | null;
          reason?: string | null;
          created_at?: string;
          sent_at?: string | null;
        };
        Update: {
          id?: string;
          app?: ChatApp;
          user_id?: string;
          idea_id?: string;
          message_id?: string;
          kind?: "post" | "remove";
          state?: ChatAppDeliveryState;
          due_at?: string;
          lease_until?: string | null;
          attempts?: number;
          external_chat_id?: string | null;
          external_message_id?: string | null;
          external_message_ids?: string[] | null;
          reason?: string | null;
          created_at?: string;
          sent_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "chat_app_deliveries_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "chat_app_deliveries_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "chat_app_deliveries_message_id_fkey";
            columns: ["message_id"];
            isOneToOne: false;
            referencedRelation: "team_chat_messages";
            referencedColumns: ["id"];
          },
        ];
      };
      chat_app_inbound: {
        Row: {
          id: string;
          app: ChatApp;
          update_id: number;
          user_id: string | null;
          chat_message_id: string;
          body: string | null;
          idea_id: string | null;
          prompt_message_id: string | null;
          pictures: Json;
          media_group_id: string | null;
          album_leader: boolean;
          chosen_sid: string | null;
          mention: string | null;
          state: ChatAppInboundState;
          created_at: string;
          expires_at: string;
        };
        Insert: {
          id?: string;
          app: ChatApp;
          update_id: number;
          user_id?: string | null;
          chat_message_id?: string;
          body?: string | null;
          idea_id?: string | null;
          prompt_message_id?: string | null;
          pictures?: Json;
          media_group_id?: string | null;
          album_leader?: boolean;
          chosen_sid?: string | null;
          mention?: string | null;
          state?: ChatAppInboundState;
          created_at?: string;
          expires_at?: string;
        };
        Update: {
          id?: string;
          app?: ChatApp;
          update_id?: number;
          user_id?: string | null;
          chat_message_id?: string;
          body?: string | null;
          idea_id?: string | null;
          prompt_message_id?: string | null;
          pictures?: Json;
          media_group_id?: string | null;
          album_leader?: boolean;
          chosen_sid?: string | null;
          mention?: string | null;
          state?: ChatAppInboundState;
          created_at?: string;
          expires_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "chat_app_inbound_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "chat_app_inbound_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      chat_app_state: {
        Row: {
          app: ChatApp;
          bot_username: string | null;
          key_fingerprint: string | null;
          webhook_set_at: string | null;
          paused_until: string | null;
        };
        Insert: {
          app: ChatApp;
          bot_username?: string | null;
          key_fingerprint?: string | null;
          webhook_set_at?: string | null;
          paused_until?: string | null;
        };
        Update: {
          app?: ChatApp;
          bot_username?: string | null;
          key_fingerprint?: string | null;
          webhook_set_at?: string | null;
          paused_until?: string | null;
        };
        Relationships: [
        ];
      };
      board_task_comments: {
        Row: {
          id: string;
          task_id: string;
          idea_id: string;
          author_id: string;
          content: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          task_id: string;
          idea_id: string;
          author_id: string;
          content: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          task_id?: string;
          idea_id?: string;
          author_id?: string;
          content?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "board_task_comments_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_task_comments_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_task_comments_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      board_task_attachments: {
        Row: {
          id: string;
          task_id: string;
          idea_id: string;
          uploaded_by: string;
          file_name: string;
          file_size: number;
          content_type: string;
          storage_path: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          task_id: string;
          idea_id: string;
          uploaded_by: string;
          file_name: string;
          file_size: number;
          content_type: string;
          storage_path: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          task_id?: string;
          idea_id?: string;
          uploaded_by?: string;
          file_name?: string;
          file_size?: number;
          content_type?: string;
          storage_path?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "board_task_attachments_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_task_attachments_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "board_task_attachments_uploaded_by_fkey";
            columns: ["uploaded_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      idea_role_match_cache: {
        Row: {
          idea_id: string;
          signature: string;
          matches: Json;
          updated_at: string;
        };
        Insert: {
          idea_id: string;
          signature: string;
          matches: Json;
          updated_at?: string;
        };
        Update: {
          idea_id?: string;
          signature?: string;
          matches?: Json;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "idea_role_match_cache_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: true;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          }
        ];
      };
      idea_project_paths: {
        Row: {
          id: string;
          idea_id: string;
          owner_user_id: string;
          hostname: string;
          absolute_path: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          owner_user_id: string;
          hostname: string;
          absolute_path: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          owner_user_id?: string;
          hostname?: string;
          absolute_path?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "idea_project_paths_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "idea_project_paths_owner_user_id_fkey";
            columns: ["owner_user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      idea_attachments: {
        Row: {
          id: string;
          idea_id: string;
          uploaded_by: string;
          file_name: string;
          file_size: number;
          content_type: string;
          storage_path: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          uploaded_by: string;
          file_name: string;
          file_size: number;
          content_type: string;
          storage_path: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          uploaded_by?: string;
          file_name?: string;
          file_size?: number;
          content_type?: string;
          storage_path?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "idea_attachments_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "idea_attachments_uploaded_by_fkey";
            columns: ["uploaded_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      discussion_attachments: {
        Row: {
          id: string;
          discussion_id: string;
          idea_id: string;
          reply_id: string | null;
          uploaded_by: string;
          file_name: string;
          file_size: number;
          content_type: string;
          storage_path: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          discussion_id: string;
          idea_id: string;
          reply_id?: string | null;
          uploaded_by: string;
          file_name: string;
          file_size: number;
          content_type: string;
          storage_path: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          discussion_id?: string;
          idea_id?: string;
          reply_id?: string | null;
          uploaded_by?: string;
          file_name?: string;
          file_size?: number;
          content_type?: string;
          storage_path?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "discussion_attachments_discussion_id_fkey";
            columns: ["discussion_id"];
            isOneToOne: false;
            referencedRelation: "idea_discussions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "discussion_attachments_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "discussion_attachments_reply_id_fkey";
            columns: ["reply_id"];
            isOneToOne: false;
            referencedRelation: "idea_discussion_replies";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "discussion_attachments_uploaded_by_fkey";
            columns: ["uploaded_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      notifications: {
        Row: {
          id: string;
          user_id: string;
          actor_id: string;
          type:
            | "comment"
            | "vote"
            | "collaborator"
            | "user_deleted"
            | "status_change"
            | "task_mention"
            | "comment_mention"
            | "collaboration_request"
            | "collaboration_response"
            | "discussion"
            | "discussion_reply"
            | "discussion_mention"
            | "step_compliance"
            | "team_chat_mention";
          idea_id: string | null;
          comment_id: string | null;
          task_comment_id: string | null;
          team_chat_message_id: string | null;
          task_id: string | null;
          collaboration_request_id: string | null;
          discussion_id: string | null;
          reply_id: string | null;
          read: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          actor_id: string;
          type:
            | "comment"
            | "vote"
            | "collaborator"
            | "user_deleted"
            | "status_change"
            | "task_mention"
            | "comment_mention"
            | "collaboration_request"
            | "collaboration_response"
            | "discussion"
            | "discussion_reply"
            | "discussion_mention"
            | "step_compliance"
            | "team_chat_mention";
          idea_id?: string | null;
          comment_id?: string | null;
          task_comment_id?: string | null;
          team_chat_message_id?: string | null;
          task_id?: string | null;
          collaboration_request_id?: string | null;
          discussion_id?: string | null;
          reply_id?: string | null;
          read?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          actor_id?: string;
          type?:
            | "comment"
            | "vote"
            | "collaborator"
            | "user_deleted"
            | "status_change"
            | "task_mention"
            | "comment_mention"
            | "collaboration_request"
            | "collaboration_response"
            | "discussion"
            | "discussion_reply"
            | "discussion_mention"
            | "step_compliance"
            | "team_chat_mention";
          idea_id?: string | null;
          comment_id?: string | null;
          task_comment_id?: string | null;
          team_chat_message_id?: string | null;
          task_id?: string | null;
          collaboration_request_id?: string | null;
          discussion_id?: string | null;
          reply_id?: string | null;
          read?: boolean;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notifications_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_actor_id_fkey";
            columns: ["actor_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_comment_id_fkey";
            columns: ["comment_id"];
            isOneToOne: false;
            referencedRelation: "comments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_team_chat_message_id_fkey";
            columns: ["team_chat_message_id"];
            isOneToOne: false;
            referencedRelation: "team_chat_messages";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_task_comment_id_fkey";
            columns: ["task_comment_id"];
            isOneToOne: false;
            referencedRelation: "board_task_comments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_collaboration_request_id_fkey";
            columns: ["collaboration_request_id"];
            isOneToOne: false;
            referencedRelation: "collaboration_requests";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_discussion_id_fkey";
            columns: ["discussion_id"];
            isOneToOne: false;
            referencedRelation: "idea_discussions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "notifications_reply_id_fkey";
            columns: ["reply_id"];
            isOneToOne: false;
            referencedRelation: "idea_discussion_replies";
            referencedColumns: ["id"];
          },
        ];
      };
      mcp_oauth_clients: {
        Row: {
          client_id: string;
          client_secret: string;
          redirect_uris: string[];
          client_name: string | null;
          created_at: string;
        };
        Insert: {
          client_id?: string;
          client_secret: string;
          redirect_uris: string[];
          client_name?: string | null;
          created_at?: string;
        };
        Update: {
          client_id?: string;
          client_secret?: string;
          redirect_uris?: string[];
          client_name?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      mcp_oauth_codes: {
        Row: {
          code: string;
          client_id: string;
          user_id: string;
          redirect_uri: string;
          code_challenge: string;
          code_challenge_method: string;
          supabase_access_token: string;
          supabase_refresh_token: string;
          scope: string;
          expires_at: string;
          used: boolean;
          created_at: string;
        };
        Insert: {
          code: string;
          client_id: string;
          user_id: string;
          redirect_uri: string;
          code_challenge: string;
          code_challenge_method?: string;
          supabase_access_token: string;
          supabase_refresh_token: string;
          scope?: string;
          expires_at?: string;
          used?: boolean;
          created_at?: string;
        };
        Update: {
          code?: string;
          client_id?: string;
          user_id?: string;
          redirect_uri?: string;
          code_challenge?: string;
          code_challenge_method?: string;
          supabase_access_token?: string;
          supabase_refresh_token?: string;
          scope?: string;
          expires_at?: string;
          used?: boolean;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mcp_oauth_codes_client_id_fkey";
            columns: ["client_id"];
            isOneToOne: false;
            referencedRelation: "mcp_oauth_clients";
            referencedColumns: ["client_id"];
          },
        ];
      };
      mcp_tool_log: {
        Row: {
          id: string;
          tool_name: string;
          user_id: string;
          owner_user_id: string | null;
          duration_ms: number;
          is_error: boolean;
          mode: string;
          idea_id: string | null;
          bot_id: string | null;
          session_id: string | null;
          task_id: string | null;
          task_number: number | null;
          step_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          tool_name: string;
          user_id: string;
          owner_user_id?: string | null;
          duration_ms?: number;
          is_error?: boolean;
          mode?: string;
          idea_id?: string | null;
          bot_id?: string | null;
          session_id?: string | null;
          task_id?: string | null;
          task_number?: number | null;
          step_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          tool_name?: string;
          user_id?: string;
          owner_user_id?: string | null;
          duration_ms?: number;
          is_error?: boolean;
          mode?: string;
          idea_id?: string | null;
          bot_id?: string | null;
          session_id?: string | null;
          task_id?: string | null;
          task_number?: number | null;
          step_id?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mcp_tool_log_bot_id_fkey";
            columns: ["bot_id"];
            isOneToOne: false;
            referencedRelation: "bot_profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mcp_tool_log_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mcp_tool_log_owner_user_id_fkey";
            columns: ["owner_user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mcp_tool_log_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      mcp_tool_stats: {
        Row: {
          id: string;
          tool_name: string;
          user_id: string;
          date: string;
          call_count: number;
          error_count: number;
          avg_duration_ms: number;
          max_duration_ms: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          tool_name: string;
          user_id: string;
          date: string;
          call_count?: number;
          error_count?: number;
          avg_duration_ms?: number;
          max_duration_ms?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          tool_name?: string;
          user_id?: string;
          date?: string;
          call_count?: number;
          error_count?: number;
          avg_duration_ms?: number;
          max_duration_ms?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mcp_tool_stats_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      bot_profiles: {
        Row: {
          id: string;
          owner_id: string;
          name: string;
          role: string | null;
          system_prompt: string | null;
          avatar_url: string | null;
          is_active: boolean;
          bio: string | null;
          is_published: boolean;
          community_upvotes: number;
          times_cloned: number;
          cloned_from: string | null;
          tool_access: "full" | "read_only";
          helper_agents: "allowed" | "blocked";
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          owner_id: string;
          name: string;
          role?: string | null;
          system_prompt?: string | null;
          avatar_url?: string | null;
          is_active?: boolean;
          bio?: string | null;
          is_published?: boolean;
          community_upvotes?: number;
          times_cloned?: number;
          cloned_from?: string | null;
          tool_access?: "full" | "read_only";
          helper_agents?: "allowed" | "blocked";
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          owner_id?: string;
          name?: string;
          role?: string | null;
          system_prompt?: string | null;
          avatar_url?: string | null;
          is_active?: boolean;
          bio?: string | null;
          is_published?: boolean;
          community_upvotes?: number;
          times_cloned?: number;
          cloned_from?: string | null;
          tool_access?: "full" | "read_only";
          helper_agents?: "allowed" | "blocked";
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "bot_profiles_id_fkey";
            columns: ["id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "bot_profiles_owner_id_fkey";
            columns: ["owner_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "bot_profiles_cloned_from_fkey";
            columns: ["cloned_from"];
            isOneToOne: false;
            referencedRelation: "bot_profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      bot_profile_prompt_backups: {
        Row: {
          id: string;
          bot_id: string;
          name: string | null;
          role: string | null;
          system_prompt: string | null;
          reason: string;
          backed_up_at: string;
        };
        Insert: {
          id?: string;
          bot_id: string;
          name?: string | null;
          role?: string | null;
          system_prompt?: string | null;
          reason: string;
          backed_up_at?: string;
        };
        Update: {
          id?: string;
          bot_id?: string;
          name?: string | null;
          role?: string | null;
          system_prompt?: string | null;
          reason?: string;
          backed_up_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "bot_profile_prompt_backups_bot_id_fkey";
            columns: ["bot_id"];
            isOneToOne: false;
            referencedRelation: "bot_profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      agent_votes: {
        Row: {
          id: string;
          bot_id: string;
          user_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          bot_id: string;
          user_id: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          bot_id?: string;
          user_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "agent_votes_bot_id_fkey";
            columns: ["bot_id"];
            isOneToOne: false;
            referencedRelation: "bot_profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "agent_votes_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      agent_skills: {
        Row: {
          id: string;
          bot_id: string;
          name: string;
          description: string;
          content: string;
          source_url: string | null;
          category: string | null;
          source_type: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          bot_id: string;
          name: string;
          description: string;
          content: string;
          source_url?: string | null;
          category?: string | null;
          source_type?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          bot_id?: string;
          name?: string;
          description?: string;
          content?: string;
          source_url?: string | null;
          category?: string | null;
          source_type?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "agent_skills_bot_id_fkey";
            columns: ["bot_id"];
            isOneToOne: false;
            referencedRelation: "bot_profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      featured_teams: {
        Row: {
          id: string;
          name: string;
          icon: string;
          description: string | null;
          display_order: number;
          is_active: boolean;
          created_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          icon?: string;
          description?: string | null;
          display_order?: number;
          is_active?: boolean;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          icon?: string;
          description?: string | null;
          display_order?: number;
          is_active?: boolean;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "featured_teams_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      featured_team_agents: {
        Row: {
          id: string;
          team_id: string;
          bot_id: string;
          display_description: string | null;
          display_order: number;
          created_at: string;
        };
        Insert: {
          id?: string;
          team_id: string;
          bot_id: string;
          display_description?: string | null;
          display_order?: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          team_id?: string;
          bot_id?: string;
          display_description?: string | null;
          display_order?: number;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "featured_team_agents_team_id_fkey";
            columns: ["team_id"];
            isOneToOne: false;
            referencedRelation: "featured_teams";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "featured_team_agents_bot_id_fkey";
            columns: ["bot_id"];
            isOneToOne: false;
            referencedRelation: "bot_profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      collaboration_requests: {
        Row: {
          id: string;
          idea_id: string;
          requester_id: string;
          status: "pending" | "accepted" | "declined";
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          requester_id: string;
          status?: "pending" | "accepted" | "declined";
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          requester_id?: string;
          status?: "pending" | "accepted" | "declined";
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "collaboration_requests_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "collaboration_requests_requester_id_fkey";
            columns: ["requester_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      ai_usage_log: {
        Row: {
          id: string;
          user_id: string;
          action_type: "enhance_description" | "generate_questions" | "enhance_with_context" | "generate_board_tasks" | "enhance_task_description" | "enhance_discussion_body" | "enhance_create_description" | "role_matching" | "workflow_matching";
          input_tokens: number;
          output_tokens: number;
          model: string;
          key_type: "platform" | "byok";
          idea_id: string | null;
          created_at: string;
          charged: boolean;
        };
        Insert: {
          id?: string;
          user_id: string;
          action_type: "enhance_description" | "generate_questions" | "enhance_with_context" | "generate_board_tasks" | "enhance_task_description" | "enhance_discussion_body" | "enhance_create_description" | "role_matching" | "workflow_matching";
          input_tokens?: number;
          output_tokens?: number;
          model: string;
          key_type: "platform" | "byok";
          idea_id?: string | null;
          created_at?: string;
          charged?: boolean;
        };
        Update: {
          id?: string;
          user_id?: string;
          action_type?: "enhance_description" | "generate_questions" | "enhance_with_context" | "generate_board_tasks" | "enhance_task_description" | "enhance_discussion_body" | "enhance_create_description" | "role_matching" | "workflow_matching";
          input_tokens?: number;
          output_tokens?: number;
          model?: string;
          key_type?: "platform" | "byok";
          idea_id?: string | null;
          created_at?: string;
          charged?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "ai_usage_log_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "ai_usage_log_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      platform_settings: {
        Row: {
          key: string;
          value: Json;
          updated_by: string | null;
          updated_at: string;
        };
        Insert: {
          key: string;
          value: Json;
          updated_by?: string | null;
          updated_at?: string;
        };
        Update: {
          key?: string;
          value?: Json;
          updated_by?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "platform_settings_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      idea_discussions: {
        Row: {
          id: string;
          idea_id: string;
          author_id: string;
          title: string;
          body: string;
          status: "open" | "resolved" | "ready_to_convert" | "converted" | "archived";
          pinned: boolean;
          upvotes: number;
          reply_count: number;
          attachment_count: number;
          last_activity_at: string;
          target_column_id: string | null;
          target_assignee_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          author_id: string;
          title: string;
          body: string;
          status?: "open" | "resolved" | "ready_to_convert" | "converted" | "archived";
          pinned?: boolean;
          upvotes?: number;
          reply_count?: number;
          attachment_count?: number;
          last_activity_at?: string;
          target_column_id?: string | null;
          target_assignee_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          author_id?: string;
          title?: string;
          body?: string;
          status?: "open" | "resolved" | "ready_to_convert" | "converted" | "archived";
          pinned?: boolean;
          upvotes?: number;
          reply_count?: number;
          attachment_count?: number;
          last_activity_at?: string;
          target_column_id?: string | null;
          target_assignee_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "idea_discussions_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "idea_discussions_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "idea_discussions_target_column_id_fkey";
            columns: ["target_column_id"];
            isOneToOne: false;
            referencedRelation: "board_columns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "idea_discussions_target_assignee_id_fkey";
            columns: ["target_assignee_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      idea_discussion_replies: {
        Row: {
          id: string;
          discussion_id: string;
          author_id: string;
          content: string;
          parent_reply_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          discussion_id: string;
          author_id: string;
          content: string;
          parent_reply_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          discussion_id?: string;
          author_id?: string;
          content?: string;
          parent_reply_id?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "idea_discussion_replies_discussion_id_fkey";
            columns: ["discussion_id"];
            isOneToOne: false;
            referencedRelation: "idea_discussions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "idea_discussion_replies_author_id_fkey";
            columns: ["author_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "idea_discussion_replies_parent_reply_id_fkey";
            columns: ["parent_reply_id"];
            isOneToOne: false;
            referencedRelation: "idea_discussion_replies";
            referencedColumns: ["id"];
          },
        ];
      };
      discussion_votes: {
        Row: {
          id: string;
          discussion_id: string;
          user_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          discussion_id: string;
          user_id: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          discussion_id?: string;
          user_id?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "discussion_votes_discussion_id_fkey";
            columns: ["discussion_id"];
            isOneToOne: false;
            referencedRelation: "idea_discussions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "discussion_votes_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      feedback: {
        Row: {
          id: string;
          user_id: string;
          category: "bug" | "suggestion" | "question" | "other";
          content: string;
          page_url: string | null;
          status: "new" | "reviewed" | "archived";
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          category: "bug" | "suggestion" | "question" | "other";
          content: string;
          page_url?: string | null;
          status?: "new" | "reviewed" | "archived";
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          category?: "bug" | "suggestion" | "question" | "other";
          content?: string;
          page_url?: string | null;
          status?: "new" | "reviewed" | "archived";
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "feedback_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      idea_agents: {
        Row: {
          id: string;
          idea_id: string;
          bot_id: string;
          added_by: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          idea_id: string;
          bot_id: string;
          added_by: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          idea_id?: string;
          bot_id?: string;
          added_by?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "idea_agents_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "idea_agents_bot_id_fkey";
            columns: ["bot_id"];
            isOneToOne: false;
            referencedRelation: "bot_profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "idea_agents_added_by_fkey";
            columns: ["added_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      workflow_library_templates: {
        Row: {
          id: string;
          name: string;
          description: string | null;
          steps: WorkflowTemplateStep[];
          is_active: boolean;
          display_order: number;
          created_by: string | null;
          suggested_label_name: string | null;
          suggested_label_color: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          description?: string | null;
          steps?: WorkflowTemplateStep[];
          is_active?: boolean;
          display_order?: number;
          created_by?: string | null;
          suggested_label_name?: string | null;
          suggested_label_color?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          description?: string | null;
          steps?: WorkflowTemplateStep[];
          is_active?: boolean;
          display_order?: number;
          created_by?: string | null;
          suggested_label_name?: string | null;
          suggested_label_color?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "workflow_library_templates_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      user_workflow_templates: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          description: string | null;
          steps: WorkflowTemplateStep[];
          source_idea_id: string | null;
          source_idea_title: string | null;
          suggested_label_name: string | null;
          suggested_label_color: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          description?: string | null;
          steps: WorkflowTemplateStep[];
          source_idea_id?: string | null;
          source_idea_title?: string | null;
          suggested_label_name?: string | null;
          suggested_label_color?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          description?: string | null;
          steps?: WorkflowTemplateStep[];
          source_idea_id?: string | null;
          source_idea_title?: string | null;
          suggested_label_name?: string | null;
          suggested_label_color?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "user_workflow_templates_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "user_workflow_templates_source_idea_id_fkey";
            columns: ["source_idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      user_api_keys: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          key_hash: string;
          created_at: string;
          last_used_at: string | null;
          expires_at: string | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          key_hash: string;
          created_at?: string;
          last_used_at?: string | null;
          expires_at?: string | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          key_hash?: string;
          created_at?: string;
          last_used_at?: string | null;
          expires_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "user_api_keys_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      user_github_connections: {
        Row: {
          user_id: string;
          github_user_id: number;
          github_login: string;
          github_avatar_url: string | null;
          encrypted_access_token: string;
          scopes: string[];
          connected_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          github_user_id: number;
          github_login: string;
          github_avatar_url?: string | null;
          encrypted_access_token: string;
          scopes?: string[];
          connected_at?: string;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          github_user_id?: number;
          github_login?: string;
          github_avatar_url?: string | null;
          encrypted_access_token?: string;
          scopes?: string[];
          connected_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "user_github_connections_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      github_oauth_states: {
        Row: {
          state: string;
          user_id: string;
          return_to: string;
          created_at: string;
        };
        Insert: {
          state: string;
          user_id: string;
          return_to: string;
          created_at?: string;
        };
        Update: {
          state?: string;
          user_id?: string;
          return_to?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "github_oauth_states_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      pending_uploads: {
        Row: {
          id: string;
          token: string;
          storage_path: string;
          file_name: string;
          content_type: string;
          file_size: number;
          user_id: string;
          idea_id: string;
          task_id: string;
          expires_at: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          token?: string;
          storage_path: string;
          file_name: string;
          content_type: string;
          file_size: number;
          user_id: string;
          idea_id: string;
          task_id: string;
          expires_at: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          token?: string;
          storage_path?: string;
          file_name?: string;
          content_type?: string;
          file_size?: number;
          user_id?: string;
          idea_id?: string;
          task_id?: string;
          expires_at?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "pending_uploads_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "pending_uploads_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
    project_kits: {
      Row: {
        id: string;
        name: string;
        icon: string;
        description: string | null;
        category: string | null;
        agent_roles: unknown[];
        label_presets: unknown[];
        board_column_presets: unknown[] | null;
        auto_rule_label: string | null;
        workflow_library_template_id: string | null;
        is_active: boolean;
        display_order: number;
        created_at: string;
        updated_at: string;
      };
      Insert: {
        id?: string;
        name: string;
        icon?: string;
        description?: string | null;
        category?: string | null;
        agent_roles?: unknown[];
        label_presets?: unknown[];
        board_column_presets?: unknown[] | null;
        auto_rule_label?: string | null;
        workflow_library_template_id?: string | null;
        is_active?: boolean;
        display_order?: number;
        created_at?: string;
        updated_at?: string;
      };
      Update: {
        id?: string;
        name?: string;
        icon?: string;
        description?: string | null;
        category?: string | null;
        agent_roles?: unknown[];
        label_presets?: unknown[];
        board_column_presets?: unknown[] | null;
        auto_rule_label?: string | null;
        workflow_library_template_id?: string | null;
        is_active?: boolean;
        display_order?: number;
        created_at?: string;
        updated_at?: string;
      };
      Relationships: [
        {
          foreignKeyName: "project_kits_workflow_library_template_id_fkey";
          columns: ["workflow_library_template_id"];
          isOneToOne: false;
          referencedRelation: "workflow_library_templates";
          referencedColumns: ["id"];
        },
      ];
    };
    kit_workflow_mappings: {
      Row: {
        id: string;
        kit_id: string;
        workflow_library_template_id: string;
        label_name: string;
        is_primary: boolean;
        created_at: string;
      };
      Insert: {
        id?: string;
        kit_id: string;
        workflow_library_template_id: string;
        label_name: string;
        is_primary?: boolean;
        created_at?: string;
      };
      Update: {
        id?: string;
        kit_id?: string;
        workflow_library_template_id?: string;
        label_name?: string;
        is_primary?: boolean;
        created_at?: string;
      };
      Relationships: [
        {
          foreignKeyName: "kit_workflow_mappings_kit_id_fkey";
          columns: ["kit_id"];
          isOneToOne: false;
          referencedRelation: "project_kits";
          referencedColumns: ["id"];
        },
        {
          foreignKeyName: "kit_workflow_mappings_workflow_library_template_id_fkey";
          columns: ["workflow_library_template_id"];
          isOneToOne: false;
          referencedRelation: "workflow_library_templates";
          referencedColumns: ["id"];
        },
      ];
    };
    // In-app terminal — multi-session registry (stage 3, migration 00141).
    // Best-effort: the relay (one Durable Object per sid) is the source of
    // truth for whether a session is actually alive; this table is what the
    // mint route, cap/rate-limit checks, and "My sessions" read/write.
    terminal_sessions: {
      Row: {
        id: string;
        sid: string;
        user_id: string;
        idea_id: string;
        task_id: string | null;
        task_title: string | null;
        machine_label: string | null;
        cwd: string | null;
        claude_session_id: string | null;
        // User-set name that sticks (migration 00159, card 3bf262ac) —
        // settable/clearable on active AND ended rows, unlike the
        // bridge-fed fields above. See resolveSessionName's precedence.
        display_name: string | null;
        // The name the session gave itself (migration 00237). Shown only when
        // display_name is empty.
        auto_name: string | null;
        status: "active" | "ended";
        created_at: string;
        ended_at: string | null;
        expires_at: string;
        // Terminal P2 (E2EE) — see migration 00164. Persists on the row for
        // the session's registered lifetime (any authenticated owner's tab
        // can reattach and decrypt) — cleared to null only when the session
        // itself ends (session/end, session/closed, session-reap.ts).
        e2ee_session_key: string | null;
        // Codex support (docs/codex-terminal-requirements.md FR-5,
        // implementation slice 1) — which agent this session is running.
        // NOT NULL, default 'claude' (migration 00170) so every pre-existing
        // row reads as Claude. Stamped by the mint route from the launch
        // request; never changes after the row is created.
        agent: "claude" | "codex" | "antigravity";
        // How the agent ended (migration 00209, card 4cd8270f): "signal 9" /
        // "code 1" from the relay's bridge_ended callback; null otherwise.
        end_detail: string | null;
        chat_ready_at: string | null;
        chat_app_version: string | null;
        chat_machine: string | null;
        chat_conversation_id: string | null;
        chat_state: "ready" | "busy" | "not_ready" | null;
      };
      Insert: {
        id?: string;
        sid: string;
        user_id: string;
        idea_id: string;
        task_id?: string | null;
        task_title?: string | null;
        machine_label?: string | null;
        cwd?: string | null;
        claude_session_id?: string | null;
        display_name?: string | null;
        auto_name?: string | null;
        status?: "active" | "ended";
        created_at?: string;
        ended_at?: string | null;
        expires_at: string;
        e2ee_session_key?: string | null;
        agent?: "claude" | "codex" | "antigravity";
        end_detail?: string | null;
        chat_ready_at?: string | null;
        chat_app_version?: string | null;
        chat_machine?: string | null;
        chat_conversation_id?: string | null;
        chat_state?: "ready" | "busy" | "not_ready" | null;
      };
      Update: {
        id?: string;
        sid?: string;
        user_id?: string;
        idea_id?: string;
        task_id?: string | null;
        task_title?: string | null;
        machine_label?: string | null;
        cwd?: string | null;
        claude_session_id?: string | null;
        display_name?: string | null;
        auto_name?: string | null;
        status?: "active" | "ended";
        created_at?: string;
        ended_at?: string | null;
        expires_at?: string;
        e2ee_session_key?: string | null;
        agent?: "claude" | "codex" | "antigravity";
        end_detail?: string | null;
        chat_ready_at?: string | null;
        chat_app_version?: string | null;
        chat_machine?: string | null;
        chat_conversation_id?: string | null;
        chat_state?: "ready" | "busy" | "not_ready" | null;
      };
      Relationships: [
        {
          foreignKeyName: "terminal_sessions_user_id_fkey";
          columns: ["user_id"];
          isOneToOne: false;
          referencedRelation: "users";
          referencedColumns: ["id"];
        },
        {
          foreignKeyName: "terminal_sessions_idea_id_fkey";
          columns: ["idea_id"];
          isOneToOne: false;
          referencedRelation: "ideas";
          referencedColumns: ["id"];
        },
      ];
    };
    // What each in-app terminal session went through (card f4be2981 stage 2,
    // migration 00210). Written only by /api/terminal/session/events.
    terminal_session_events: {
      Row: {
        id: number;
        user_id: string;
        sid: string;
        source: "browser" | "relay" | "bridge" | "server";
        event: string;
        detail: Json;
        at: string;
        created_at: string;
      };
      Insert: {
        id?: never;
        user_id: string;
        sid: string;
        source: "browser" | "relay" | "bridge" | "server";
        event: string;
        detail?: Json;
        at: string;
        created_at?: string;
      };
      Update: {
        id?: never;
        user_id?: string;
        sid?: string;
        source?: "browser" | "relay" | "bridge" | "server";
        event?: string;
        detail?: Json;
        at?: string;
        created_at?: string;
      };
      Relationships: [
        {
          foreignKeyName: "terminal_session_events_user_id_fkey";
          columns: ["user_id"];
          isOneToOne: false;
          referencedRelation: "users";
          referencedColumns: ["id"];
        },
      ];
    };
      terminal_session_offers: {
        Row: {
          sid: string;
          user_id: string;
          idea_id: string;
          finished_task_id: string;
          finished_task_title: string;
          next_task_id: string | null;
          next_task_title: string | null;
          agent: string;
          still_working_on: number;
          status: "offered" | "dismissed" | "started";
          created_at: string;
          updated_at: string;
        };
        Insert: {
          sid: string;
          user_id: string;
          idea_id: string;
          finished_task_id: string;
          finished_task_title: string;
          next_task_id?: string | null;
          next_task_title?: string | null;
          agent?: string;
          still_working_on?: number;
          status?: "offered" | "dismissed" | "started";
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          sid?: string;
          user_id?: string;
          idea_id?: string;
          finished_task_id?: string;
          finished_task_title?: string;
          next_task_id?: string | null;
          next_task_title?: string | null;
          agent?: string;
          still_working_on?: number;
          status?: "offered" | "dismissed" | "started";
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "terminal_session_offers_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "terminal_session_offers_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      terminal_session_approvals: {
        Row: {
          step_id: string;
          sid: string;
          user_id: string;
          idea_id: string;
          task_id: string;
          task_number: number | null;
          card_title: string;
          step_title: string;
          status: "waiting" | "approved" | "sent_back" | "done" | "dismissed" | "gone";
          created_at: string;
          updated_at: string;
          auto_continue: boolean;
        };
        Insert: {
          step_id: string;
          sid: string;
          user_id: string;
          idea_id: string;
          task_id: string;
          task_number?: number | null;
          card_title: string;
          step_title: string;
          status?: "waiting" | "approved" | "sent_back" | "done" | "dismissed" | "gone";
          created_at?: string;
          updated_at?: string;
          auto_continue?: boolean;
        };
        Update: {
          step_id?: string;
          sid?: string;
          user_id?: string;
          idea_id?: string;
          task_id?: string;
          task_number?: number | null;
          card_title?: string;
          step_title?: string;
          status?: "waiting" | "approved" | "sent_back" | "done" | "dismissed" | "gone";
          created_at?: string;
          updated_at?: string;
          auto_continue?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "terminal_session_approvals_step_id_fkey";
            columns: ["step_id"];
            isOneToOne: false;
            referencedRelation: "task_workflow_steps";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "terminal_session_approvals_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "terminal_session_approvals_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "terminal_session_approvals_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
        ];
      };
      terminal_session_cards: {
        Row: {
          task_id: string;
          user_id: string;
          sid: string;
          idea_id: string;
          updated_at: string;
        };
        Insert: {
          task_id: string;
          user_id: string;
          sid: string;
          idea_id: string;
          updated_at?: string;
        };
        Update: {
          task_id?: string;
          user_id?: string;
          sid?: string;
          idea_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "terminal_session_cards_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "board_tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "terminal_session_cards_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "terminal_session_cards_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: false;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
        ];
      };
      starter_task_runs: {
        Row: {
          idea_id: string;
          user_id: string;
          status: "generating" | "done" | "failed";
          attempts: number;
          task_count: number | null;
          error: string | null;
          started_at: string;
          finished_at: string | null;
          updated_at: string;
        };
        Insert: {
          idea_id: string;
          user_id: string;
          status: "generating" | "done" | "failed";
          attempts?: number;
          task_count?: number | null;
          error?: string | null;
          started_at?: string;
          finished_at?: string | null;
          updated_at?: string;
        };
        Update: {
          idea_id?: string;
          user_id?: string;
          status?: "generating" | "done" | "failed";
          attempts?: number;
          task_count?: number | null;
          error?: string | null;
          started_at?: string;
          finished_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "starter_task_runs_idea_id_fkey";
            columns: ["idea_id"];
            isOneToOne: true;
            referencedRelation: "ideas";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "starter_task_runs_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      // P2c — self-reported tier-adherence reporting views (migration 00135).
      // Read-only aggregates/drill-down over task_workflow_steps; not
      // updatable, so no Insert/Update (Relationships required as `[]` —
      // GenericNonUpdatableView needs it even for plain views).
      workflow_tier_adherence: {
        Row: {
          week: string | null;
          user_id: string | null;
          user_email: string | null;
          run_id: string | null;
          tier: string | null;
          honored: number;
          dishonored: number;
          unknown: number;
          total: number;
        };
        Relationships: [];
      };
      workflow_tier_adherence_steps: {
        Row: {
          step_id: string;
          task_id: string;
          task_title: string | null;
          step_title: string;
          run_id: string | null;
          idea_id: string;
          tier: string | null;
          executed_model: string | null;
          tier_honored: boolean | null;
          status: "pending" | "in_progress" | "completed" | "failed" | "awaiting_approval" | "skipped";
          claimed_by: string | null;
          bot_name: string | null;
          completed_at: string | null;
        };
        Relationships: [];
      };
    };
    Functions: {
      append_inbound_album_picture: {
        Args: { p_leader: string; p_ref: Json; p_max: number };
        Returns: string;
      };
      edit_team_chat_message: {
        Args: { p_id: string; p_body: string };
        Returns: undefined;
      };
      delete_team_chat_message: {
        Args: { p_id: string };
        Returns: undefined;
      };
      search_team_chat: {
        Args: { p_idea_id: string; p_query: string; p_before?: string | null; p_limit?: number };
        Returns: {
          id: string;
          idea_id: string;
          author_id: string;
          body: string;
          snippet: string;
          posted_via: string;
          created_at: string;
          edited_at: string | null;
        }[];
      };
      claim_chat_app_deliveries: {
        Args: { p_limit: number; p_app?: string };
        Returns: Database["public"]["Tables"]["chat_app_deliveries"]["Row"][];
      };
      ping_chat_app_delivery: {
        Args: Record<string, never>;
        Returns: undefined;
      };
      consume_chat_app_code: {
        Args: { p_app: string; p_code_hash: string; p_external_id: string; p_username: string | null; p_display_name: string | null };
        Returns: { outcome: string; owner_id: string | null }[];
      };
      claim_team_chat_handover: {
        Args: { p_sid: string };
        Returns: {
          handover_id: string;
          claim_id: string;
          tool: string;
          body: string;
          author_name: string | null;
          posted_via: string;
          sent_at: string;
          project_title: string | null;
          reply_body: string | null;
          reply_was_mine: boolean | null;
        }[];
      };
      touch_cards_for_busy_session: {
        Args: { p_sid: string };
        Returns: number;
      };
      finish_team_chat_handover: {
        Args: { p_id: string; p_claim_id: string; p_result: string; p_reason?: string };
        Returns: string | null;
      };
      choose_team_chat_handover: {
        Args: { p_id: string; p_owner: string; p_sid: string; p_label?: string };
        Returns: boolean;
      };
      team_chat_context: {
        Args: { p_idea_id: string; p_message_id: string };
        Returns: Database["public"]["Tables"]["team_chat_messages"]["Row"][];
      };
      admin_delete_user: {
        Args: { target_user_id: string };
        Returns: undefined;
      };
      replace_unstarted_workflow_run: {
        Args: { p_run_id: string; p_steps: Json };
        Returns: boolean;
      };
      reshape_workflow_run: {
        Args: { p_run_id: string; p_expected: Json; p_deletes: string[]; p_updates: Json; p_inserts: Json };
        Returns: string;
      };
      initialize_board_columns: {
        Args: { p_idea_id: string; p_columns: Json };
        Returns: undefined;
      };
      get_public_stats: {
        Args: Record<string, never>;
        Returns: Json;
      };
      create_bot_user: {
        Args: {
          p_name: string;
          p_owner_id: string;
          p_role?: string | null;
          p_system_prompt?: string | null;
          p_avatar_url?: string | null;
        };
        Returns: string;
      };
      delete_bot_user: {
        Args: {
          p_bot_id: string;
          p_owner_id: string;
        };
        Returns: undefined;
      };
      update_bot_user: {
        Args: {
          p_bot_id: string;
          p_owner_id: string;
          p_name?: string | null;
          p_avatar_url?: string | null;
        };
        Returns: undefined;
      };
      admin_delete_bot_user: {
        Args: {
          p_bot_id: string;
        };
        Returns: undefined;
      };
      admin_update_bot_user: {
        Args: {
          p_bot_id: string;
          p_name?: string | null;
          p_avatar_url?: string | null;
        };
        Returns: undefined;
      };
      increment_times_cloned: {
        Args: {
          p_bot_id: string;
        };
        Returns: undefined;
      };
      claim_starter_task_run: {
        Args: {
          p_idea_id: string;
          p_user_id: string;
          p_max_attempts?: number;
        };
        Returns: {
          claimed: boolean;
          status: string;
          attempts: number;
          reason: string;
        }[];
      };
      finish_starter_task_run: {
        Args: {
          p_idea_id: string;
          p_attempt: number;
          p_status: string;
          p_task_count: number | null;
          p_error: string | null;
        };
        Returns: undefined;
      };
      decrement_starter_credit: {
        Args: {
          p_user_id: string;
        };
        Returns: number;
      };
      grant_starter_credits: {
        Args: {
          p_user_id: string;
          p_credits: number;
        };
        Returns: undefined;
      };
      get_admin_platform_credit_stats: {
        Args: Record<string, never>;
        Returns: {
          user_id: string;
          platform_calls: number;
          platform_input_tokens: number;
          platform_output_tokens: number;
          credits_used: number;
        }[];
      };
    };
    Enums: {
      idea_status: "open" | "in_progress" | "completed" | "archived";
      idea_visibility: "public" | "private";
      comment_type: "comment" | "suggestion" | "question";
      vote_type: "upvote" | "downvote";
      notification_type:
        | "comment"
        | "vote"
        | "collaborator"
        | "user_deleted"
        | "status_change"
        | "task_mention"
        | "comment_mention"
        | "collaboration_request"
        | "collaboration_response"
        | "discussion"
        | "discussion_reply"
        | "discussion_mention"
        | "step_compliance"
            | "team_chat_mention";
      collaboration_request_status: "pending" | "accepted" | "declined";
      discussion_status: "open" | "resolved" | "ready_to_convert" | "converted" | "archived";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
