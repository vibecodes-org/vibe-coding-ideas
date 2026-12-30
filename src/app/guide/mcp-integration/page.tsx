import Link from "next/link";
import type { Metadata } from "next";
import { Terminal, ArrowLeft } from "lucide-react";
import { CodeBlock } from "@/components/guide/code-block";
import { CollapsibleTools } from "@/components/guide/collapsible-tools";
import { MCP_TOOL_COUNT, INSTALL_COMMAND } from "@/lib/site-facts";

export const metadata: Metadata = {
  title: "MCP Integration Guide — Connect Claude Code, Codex or Antigravity to VibeCodes",
  description: `Step-by-step guide to connecting Claude Code, Codex or Antigravity to VibeCodes via MCP. Manage ideas, boards, tasks, workflows, and agents from your terminal with ${MCP_TOOL_COUNT} tools.`,
};

function ToolTable({
  tools,
}: {
  tools: { name: string; description: string }[];
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left">
            <th className="pb-2 pr-4 font-medium">Tool</th>
            <th className="pb-2 font-medium">Description</th>
          </tr>
        </thead>
        <tbody className="text-muted-foreground">
          {tools.map((tool, i) => (
            <tr
              key={tool.name}
              className={
                i < tools.length - 1 ? "border-b border-border/50" : ""
              }
            >
              <td className="py-2 pr-4 font-mono text-xs text-foreground">
                {tool.name}
              </td>
              <td className="py-2">{tool.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function McpIntegrationPage() {
  return (
    <div>
      <Link
        href="/guide"
        className="mb-6 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Guide
      </Link>

      <div className="mb-10 flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
          <Terminal className="h-6 w-6 text-cyan-400" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight">MCP Integration</h1>
      </div>

      <div className="space-y-10">
        {/* ── What is MCP? ────────────────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">What is MCP?</h2>
          <p className="text-muted-foreground">
            The{" "}
            <strong className="text-foreground">
              Model Context Protocol (MCP)
            </strong>{" "}
            is an open standard that lets AI assistants like Claude Code, Codex and Antigravity
            interact with external tools and services. VibeCodes includes a
            remote MCP server that gives them direct access to your ideas,
            boards, and tasks — so you can manage your projects without leaving
            the terminal.
          </p>
        </section>

        {/* ── Prerequisites ───────────────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Prerequisites</h2>
          <p className="mb-4 text-muted-foreground">
            You&apos;ll need{" "}
            <a
              href="https://code.claude.com/docs/en/setup"
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary hover:underline"
            >
              Claude Code
            </a>
            , Anthropic&apos;s command-line tool for Claude. Install it first
            (the{" "}
            <a
              href="https://code.claude.com/docs/en/setup"
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary hover:underline"
            >
              setup page
            </a>{" "}
            has every option; on Mac and Linux this is the quickest), then come
            back here to connect it to VibeCodes. Using Codex instead? Its
            commands are in the Codex section below.
          </p>
          <CodeBlock code="curl -fsSL https://claude.ai/install.sh | bash" />
        </section>

        {/* ── Quick Start ─────────────────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Quick Start (Connect in 60 Seconds)
          </h2>
          <p className="mb-4 text-muted-foreground">
            Add the VibeCodes remote MCP server to Claude Code with this
            command:
          </p>
          <CodeBlock code={INSTALL_COMMAND} />
          <div className="mt-4 space-y-3">
            <p className="text-muted-foreground">
              This connects to the{" "}
              <strong className="text-foreground">hosted VibeCodes server</strong>{" "}
              over HTTP. You don&apos;t need to clone the repo or run anything
              locally — it works from any project directory.
            </p>
            <div className="rounded-xl border border-border bg-muted/30 p-6">
              <p className="text-sm text-muted-foreground">
                <strong className="text-foreground">
                  What does <code className="rounded bg-muted px-1.5 py-0.5 text-xs">-s user</code> do?
                </strong>{" "}
                It saves the server to your user-level config so it&apos;s
                available across all your projects. Without it, the server is
                only registered for the current project directory.
              </p>
            </div>
            <p className="text-muted-foreground">
              Then start Claude Code (<code className="rounded bg-muted px-1.5 py-0.5 text-xs">claude</code>),
              type{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">/mcp</code>{" "}
              and choose <strong className="text-foreground">Authenticate</strong>.
              Your browser opens for sign-in: log in with your VibeCodes
              account and authorize the connection. After that, Claude Code can use all {MCP_TOOL_COUNT}
              VibeCodes tools on your behalf.
            </p>
            <div className="rounded-xl border border-border bg-muted/30 p-6">
              <p className="text-sm text-muted-foreground">
                <strong className="text-foreground">How auth works:</strong>{" "}
                VibeCodes uses OAuth 2.1 with PKCE. Your Supabase session token
                is used as the OAuth access token, so all actions respect the
                same permissions (RLS) as the web app. For tools that can&apos;t open
                the sign-in pop-up (headless or automated setups), create an{" "}
                <strong className="text-foreground">MCP API key</strong> in{" "}
                <Link href="/settings" className="text-primary hover:underline">
                  Settings
                </Link>
                . The server accepts a{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                  vbc_
                </code>{" "}
                key in place of the sign-in flow.
              </p>
            </div>
            <div className="rounded-xl border border-border bg-muted/30 p-6">
              <p className="text-sm text-muted-foreground">
                <strong className="text-foreground">Prefer one click?</strong>{" "}
                You can launch Claude Code, Codex or Antigravity straight from a board or
                task — it connects this MCP server for you and starts working.
                See the{" "}
                <Link
                  href="/guide/launching-claude-code"
                  className="text-primary hover:underline"
                >
                  Launching Claude Code, Codex or Antigravity
                </Link>{" "}
                guide.
              </p>
            </div>
          </div>
        </section>

        {/* ── Codex ───────────────────────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Connecting Codex</h2>
          <p className="mb-4 text-muted-foreground">
            Codex connects to the same server. Add it, then sign in:
          </p>
          <CodeBlock code="codex mcp add vibecodes --url https://vibecodes.co.uk/api/mcp" />
          <div className="mt-3">
            <CodeBlock code="codex mcp login vibecodes" />
          </div>
          <p className="mt-4 text-sm text-muted-foreground">
            If your Codex setup can&apos;t open the sign-in pop-up, use an MCP
            API key from{" "}
            <Link href="/settings" className="text-primary hover:underline">
              Settings
            </Link>{" "}
            instead.
          </p>
        </section>

        {/* ── Verify Your Connection ──────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Verify Your Connection
          </h2>
          <p className="mb-4 text-muted-foreground">
            After adding the server, open Claude Code and test the connection:
          </p>
          <ol className="mb-4 list-inside list-decimal space-y-2 text-muted-foreground">
            <li>
              Run{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                claude
              </code>{" "}
              in your terminal to start Claude Code
            </li>
            <li>
              Ask:{" "}
              <strong className="text-foreground">
                &quot;List my ideas on VibeCodes&quot;
              </strong>
            </li>
            <li>
              Claude Code should call the{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                list_ideas
              </code>{" "}
              tool and show your ideas
            </li>
          </ol>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Success:</strong> If you see
              your ideas listed, you&apos;re connected! If prompted to
              authorize, complete the OAuth flow in your browser and try again.
            </p>
          </div>
        </section>

        {/* ── Project-Scoped Configuration ────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Project-Scoped Configuration
          </h2>
          <p className="mb-4 text-muted-foreground">
            When working on a specific project, you can create a{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              .vibecodes/config.json
            </code>{" "}
            file in your project root. It tells the agent which VibeCodes board
            this folder belongs to, using the{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              ideaId
            </code>{" "}
            below, so you don&apos;t have to say which board you mean every
            time.
          </p>
          <CodeBlock
            code={`{
  "ideaId": "your-idea-uuid-here",
  "ideaTitle": "My Project Name"
}`}
          />
          <p className="mt-4 text-sm text-muted-foreground">
            With this in place, the agent knows which board to use when you
            say &quot;show me the board&quot; or &quot;create a task&quot;. The
            file can also hold{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              taskId
            </code>
            ,{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              botId
            </code>
            , and{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              defaultColumn
            </code>{" "}
            for more context.
          </p>
          <p className="mt-4 text-sm text-muted-foreground">
            You can also point the agent at a card by its{" "}
            <strong className="text-foreground">card number</strong>: say
            &quot;start on #42&quot; and it finds card #42 on that board and
            names it back to you. Every card has a short, permanent number on
            its board, shown on the card and at the top of the card dialog
            (click it to copy). The agent needs to know the board, so this
            works best in a project folder with the config above.
          </p>
        </section>

        {/* ── Agent Voice ─────────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Agents Speak For Themselves</h2>
          <p className="mb-4 text-muted-foreground">
            If you&apos;ve{" "}
            <Link href="/agents" className="text-primary hover:underline">
              created an agent
            </Link>{" "}
            and attached it to a workflow step, Claude Code adopts its persona
            automatically when the step is claimed — there&apos;s no separate
            switch to flip:
          </p>
          <div className="rounded-lg bg-muted p-4">
            <code className="text-sm">
              &quot;Run the workflow on this task&quot;
            </code>
          </div>
          <p className="mt-4 text-sm text-muted-foreground">
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              claim_next_step
            </code>{" "}
            returns the assigned agent&apos;s persona prompt together with a{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              work_token
            </code>
            . Claude Code spawns a subagent on that persona and hands it the
            token, so its comments post under the agent&apos;s name and avatar
            for as long as the step is in progress.
          </p>
          <div className="mt-4 rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">How attribution works:</strong>{" "}
              Comments and completion are attributed to the agent based on the
              claim itself — which step it is, and which token it holds — not
              on any session-wide &quot;current identity&quot;. Your real user
              account remains the owner throughout — things like votes,
              notifications, and idea authorship still belong to you. Learn
              more in the{" "}
              <Link
                href="/guide/ai-agent-teams"
                className="text-primary hover:underline"
              >
                AI Agent Teams
              </Link>{" "}
              guide.
            </p>
          </div>
        </section>

        {/* ── Available Tools ─────────────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Available Tools</h2>
          <p className="mb-4 text-muted-foreground">
            Once connected, Claude Code has access to{" "}
            <strong className="text-foreground">{MCP_TOOL_COUNT} tools</strong> across 10
            categories:
          </p>
          <p className="mb-4 text-muted-foreground">
            In the Claude app (web, desktop or phone) with VibeCodes connected, ask{" "}
            <em>&ldquo;show me my board&rdquo;</em> to see it laid out inside the chat. The view is
            read-only and shows only boards you own or were added to; Claude Code gets a short text
            summary instead.
          </p>

          <div className="space-y-2">
            <CollapsibleTools title="Ideas & Voting" toolCount={10}>
              <ToolTable
                tools={[
                  { name: "list_ideas", description: "List ideas with optional status filter and search" },
                  { name: "get_idea", description: "Full idea detail with comments, collaborators, and board summary" },
                  { name: "create_idea", description: "Create a new idea with title, description, tags, and visibility" },
                  { name: "delete_idea", description: "Delete an idea (author or admin only)" },
                  { name: "update_idea_description", description: "Rewrite an idea's description (markdown)" },
                  { name: "get_idea_enhancement_prompt", description: "Get the prompts and context to enhance an idea's description yourself (no AI credits used)" },
                  { name: "get_new_idea_enhancement_prompt", description: "Get the prompts to enhance a new idea's description before it is created (no AI credits used)" },
                  { name: "update_idea_status", description: "Update idea status: open, in_progress, completed, or archived" },
                  { name: "update_idea_tags", description: "Set or replace tags on an idea" },
                  { name: "toggle_vote", description: "Toggle your upvote on an idea" },
                ]}
              />
            </CollapsibleTools>

            <CollapsibleTools title="Board & Tasks" toolCount={15}>
              <ToolTable
                tools={[
                  { name: "get_board", description: "Kanban board overview with columns and task summaries" },
                  { name: "show_board", description: "Show a board as a visual, read-only view inside a Claude chat (Claude on the web, desktop or phone). Your own boards only. In Claude Code you get a short text summary instead" },
                  { name: "get_task", description: "A card in short form: current workflow steps (one line each), latest comments and attachments. Pass step_ids to read earlier steps in full, full: true for everything, or brief: true for a short re-check of a card you already read" },
                  { name: "get_my_tasks", description: "Tasks assigned to you, grouped by idea" },
                  { name: "create_task", description: "Create a task on a board column" },
                  { name: "update_task", description: "Update task title, description, assignee, due date, or archive status" },
                  { name: "move_task", description: "Move a task to a different column, by column id or by column name (for example \"Verify\")" },
                  { name: "delete_task", description: "Delete a task permanently" },
                  { name: "create_column", description: "Create a new board column" },
                  { name: "update_column", description: "Update a column's title or done status" },
                  { name: "delete_column", description: "Delete an empty board column" },
                  { name: "reorder_columns", description: "Reorder columns by providing IDs in desired order" },
                  { name: "manage_labels", description: "Create labels, add or remove them from tasks" },
                  { name: "record_project_path", description: "Save this idea's local project folder so future Claude Code launches reopen it" },
                  { name: "offer_next_card", description: "Remove the \"Start in a new tab\" bar from your own in-browser terminal tab when you say \"keep going here\". The board shows the bar itself when a card's whole workflow finishes (by the session in that tab, or when you approve the last step on the website); the server chooses the next card and nothing starts until you click" },
                ]}
              />
            </CollapsibleTools>

            <CollapsibleTools title="Workflows" toolCount={26}>
              <ToolTable
                tools={[
                  { name: "get_cost_report", description: "Weekly cost figures for your boards (per board, workflow and step, with runs and send-backs), the step figures are the same as the Admin Token usage page. Also the main window's own usage (in-app Claude sessions only, sent as totals by the Mac app, never overlapping the step figures; 0 can mean the Mac app is too old) per board and week, and this week's busiest sessions. Read-only, names and numbers only" },
                  { name: "list_workflow_templates", description: "List workflow templates for an idea (short summary each; pass template_id or include_steps for full steps)" },
                  { name: "create_workflow_template", description: "Create a new workflow template with steps" },
                  { name: "update_workflow_template", description: "Update a template's name, description, or steps" },
                  { name: "delete_workflow_template", description: "Delete a workflow template" },
                  { name: "suggest_workflow", description: "For a task with no workflow: record one of the board's existing templates as a suggestion for a human to Keep, Replace or Remove (attaches nothing)" },
                  { name: "resolve_workflow_suggestion", description: "Record your Keep / Replace / Remove decision on a suggested workflow (humans only, on your explicit instruction)" },
                  { name: "apply_workflow_template", description: "Apply a template to a task, creating a workflow run" },
                  { name: "sync_board_agents", description: "Save a claimed step's agent, and the rest of its run's agents, as Claude Code subagents in your project folder and wait until they are loaded (for sessions VibeCodes didn't launch)" },
                  { name: "claim_next_step", description: "Claim the next pending step for execution (orchestration entry point)" },
                  { name: "complete_step", description: "Mark a step as complete; the step's saved write-up is stored (pass output only if the helper saved none)" },
                  { name: "save_step_output", description: "A step's helper saves its own full write-up on the step (helper-only, needs the step's work token)" },
                  { name: "fail_step", description: "Fail a step with optional cascade rejection to an earlier step" },
                  { name: "skip_step", description: "Skip a pending step that isn't applicable (if the step needs your approval, only when you clearly ask)" },
                  { name: "approve_step", description: "Approve a step awaiting human review (humans only)" },
                  { name: "retry_step", description: "Restart a failed or stopped step for another round of tries (humans only, on your say-so)" },
                  { name: "add_step_comment", description: "Add a comment to a workflow step" },
                  { name: "rematch_workflow_agents", description: "Re-match unmatched pending steps against the agent team" },
                  { name: "reset_workflow", description: "Reset all steps to pending and restart the workflow" },
                  { name: "remove_workflow", description: "Delete a task's workflow, including any earlier runs, and all their steps" },
                  { name: "list_workflow_auto_rules", description: "List workflow triggers that map labels to templates" },
                  { name: "create_workflow_auto_rule", description: "Create a workflow trigger (label → template)" },
                  { name: "update_workflow_auto_rule", description: "Update a workflow trigger's template mapping" },
                  { name: "delete_workflow_auto_rule", description: "Delete a workflow trigger" },
                  { name: "apply_auto_rule_retroactively", description: "Apply a workflow trigger to existing tasks with matching label" },
                  { name: "update_step", description: "Update a workflow step's properties (your approval is switched off only when you clearly ask)" },
                  { name: "resync_workflow_template", description: "Re-sync a template's steps to a task's active workflow" },
                ]}
              />
            </CollapsibleTools>

            <CollapsibleTools title="Comments" toolCount={2}>
              <ToolTable
                tools={[
                  { name: "add_idea_comment", description: "Comment on an idea (comment, suggestion, or question)" },
                  { name: "add_task_comment", description: "Comment on a board task" },
                ]}
              />
            </CollapsibleTools>

            <CollapsibleTools title="Collaboration" toolCount={3}>
              <ToolTable
                tools={[
                  { name: "add_collaborator", description: "Add a user as collaborator on an idea" },
                  { name: "remove_collaborator", description: "Remove a collaborator from an idea" },
                  { name: "list_collaborators", description: "List all collaborators on an idea" },
                ]}
              />
            </CollapsibleTools>

            <CollapsibleTools title="Discussions" toolCount={8}>
              <ToolTable
                tools={[
                  { name: "list_discussions", description: "List discussions for an idea with optional status filter" },
                  { name: "get_discussion", description: "Get a discussion thread with all replies" },
                  { name: "create_discussion", description: "Create a new discussion thread on an idea" },
                  { name: "update_discussion", description: "Update a discussion's title, body, status, or pinned state" },
                  { name: "delete_discussion", description: "Delete a discussion thread and all its replies" },
                  { name: "add_discussion_reply", description: "Reply to a discussion thread (supports nested replies)" },
                  { name: "get_discussions_ready_to_convert", description: "Find discussions queued for conversion to board tasks" },
                  { name: "update_discussion_reply", description: "Edit an existing discussion reply" },
                ]}
              />
            </CollapsibleTools>

            <CollapsibleTools title="Agents & Identity" toolCount={14}>
              <ToolTable
                tools={[
                  { name: "list_agents", description: "List your agent personas with name, role, and active status" },
                  { name: "get_agent_prompt", description: "Get the system prompt for a specific agent (pass agent_id)" },
                  { name: "create_agent", description: "Create a new agent with name, role, and system prompt" },
                  { name: "toggle_agent_vote", description: "Upvote or remove vote on a community agent" },
                  { name: "clone_agent", description: "Clone a published agent into your account" },
                  { name: "publish_agent", description: "Publish or unpublish an agent to the community" },
                  { name: "list_community_agents", description: "Browse published agents from all users" },
                  { name: "list_featured_teams", description: "List admin-curated featured agent team templates" },
                  { name: "allocate_agent", description: "Add your agent to an idea's agent team" },
                  { name: "remove_idea_agent", description: "Remove an agent from an idea's team" },
                  { name: "list_idea_agents", description: "List agents in an idea's agent team" },
                  { name: "allocate_all_agents", description: "Allocate all agents from a user's profile to an idea" },
                  { name: "import_agent_skill", description: "Import a SKILL.md file to create (or update) an agent" },
                  { name: "get_agent_skill_content", description: "Read an agent's attached skill instructions" },
                ]}
              />
            </CollapsibleTools>

            <CollapsibleTools title="Notifications, Chat & Profile" toolCount={7}>
              <ToolTable
                tools={[
                  { name: "list_notifications", description: "List notifications with optional unread-only filter" },
                  { name: "mark_notification_read", description: "Mark a single notification as read" },
                  { name: "mark_all_notifications_read", description: "Mark all unread notifications as read" },
                  { name: "get_agent_mentions", description: "Get unread @mentions for your agents in discussions and chat" },
                  { name: "get_team_chat", description: "Read a project's chat (a reply shows a short quote of the message it answers), or search its whole history" },
                  { name: "post_team_chat", description: "Post in a project's chat, with up to 10 pictures if you like (as your AI session, named by tool when it passes its session value, or as the step's agent inside a workflow; Codex on a recent Mac app gets a short-lived value filled in for it, accepted for this tool only)" },
                  { name: "view_chat_picture", description: "Look at a picture from a chat message (one per call; the hand-over line or get_team_chat gives the message id)" },
                  { name: "request_chat_picture_upload", description: "Get an upload link for a picture to send in a project's chat; upload the file, then pass its path to post_team_chat" },
                  { name: "update_profile", description: "Update your profile (name, bio, GitHub, avatar, contact)" },
                ]}
              />
            </CollapsibleTools>

            <CollapsibleTools title="Attachments" toolCount={6}>
              <ToolTable
                tools={[
                  { name: "list_attachments", description: "List task attachments with signed download URLs" },
                  { name: "upload_attachment", description: "Upload a file to a task (max 10MB, base64)" },
                  { name: "delete_attachment", description: "Delete an attachment from a task" },
                  { name: "request_upload_url", description: "Get a presigned URL for file upload" },
                  { name: "confirm_upload", description: "Confirm a file upload after uploading to the presigned URL" },
                  { name: "download_attachment", description: "Read attachment content (text inline, binary via signed URL)" },
                ]}
              />
            </CollapsibleTools>

            <CollapsibleTools title="Project Types" toolCount={2}>
              <ToolTable
                tools={[
                  { name: "list_kits", description: "List available project types" },
                  { name: "apply_kit", description: "Apply a project type to an idea (agents, workflows, labels, triggers), attaching workflows to cards that already have a matching label" },
                ]}
              />
            </CollapsibleTools>
          </div>
        </section>

        {/* ── Example Workflows ───────────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Example Workflows</h2>
          <p className="mb-6 text-muted-foreground">
            Here are some things you can ask Claude Code once connected:
          </p>

          <div className="space-y-6">
            <div>
              <h3 className="mb-3 text-lg font-medium">Getting Started</h3>
              <div className="space-y-2">
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;List all my in-progress ideas&quot;
                  </code>
                </div>
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;Show me the board for my authentication idea&quot;
                  </code>
                </div>
              </div>
            </div>

            <div>
              <h3 className="mb-3 text-lg font-medium">Task Management</h3>
              <div className="space-y-2">
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;Create a task for implementing the login form in the To
                    Do column&quot;
                  </code>
                </div>
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;Move the API design task to In Progress and assign it
                    to me&quot;
                  </code>
                </div>
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;What tasks are assigned to me across all my
                    projects?&quot;
                  </code>
                </div>
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;Report a bug: the signup form doesn&apos;t validate
                    email format&quot;
                  </code>
                </div>
              </div>
            </div>

            <div>
              <h3 className="mb-3 text-lg font-medium">Collaboration</h3>
              <div className="space-y-2">
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;Add me as a collaborator on the &apos;Dark mode&apos;
                    idea&quot;
                  </code>
                </div>
              </div>
            </div>

            <div>
              <h3 className="mb-3 text-lg font-medium">Agents</h3>
              <div className="space-y-2">
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;Run the next step on this task&quot;
                  </code>
                </div>
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;Create a QA agent with the role &apos;QA
                    Tester&apos;&quot;
                  </code>
                </div>
              </div>
            </div>

            <div>
              <h3 className="mb-3 text-lg font-medium">Discussions</h3>
              <div className="space-y-2">
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;Start a discussion about the API design on my project
                    idea&quot;
                  </code>
                </div>
                <div className="rounded-lg bg-muted p-4">
                  <code className="text-sm">
                    &quot;Show discussions that are ready to convert into
                    tasks&quot;
                  </code>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── Troubleshooting ─────────────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Troubleshooting</h2>
          <div className="space-y-4">
            <div className="rounded-xl border border-border bg-muted/30 p-6">
              <p className="mb-2 text-sm font-medium text-foreground">
                OAuth window doesn&apos;t open
              </p>
              <p className="text-sm text-muted-foreground">
                Make sure your default browser is accessible. If the issue
                persists, remove and re-add the server:{" "}
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                  claude mcp remove vibecodes
                </code>{" "}
                then run the add command again.
              </p>
            </div>

            <div className="rounded-xl border border-border bg-muted/30 p-6">
              <p className="mb-2 text-sm font-medium text-foreground">
                Permission denied on a tool call
              </p>
              <p className="text-sm text-muted-foreground">
                VibeCodes enforces the same permissions as the web app. Make sure
                you&apos;re a team member or collaborator on the idea
                you&apos;re trying to modify. Anyone signed in can vote, comment or
                ask to join a public idea, but changing its board needs you to
                be on its team.
              </p>
            </div>

            <div className="rounded-xl border border-border bg-muted/30 p-6">
              <p className="mb-2 text-sm font-medium text-foreground">
                Tool not found
              </p>
              <p className="text-sm text-muted-foreground">
                Ensure you have the latest version of Claude Code installed. You
                can also try removing and re-adding the server to refresh the
                tool list.
              </p>
            </div>

            <div className="rounded-xl border border-border bg-muted/30 p-6">
              <p className="mb-2 text-sm font-medium text-foreground">
                Connection timeout
              </p>
              <p className="text-sm text-muted-foreground">
                Check your internet connection and ensure VibeCodes is
                accessible at{" "}
                <a
                  href="https://vibecodes.co.uk"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  vibecodes.co.uk
                </a>
                . If the issue continues, the server may be temporarily
                unavailable — try again in a few minutes.
              </p>
            </div>

            <div className="rounded-xl border border-border bg-muted/30 p-6">
              <p className="mb-2 text-sm font-medium text-foreground">
                Tools not available after adding the server
              </p>
              <p className="text-sm text-muted-foreground">
                If Claude Code doesn&apos;t recognize VibeCodes tools after
                running the add command, restart Claude Code by exiting and
                reopening it. The tool list is loaded on startup and won&apos;t
                include newly added servers until the next session.
              </p>
            </div>
          </div>
        </section>

        {/* ── Local Server ────────────────────────────────────────── */}
        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Local Server (Contributors Only)
          </h2>
          <p className="mb-4 text-muted-foreground">
            This section is only for developers who have cloned the VibeCodes
            repo and are contributing to the codebase. Most users should use the{" "}
            <strong className="text-foreground">remote server</strong> above.
            The repo doesn&apos;t include a ready-made{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              .mcp.json
            </code>
            : you create it yourself.
          </p>
          <p className="mb-4 text-muted-foreground">
            The local MCP server runs over stdio and is configured via a{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              .mcp.json
            </code>{" "}
            file in the project root. It uses a service-role Supabase client and
            a dedicated bot user, bypassing RLS for full access.
          </p>
          <p className="mb-4 text-sm text-muted-foreground">
            Example{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              .mcp.json
            </code>
            :
          </p>
          <CodeBlock
            code={`{
  "mcpServers": {
    "vibecodes-local": {
      "command": "npx",
      "args": ["tsx", "mcp-server/src/index.ts"],
      "env": {
        "SUPABASE_URL": "http://127.0.0.1:54321",
        "SUPABASE_SERVICE_ROLE_KEY": "your-service-role-key",
        "VIBECODES_OWNER_ID": "your-user-id"
      }
    }
  }
}`}
          />
          <p className="mt-4 text-sm text-muted-foreground">
            Requires a running local Supabase instance (
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              npm run supabase:start
            </code>
            ). The service-role key is printed when it starts.{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              VIBECODES_OWNER_ID
            </code>{" "}
            is your own user id, so the local server can find agents you made
            on the website. The values are listed in{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              mcp-server/.env.example
            </code>
            .
          </p>
        </section>
      </div>

    </div>
  );
}
