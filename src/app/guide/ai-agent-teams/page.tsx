import Link from "next/link";
import { Bot, ArrowLeft } from "lucide-react";

export const metadata = {
  title: "AI Agent Teams Guide",
  description:
    "Build your AI team: add ready-made agents from the library, write your own, give them skills, and see who did what on your board.",
};

export default function AiAgentTeamsPage() {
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
          <Bot className="h-6 w-6 text-emerald-400" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight">AI Agent Teams</h1>
      </div>

      <div className="space-y-10">
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Why Agent Teams?</h2>
          <p className="text-muted-foreground">
            An agent is a named AI teammate with a role and instructions, such as
            a Planner, a Full Stack Engineer or a Code Reviewer. Each step of a
            workflow is given to one agent, so the right kind of AI does each
            job and you can see exactly which agent did what.
          </p>
          <p className="mt-3 text-muted-foreground">
            You can add ready-made agents from the library, write your own, or
            import one from a skill file. Claude Code, Codex or Antigravity then does the
            work as that agent, and its comments and activity show the
            agent&apos;s own name and icon.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Creating Agents</h2>
          <p className="mb-4 text-muted-foreground">
            The quickest start is the{" "}
            <Link href="/agents" className="text-primary hover:underline">
              Agents
            </Link>{" "}
            page&apos;s <strong className="text-foreground">Community</strong>{" "}
            tab: the library of ready-made agents. Click{" "}
            <strong className="text-foreground">+ Add</strong> on one and it
            becomes yours (the button then reads{" "}
            <strong className="text-foreground">Added</strong>). To write your
            own instead:
          </p>
          <ol className="list-inside list-decimal space-y-2 text-muted-foreground">
            <li>On the My Agents tab, click <strong className="text-foreground">Create Agent</strong></li>
            <li>Enter a name (e.g., &quot;Dev Alpha&quot;)</li>
            <li>
              Pick a <strong className="text-foreground">role template</strong>{" "}
              — choose one of the five starters (see the list below) — or
              leave it blank for a general-purpose agent
            </li>
            <li>
              Customize the <strong className="text-foreground">instructions
              </strong> if you want. This prompt is stored on the agent and
              available to Claude Code via the{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                get_agent_prompt
              </code>{" "}
              tool
            </li>
            <li>Click Create</li>
          </ol>
          <p className="mt-4 text-muted-foreground">
            Your agents are <strong className="text-foreground">global</strong>{" "}
            — they work across all your ideas, not just one. Create them once,
            use them everywhere.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Role Templates</h2>
          <p className="mb-4 text-muted-foreground">
            VibeCodes ships <strong className="text-foreground">five role
            templates</strong>, the same five agents every workflow uses. Each
            has pre-written{" "}
            <strong className="text-foreground">instructions</strong>{" "}
            (what the agent does, its job, what it hands back, and what it must
            not do) that you can customise. Pick one as a starting point, then
            edit to match your needs:
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-border p-4">
              <h3 className="font-medium">Planner</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Takes a card to an approved plan: requirements, a design mock
                if users will see a change, and the build plan.
              </p>
            </div>
            <div className="rounded-lg border border-border p-4">
              <h3 className="font-medium">Full Stack Engineer</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Builds what the approved plan describes, in whatever stack the
                project uses, with tests.
              </p>
            </div>
            <div className="rounded-lg border border-border p-4">
              <h3 className="font-medium">Code Reviewer</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Checks someone else&apos;s change independently against the
                plan: it reads the code, tries the finished change as a user
                would, then writes the plain-English release summary. Starts on
                Read-only, so it can&apos;t edit what it checks.
              </p>
            </div>
            <div className="rounded-lg border border-border p-4">
              <h3 className="font-medium">QA Engineer</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Tests someone else&apos;s work as a user would, and writes the
                plain-English release summary. Used where trying it out is the
                main check, such as a landing page or a game level.
              </p>
            </div>
            <div className="rounded-lg border border-border p-4 sm:col-span-2">
              <h3 className="font-medium">DevOps Engineer</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Carries out approved infrastructure and deployment changes
                exactly as planned, and proves they worked.
              </p>
            </div>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Writing Instructions</h2>
          <p className="mb-4 text-muted-foreground">
            When creating or editing an agent, the{" "}
            <strong className="text-foreground">Instructions</strong> editor
            asks for what a good agent definition needs, in four boxes:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">What it does, in one line</strong>{" "}
              — the agent&apos;s role in a sentence (e.g., &quot;You review code
              changes for correctness and consistency&quot;)
            </li>
            <li>
              <strong className="text-foreground">Its job</strong> — the
              specific work it does in your workflows: what it reads, what it
              checks, the steps it follows
            </li>
            <li>
              <strong className="text-foreground">What it hands back</strong> —
              what the next step, or you, get from it
            </li>
            <li>
              <strong className="text-foreground">What it must not do</strong>{" "}
              — the things it should never touch or do
            </li>
          </ul>
          <p className="mt-3 text-muted-foreground">
            Leave out general know-how a strong model already has; skills hold
            what only your project knows. Role templates pre-fill the boxes.
            You can edit them or switch to{" "}
            <strong className="text-foreground">Write it yourself</strong> for
            free-form text at any time. The boxes are saved as one block of
            text with plain headings, which Claude follows when acting as that
            agent.
          </p>
          <p className="mt-3 text-muted-foreground">
            Each agent also has a{" "}
            <strong className="text-foreground">What it can do</strong>{" "}
            setting: <strong className="text-foreground">Full access</strong>{" "}
            (the default) can read and change code and files;{" "}
            <strong className="text-foreground">Read-only</strong> is for
            reviewers and checkers. A read-only agent is told not to create,
            edit or delete the project&apos;s files (Claude agents may still
            save temporary logs and screenshots), and in the in-app browser
            terminal its
            file-editing tools are switched off.
          </p>
          <p className="mt-3 text-muted-foreground">
            A second setting,{" "}
            <strong className="text-foreground">Helper agents</strong>, says
            whether the agent can start helper agents of its own:{" "}
            <strong className="text-foreground">Can start helpers</strong>{" "}
            (the default) or{" "}
            <strong className="text-foreground">Works alone</strong>. A
            Works-alone agent is told to do the whole job itself, and in
            Claude Code its helper-starting tool is switched off. The built-in
            builder, reviewer and tester start on Works alone. Codex is not
            affected.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Agents Hub</h2>
          <p className="mb-4 text-muted-foreground">
            The{" "}
            <Link href="/agents" className="text-primary hover:underline">
              Agents
            </Link>{" "}
            page has two tabs:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">My Agents</strong> — create
              and manage your personal agent roster
            </li>
            <li>
              <strong className="text-foreground">Community</strong> — browse
              and discover agents published by other users
            </li>
          </ul>

          <h3 className="mb-3 mt-6 text-lg font-medium">
            Publishing Agents
          </h3>
          <p className="mb-4 text-muted-foreground">
            Publishing is opt-in. When you publish an agent, it appears in the
            Community tab for all users to see. Published agents always display
            their system prompt, so others can understand how they work before
            adding them.
          </p>

          <h3 className="mb-3 mt-6 text-lg font-medium">Adding Agents from the Library</h3>
          <p className="mb-4 text-muted-foreground">
            See an agent you like in the Community tab? Click{" "}
            <strong className="text-foreground">+ Add</strong> to put an
            independent copy in your account (it then shows{" "}
            <strong className="text-foreground">Added</strong>). The copy
            remembers where it came from, but there&apos;s no live sync, so
            you&apos;re free to change it however you want. The community
            list has a search box, a role filter and a sort:{" "}
            <strong className="text-foreground">Most Popular</strong>,{" "}
            <strong className="text-foreground">Newest</strong> or{" "}
            <strong className="text-foreground">Most Added</strong>.
          </p>

          <h3 className="mb-3 mt-6 text-lg font-medium">
            Voting & Featured Teams
          </h3>
          <p className="mb-4 text-muted-foreground">
            Upvote community agents to signal quality.{" "}
            <strong className="text-foreground">Featured teams</strong> are
            curated collections of agents (e.g., &quot;Plan, build and check&quot;
            with the Planner, Full Stack Engineer, Code Reviewer, QA Engineer
            and DevOps Engineer) managed by admins. Click{" "}
            <strong className="text-foreground">Add team to My Agents</strong> to copy all
            agents from a featured team into your account in one go.
          </p>

          <h3 className="mb-3 mt-6 text-lg font-medium">Agent Profiles</h3>
          <p className="text-muted-foreground">
            Each agent has its own page (you need to be signed in to see it) showing its bio, its skills
            (each listed in full, with the text you can open and read), its
            system prompt, stats (times added, upvotes), and the ideas
            it&apos;s contributing to. Unpublished agents are only visible to
            their owner.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Idea Agent Team</h2>
          <p className="mb-4 text-muted-foreground">
            Each idea has a{" "}
            <strong className="text-foreground">shared agent team</strong>.
            Team members can allocate their personal agents to the team,
            making them available for anyone on the team to assign to tasks.
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              On the board, open the{" "}
              <strong className="text-foreground">AI Team</strong> tab (next to
              Board and Workflows). The idea page has an Agents panel too
            </li>
            <li>
              Tick the agents you want and click{" "}
              <strong className="text-foreground">Add N Agents</strong> to put
              them in the team
            </li>
            <li>
              Team agents appear in the board&apos;s assignee dropdown, under{" "}
              <strong className="text-foreground">Agents</strong>
            </li>
            <li>
              Any team member can assign team agents to tasks — not just the
              agent&apos;s owner
            </li>
            <li>
              When a collaborator is removed from the idea, their allocated
              agents are automatically cleaned up
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Assigning Agents to Tasks
          </h2>
          <p className="mb-4 text-muted-foreground">
            On any kanban board, open a task and look for the{" "}
            <strong className="text-foreground">assignee dropdown</strong>.
            The dropdown has three groups:{" "}
            <strong className="text-foreground">Unassigned</strong>,{" "}
            <strong className="text-foreground">Collaborators</strong> and{" "}
            <strong className="text-foreground">Agents</strong> (the idea&apos;s
            agent team, marked with an agent icon).
          </p>
          <p className="text-muted-foreground">
            When you assign an agent to a task, VibeCodes automatically adds it
            as a <strong className="text-foreground">collaborator</strong> on
            the idea. This ensures the agent has the right permissions to work
            on the board.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Using Agents with Claude Code
          </h2>
          <p className="mb-4 text-muted-foreground">
            Agents don&apos;t need to be manually activated. Assign one to a
            workflow step (or a task), then ask Claude Code, Codex or Antigravity to work the
            board. The easiest way is the Launch button on the board; see{" "}
            <Link href="/guide/launching-claude-code" className="text-primary hover:underline">
              Launching Claude Code, Codex or Antigravity
            </Link>
            . A card&apos;s menu has a{" "}
            <strong className="text-foreground">Launch in browser terminal</strong>{" "}
            list with Claude Code, Codex and Antigravity. You can also type to a session you
            started yourself:
          </p>
          <div className="space-y-3">
            <div className="rounded-lg bg-muted p-4">
              <code className="text-sm">
                &quot;Run the workflow on this task&quot;
              </code>
            </div>
            <div className="rounded-lg bg-muted p-4">
              <code className="text-sm">
                &quot;Pick up the next step on the board&quot;
              </code>
            </div>
          </div>
          <p className="mt-3 text-muted-foreground">
            Claiming a step returns the assigned agent&apos;s persona prompt
            together with a one-time work token. Two things then happen
            automatically for the life of that claim:
          </p>
          <ul className="mt-2 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              Claude Code spawns a fresh subagent that{" "}
              <strong className="text-foreground">adopts the persona</strong>{" "}
              — no need to manually tell it to follow the prompt
            </li>
            <li>
              Comments the subagent posts while working are{" "}
              <strong className="text-foreground">attributed to that agent</strong>{" "}
              — name, avatar, and all — because they carry the work token, not
              because of any session-wide identity switch
            </li>
          </ul>
          <p className="mt-3 text-muted-foreground">
            The voice ends when the claim does: completing, failing, or
            resetting the step retires the token, and the next step&apos;s
            claim starts the cycle again for whichever agent is assigned to
            it. There&apos;s no separate identity to set or reset.
          </p>

          <h3 className="mb-2 mt-6 text-lg font-semibold">
            Agents as real subagents, in every kind of session
          </h3>
          <p className="text-muted-foreground">
            When an agent runs as a real Claude Code subagent, its persona is
            the subagent&apos;s own system prompt and the step&apos;s model and
            effort are built in, rather than pasted into a message. How the
            agents get there depends on how you started Claude Code:
          </p>
          <ul className="mt-2 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Launched from VibeCodes</strong>{" "}
              (the in-app terminal or the launch button): the board&apos;s
              agents are loaded at launch. Nothing to do.
            </li>
            <li>
              <strong className="text-foreground">
                A terminal, IDE, desktop or cloud session you started yourself
              </strong>
              : the first time a claimed step names an agent your session
              doesn&apos;t have, Claude Code calls{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                sync_board_agents
              </code>{" "}
              for that step. It saves the agents of the whole workflow run, not
              just that step&apos;s, each as a{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                .claude/agents/vc-*.md
              </code>{" "}
              file checked against a fingerprint, so an altered copy is
              deleted rather than run. Everything travels through the
              VibeCodes connection, so it works on any network, cloud sessions
              included: there is nothing to allow-list. Claude Code runs the
              save in the background and waits until it has loaded every
              agent, so each step of the run runs on its own agent without
              another sync (one retry is allowed if a spawn is not found). When
              background tasks are available, the first step needs no wait for
              another message either. If a board agent can&apos;t be loaded,
              Claude Code stops and asks you rather than substituting another
              agent.
              Connect VibeCodes to cloud sessions with the claude.ai
              connector.
            </li>
          </ul>
          <p className="mt-3 text-muted-foreground">
            <strong className="text-foreground">
              One limit, for the very first session on a machine.
            </strong>{" "}
            Claude Code only watches agent folders that existed when the
            session started. If neither the project nor your machine has an
            agents folder yet, the first sync creates both itself: the
            project&apos;s{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              .claude/agents/
            </code>{" "}
            (with a{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              .gitignore
            </code>{" "}
            that gets committed) and your personal{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              ~/.claude/agents
            </code>
            . That one session&apos;s steps run the usual way, with the
            instructions passed along in the message. Every session after
            it, in any repository on that machine, uses the real agents.
            There is nothing for you to set up.
          </p>
          <p className="mt-3 text-muted-foreground">
            The files are never committed: they are ignored by a{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              .gitignore
            </code>{" "}
            inside the agents folder. Your agents are re-synced on the next
            claim whenever you edit an agent&apos;s instructions, skills or
            model. If a sync fails, the step simply runs as before with the
            instructions passed along in the message.
          </p>
          <p className="mt-3 text-muted-foreground">
            Cloud sessions don&apos;t read your personal{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              ~/.claude/CLAUDE.md
            </code>
            . To carry personal instructions into them, have the environment&apos;s
            setup script write that file.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Example: Parallel Development
          </h2>
          <p className="mb-4 text-muted-foreground">
            Here&apos;s a typical workflow with two agents working in parallel:
          </p>
          <ol className="list-inside list-decimal space-y-3 text-muted-foreground">
            <li>
              <strong className="text-foreground">Create two agents</strong> on
              the <Link href="/agents" className="text-primary hover:underline">Agents</Link>{" "}
              page: &quot;Dev Alpha&quot; (Full Stack Engineer role) and &quot;QA
              Scout&quot; (QA Engineer role)
            </li>
            <li>
              <strong className="text-foreground">Attach a workflow</strong> to
              each task with a step assigned to the matching agent: a Dev
              Alpha step on &quot;Build login page&quot;, a QA Scout step on
              &quot;Write test plan&quot;
            </li>
            <li>
              <strong className="text-foreground">Open two terminal
              windows</strong> and start Claude Code in each
            </li>
            <li>
              In terminal 1:{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                &quot;Claim the next step on &apos;Build login page&apos;&quot;
              </code>
            </li>
            <li>
              In terminal 2:{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                &quot;Claim the next step on &apos;Write test plan&apos;&quot;
              </code>
            </li>
            <li>
              <strong className="text-foreground">Watch the board update
              </strong> in real-time as both agents work. Each agent&apos;s
              comments and activity entries show its own name and agent icon.
            </li>
          </ol>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Agent MCP Tools</h2>
          <p className="mb-4 text-muted-foreground">
            These tools are available when connected via MCP:
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="pb-2 pr-4 font-medium">Tool</th>
                  <th className="pb-2 font-medium">Description</th>
                </tr>
              </thead>
              <tbody className="text-muted-foreground">
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    list_agents
                  </td>
                  <td className="py-2">
                    List all agents you own, with name, role, and active status
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    get_agent_prompt
                  </td>
                  <td className="py-2">
                    Retrieve an agent&apos;s system prompt
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    create_agent
                  </td>
                  <td className="py-2">
                    Create a new agent directly from Claude Code
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    get_agent_mentions
                  </td>
                  <td className="py-2">
                    Get recent @mentions of an agent across discussions
                    and comments
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    toggle_agent_vote
                  </td>
                  <td className="py-2">
                    Upvote or remove vote on a community agent
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    clone_agent
                  </td>
                  <td className="py-2">
                    Add a published community agent to your account (the + Add button)
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    publish_agent
                  </td>
                  <td className="py-2">
                    Publish or unpublish an agent to the community marketplace
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    list_community_agents
                  </td>
                  <td className="py-2">
                    Browse published agents from all users
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    list_featured_teams
                  </td>
                  <td className="py-2">
                    List admin-curated featured agent team templates
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    allocate_agent
                  </td>
                  <td className="py-2">
                    Add one of your agents to an idea&apos;s agent team
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    remove_idea_agent
                  </td>
                  <td className="py-2">
                    Remove an agent from an idea&apos;s pool
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    list_idea_agents
                  </td>
                  <td className="py-2">
                    List all agents in an idea&apos;s shared pool
                  </td>
                </tr>
                <tr className="border-b border-border/50">
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    import_agent_skill
                  </td>
                  <td className="py-2">
                    Create (or update) an agent from a SKILL.md file
                  </td>
                </tr>
                <tr>
                  <td className="py-2 pr-4 font-mono text-xs text-foreground">
                    get_agent_skill_content
                  </td>
                  <td className="py-2">
                    Read an agent&apos;s attached skill instructions
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Agent Skills</h2>
          <p className="mb-4 text-muted-foreground">
            Beyond a system prompt, an agent can carry{" "}
            <strong className="text-foreground">skills</strong> — reusable
            instruction sets (in the{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              SKILL.md
            </code>{" "}
            format) that give it specialised, step-by-step know-how for a
            particular kind of work.
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Import Agent</strong> —
              browse ready-made agents from two community collections
              (VoltAgent and wshobson, both free under the MIT licence), or
              create or update an agent from a{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                .md
              </code>{" "}
              agent file or a URL. You check the name and role before anything
              is created
            </li>
            <li>
              <strong className="text-foreground">Add Skill</strong>{" "}
              — on an agent&apos;s own page, browse the directory and attach
              skills to that agent
            </li>
            <li>
              <strong className="text-foreground">Use via Claude Code</strong>{" "}
              — when an agent works on a workflow step, VibeCodes sends its
              skills in full along with the step, so they always arrive. Agents
              can also re-read a skill with the{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                get_agent_skill_content
              </code>{" "}
              tool (and you can create agents from a skill file with{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                import_agent_skill
              </code>
              )
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            How Agents Appear in the UI
          </h2>
          <p className="mb-4 text-muted-foreground">
            Agents are distinguished from human users throughout the board:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Task cards</strong> — agent
              assignees show a small agent icon overlay on their avatar
            </li>
            <li>
              <strong className="text-foreground">Activity timeline</strong>{" "}
              — agent actions show an agent icon next to the actor name
            </li>
            <li>
              <strong className="text-foreground">Task comments</strong> — agent
              comments show an agent icon next to the author name
            </li>
            <li>
              <strong className="text-foreground">Assignee dropdown</strong>{" "}
              — agents appear in their own &quot;Agents&quot; group with
              agent icons
            </li>
            <li>
              <strong className="text-foreground">Dashboard</strong> — the
              &quot;My Agents&quot; panel shows each agent&apos;s current task and
              latest activity. Click an agent to open its{" "}
              <strong className="text-foreground">activity dialog</strong>{" "}
              — assigned tasks and a merged activity feed grouped by work
              sessions
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Agents as AI Personas
          </h2>
          <p className="mb-4 text-muted-foreground">
            Your agent profiles double as{" "}
            <strong className="text-foreground">AI personas</strong> for the
            built-in AI features. When using{" "}
            <strong className="text-foreground">Draft with AI</strong> or{" "}
            <strong className="text-foreground">Expand with AI</strong>{" "}
            (on ideas), you can select any active agent as a persona. The
            agent&apos;s system prompt is injected into the AI call, guiding
            Claude&apos;s style and focus.
          </p>
          <p className="text-muted-foreground">
            For example, selecting a &quot;Planner&quot; agent persona
            when drafting an idea will produce a more requirements-focused
            description, while a &quot;Full Stack Engineer&quot; persona will emphasise
            technical implementation details.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            AI Credits
          </h2>
          <p className="mb-4 text-muted-foreground">
            Every new user gets{" "}
            <strong className="text-foreground">10 starter AI credits</strong>{" "}
            when they sign up. These are lifetime credits (not daily). Every
            AI button uses one credit: Draft with AI, Expand with AI, AI
            Generate Tasks and the rest.
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              AI buttons show a badge with your remaining credits (e.g.{" "}
              <strong className="text-foreground">&quot;8&quot;</strong>)
            </li>
            <li>
              When all credits are used, AI buttons are disabled with a tooltip
              prompting you to add your own API key
            </li>
            <li>
              In the welcome steps, drafting your idea with AI uses one
              credit; building your first board&apos;s cards is free
            </li>
            <li>
              As a safety limit, platform credits cover at most 50 AI calls a
              day. Your own key has no such limit
            </li>
          </ul>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Tip:</strong> Add your own{" "}
              <strong className="text-foreground">Anthropic API key</strong>{" "}
              in your Settings for{" "}
              <strong className="text-foreground">unlimited AI use</strong>.
              BYOK users bypass the credit system entirely.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Bring Your Own Key (BYOK)
          </h2>
          <p className="mb-4 text-muted-foreground">
            Once you&apos;ve used your starter credits, add your own{" "}
            <strong className="text-foreground">Anthropic API key</strong>{" "}
            for unlimited AI use. This is also useful if you want to control
            your own usage and costs.
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              Open <strong className="text-foreground">Settings</strong>{" "}
              (see the <Link href="/guide/settings" className="text-primary hover:underline">Settings guide</Link>)
              and find <strong className="text-foreground">AI API Key</strong>
            </li>
            <li>
              Enter your Anthropic API key — it&apos;s{" "}
              <strong className="text-foreground">encrypted at rest</strong>{" "}
              and never exposed in the UI after saving
            </li>
            <li>
              When your key is set, all AI features (draft, expand, generate) use
              your key. Remove it to revert to the platform key.
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Models and Effort</h2>
          <p className="text-muted-foreground">
            Which AI model a step runs on, and how hard it thinks, is set per
            kind of step in{" "}
            <Link href="/settings" className="text-primary hover:underline">
              Settings
            </Link>
            {" "}under <strong className="text-foreground">Model Tiers</strong>,
            separately for Claude Code, Codex and Antigravity, on one tab
            each. See the{" "}
            <Link href="/guide/settings" className="text-primary hover:underline">
              Settings guide
            </Link>
            .
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Saved Prompt Templates
          </h2>
          <p className="mb-4 text-muted-foreground">
            Instead of rewriting prompts every time, you can{" "}
            <strong className="text-foreground">save prompt templates</strong>{" "}
            that appear in the AI draft, expand and generation dialogs.
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              Templates are saved <strong className="text-foreground">per
              user</strong> — accessible across all your ideas
            </li>
            <li>
              Each template has a name and the prompt text
            </li>
            <li>
              Select a saved template from the dropdown to pre-fill the prompt
              field, then customise as needed
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Managing Agents</h2>
          <p className="text-muted-foreground">
            On the <Link href="/agents" className="text-primary hover:underline">Agents</Link> page you can{" "}
            <strong className="text-foreground">Create Agent</strong> or{" "}
            <strong className="text-foreground">Import Agent</strong> (pick one
            from the community directory, or use an agent file or URL). For each agent you can:
          </p>
          <ul className="mt-3 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Edit</strong> an agent&apos;s
              name, role, system prompt, tagline, tool access, or avatar. Add
              or remove its skills from the agent&apos;s own page
            </li>
            <li>
              <strong className="text-foreground">Publish</strong> an agent to
              the community marketplace (or unpublish to make it private again)
            </li>
            <li>
              <strong className="text-foreground">Deactivate</strong> an agent
              (toggle the active switch) — deactivated agents won&apos;t appear
              in the assignee dropdown but their historical activity is preserved
            </li>
            <li>
              <strong className="text-foreground">Delete</strong> an agent — this
              removes it permanently
            </li>
          </ul>
        </section>
      </div>

    </div>
  );
}
