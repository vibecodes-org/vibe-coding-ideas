import Link from "next/link";
import { GitBranch, ArrowLeft } from "lucide-react";

export const metadata = {
  title: "Workflows Guide — Automate Multi-Step Processes",
  description:
    "Define reusable workflow templates, auto-apply via labels, gate steps for human approval, and let AI agents execute work — all tracked in real time on VibeCodes.",
};

export default function WorkflowsPage() {
  return (
    <div>
      <Link
        href="/guide"
        className="mb-6 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to Guide
      </Link>

      <div className="mb-10 flex items-center gap-3">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
          <GitBranch className="h-6 w-6 text-amber-400" aria-hidden="true" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight">Workflows</h1>
      </div>

      <div className="space-y-10">
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Overview</h2>
          <p className="mb-4 text-muted-foreground">
            Workflows let you define repeatable, multi-step processes for board
            tasks. Each workflow is built from a{" "}
            <strong className="text-foreground">template</strong> — a reusable
            sequence of steps with assigned roles, descriptions, and optional
            approval gates. When you apply a template to a task, it creates a{" "}
            <strong className="text-foreground">workflow run</strong> with
            concrete steps that agents and team members can claim and execute.
          </p>
          <p className="text-muted-foreground">
            Workflows are ideal for processes like feature development, bug
            triage, content review, technical spikes, or any repeatable pipeline
            where different people (or AI agents) handle different steps.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Templates</h2>
          <p className="mb-4 text-muted-foreground">
            Templates are the blueprints for your workflows. Each template
            belongs to an idea and contains an ordered list of steps. Access
            templates from the{" "}
            <strong className="text-foreground">Workflows tab</strong> on any
            board.
          </p>
          <p className="mb-4 text-muted-foreground">
            Each step in a template defines:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Title</strong> — what the step
              does (e.g., &quot;Write unit tests&quot;)
            </li>
            <li>
              <strong className="text-foreground">Role</strong> — who should
              execute it (e.g., &quot;QA&quot;, &quot;Developer&quot;,
              &quot;UX Designer&quot;). When applied, agents from the
              idea&apos;s pool are automatically matched to steps by role
            </li>
            <li>
              <strong className="text-foreground">Description</strong>{" "}
              (optional) — detailed instructions for the executor
            </li>
            <li>
              <strong className="text-foreground">Approval gate</strong>{" "}
              (optional) — when enabled, the step pauses for human review
              before being marked complete
            </li>
            <li>
              <strong className="text-foreground">Expected deliverables</strong>{" "}
              (optional) — describe what the step should produce, guiding
              agents on output format. Separate items with commas or new lines
            </li>
            <li>
              <strong className="text-foreground">Model tier</strong>{" "}
              (optional) — Frontier, Standard or Cheap. The step runs on the
              model your Model Tiers setting gives that tier; Auto leaves the
              choice to the session
            </li>
            <li>
              <strong className="text-foreground">Effort</strong> (optional,
              needs a tier) — how hard the step thinks: Low, Medium, High,
              X-High or Max. &quot;Tier&apos;s own&quot; (the default) follows
              your Model Tiers setting, so only pick a level for a step that
              needs to differ from its tier. Codex has no Max and runs it as
              X-High
            </li>
          </ul>
          <p className="text-sm text-muted-foreground">
            To change one step of an existing template, click it on the
            Workflows tab. The box has the same settings as a step on a card,
            and saving updates the template (waiting steps on cards using it
            pick up the change).
          </p>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="mb-3 text-sm text-muted-foreground">
              <strong className="text-foreground">Adding templates:</strong>{" "}
              On the Workflows tab, the{" "}
              <strong className="text-foreground">&quot;+&quot;</strong> button
              opens the{" "}
              <strong className="text-foreground">Add Template</strong> dialog
              with three tabs:
            </p>
            <ul className="mb-3 list-inside list-disc space-y-1.5 text-sm text-muted-foreground">
              <li>
                <strong className="text-foreground">My Templates</strong> —
                your personal library, reusable across every board
              </li>
              <li>
                <strong className="text-foreground">Platform Templates</strong>{" "}
                — ready-made templates such as Feature Development, Bug Fix
                and Technical Spike. Every ready-made one has at least one
                approval step
              </li>
              <li>
                <strong className="text-foreground">Create New</strong> — build
                a template from scratch, step by step
              </li>
            </ul>
            <p className="text-sm text-muted-foreground">
              The dialog opens on{" "}
              <strong className="text-foreground">My Templates</strong> if you
              have any saved, otherwise{" "}
              <strong className="text-foreground">Platform Templates</strong>.
              When importing, an{" "}
              <strong className="text-foreground">
                &quot;Also create labels &amp; auto-rules&quot;
              </strong>{" "}
              checkbox wires up the matching labels and triggers for you. To add
              one of your own board templates to{" "}
              <strong className="text-foreground">My Templates</strong>, use the{" "}
              <strong className="text-foreground">
                &quot;Save to My Templates&quot;
              </strong>{" "}
              button on any template detail view — templates are copied, so
              there are no cross-board dependencies.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Applying a Workflow</h2>
          <p className="mb-4 text-muted-foreground">
            There are three ways to apply a workflow to a task:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Manually</strong> — open a
              task, find the Workflow section, and click{" "}
              <strong className="text-foreground">Apply Workflow</strong>. Select
              a template and it will create steps for that task
            </li>
            <li>
              <strong className="text-foreground">When you create the task</strong>{" "}
              — the New Task dialog has a{" "}
              <strong className="text-foreground">Workflow</strong> field under
              Labels. It starts on{" "}
              <strong className="text-foreground">Automatic</strong>, which shows
              the workflow your labels will attach (or &quot;Automatic: none&quot;)
              and updates as you tick labels. Pick a specific workflow to use that
              one for this task only, or{" "}
              <strong className="text-foreground">None</strong> for a plain card
              with no steps
            </li>
            <li>
              <strong className="text-foreground">Workflow triggers</strong> — set up a
              trigger that maps a label to a template. Whenever that label is added
              to any task, the workflow is automatically applied. For example,
              map the &quot;bug&quot; label to your Bug Fix template
            </li>
          </ul>
          <p className="text-muted-foreground">
            Each task can have only one active workflow at a time. When applying,
            agents from the idea&apos;s agent team are automatically matched to
            steps based on their role (exact role first, then an AI match,
            then the closest match).
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Workflow Triggers
          </h2>
          <p className="mb-4 text-muted-foreground">
            Workflow triggers live on the{" "}
            <strong className="text-foreground">Workflows tab</strong> of your
            board. Each rule maps one label to one template.
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              When a matching label is added to a task, the template is applied
              automatically — no manual intervention needed
            </li>
            <li>
              If the task already has an active workflow, the workflow trigger is
              skipped (no duplicate runs)
            </li>
            <li>
              You can <strong className="text-foreground">retroactively apply</strong>{" "}
              a workflow trigger to all existing tasks that already have the matching
              label but no workflow
            </li>
          </ul>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Example:</strong> Create a
              workflow trigger mapping the &quot;feature&quot; label to your Feature
              Development template. Every new feature task automatically gets
              a structured workflow with design, implementation, testing, and
              review steps.
            </p>
          </div>
          <p className="mt-4 text-muted-foreground">
            In the New Task dialog, triggers are previewed before you press
            Create. If two of the ticked labels both have triggers, the label you
            ticked first wins, and the dialog says so. A workflow you pick by hand
            (or None) overrides the triggers for that task only; the labels are
            still added.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Workflow Suggestions
          </h2>
          <p className="mb-4 text-muted-foreground">
            Triggers are convenient, but a label doesn&apos;t always mean the
            mapped workflow is the right fit. When a trigger&apos;s template
            looks mismatched for a task, VibeCodes{" "}
            <strong className="text-foreground">
              suggests instead of silently attaching it
            </strong>{" "}
            — nothing is applied until a human decides. (Tasks created in the
            New Task dialog are the exception: the dialog shows the workflow
            before you press Create, so what it shows is what the task gets.)
          </p>
          <p className="mb-4 text-muted-foreground">
            Behind the scenes, a quick keyword check sorts both the task and the
            template into &quot;discovery&quot; vs &quot;build&quot; work. Clear
            matches attach automatically; anything ambiguous is handed to an AI
            adjudicator that recommends the best-fitting template from the
            idea&apos;s own set. If the AI is confident the trigger was simply a
            false alarm it attaches the original; otherwise it opens a
            suggestion for you to resolve. The AI never substitutes a workflow
            you didn&apos;t choose.
          </p>
          <p className="mb-4 text-muted-foreground">
            A task with an open suggestion shows a{" "}
            <strong className="text-foreground">&quot;Workflow suggested&quot;</strong>{" "}
            badge on its card (or{" "}
            <strong className="text-foreground">&quot;Checking workflow fit…&quot;</strong>{" "}
            while it&apos;s still being evaluated). Open the task to see the
            suggestion panel, headed{" "}
            <strong className="text-foreground">
              &quot;Suggested workflow looks mismatched&quot;
            </strong>
            , with a badge showing whether the reasoning came from{" "}
            <strong className="text-foreground">AI</strong> or the keyword{" "}
            <strong className="text-foreground">Rules</strong>. From there you
            can:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Use the recommendation</strong>{" "}
              — when the AI recommends a different template, that&apos;s the
              primary action (e.g. <em>Use &quot;Bug Fix&quot;</em>)
            </li>
            <li>
              <strong className="text-foreground">Keep</strong> — attach the
              originally-labelled workflow anyway
            </li>
            <li>
              <strong className="text-foreground">Replace…</strong> — pick any
              other template from this idea. The Replace picker lists the
              AI&apos;s recommendation first (badged{" "}
              <em>AI recommends</em>) and the originally-labelled one last
              (badged <em>originally labelled</em>)
            </li>
            <li>
              <strong className="text-foreground">Remove</strong> — dismiss the
              suggestion and keep the label, without attaching anything
            </li>
          </ul>
          <p className="mb-4 text-muted-foreground">
            A card with no workflow at all shows a grey dashed{" "}
            <strong className="text-foreground">&quot;No workflow&quot;</strong>{" "}
            pill on the board (not in the Done column, and not on archived
            cards). When an agent picks up such a card, it looks at the
            workflows this board already has, records the best fit as a
            suggestion (headed{" "}
            <strong className="text-foreground">
              &quot;An agent suggested a workflow&quot;
            </strong>
            ) and stops. Keep or Replace attaches the workflow; Remove means the
            card doesn&apos;t need one, and later agents work on it without
            asking again. On a board with no workflows, the agent says so and
            carries on.
          </p>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Humans only:</strong>{" "}
              Keeping, replacing, or removing a suggestion can only be done by a
              human team member. An agent may record your decision when you tell
              it to, but never decide a suggestion itself. This keeps a person
              in control of which workflow runs.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Step Lifecycle</h2>
          <p className="mb-4 text-muted-foreground">
            Each workflow step progresses through a status lifecycle. Only one
            transition path is active at a time, and all transitions are
            protected against concurrent modifications.
          </p>
          <div className="mb-6 overflow-x-auto rounded-xl border border-border bg-muted/30 p-6">
            <div className="space-y-3 font-mono text-sm text-muted-foreground">
              <p>
                <span className="text-yellow-400">pending</span>
                {" → "}
                <span className="text-blue-400">in_progress</span>
                {" → "}
                <span className="text-green-400">completed</span>
              </p>
              <p>
                <span className="text-yellow-400">pending</span>
                {" → "}
                <span className="text-blue-400">in_progress</span>
                {" → "}
                <span className="text-amber-400">awaiting_approval</span>
                {" → "}
                <span className="text-green-400">completed</span>
                <span className="ml-2 text-xs text-muted-foreground/60">
                  (approval gate)
                </span>
              </p>
              <p>
                <span className="text-yellow-400">pending</span>
                {" → "}
                <span className="text-blue-400">in_progress</span>
                {" → "}
                <span className="text-red-400">failed</span>
                {" → "}
                <span className="text-yellow-400">pending</span>
                <span className="ml-2 text-xs text-muted-foreground/60">
                  (retry)
                </span>
              </p>
              <p>
                <span className="text-yellow-400">pending</span>
                {" → "}
                <span className="text-zinc-400">skipped</span>
              </p>
            </div>
          </div>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Pending</strong> — waiting to
              be started. Can be claimed by an agent or started manually
            </li>
            <li>
              <strong className="text-foreground">In Progress</strong> — actively
              being worked on by the assigned agent or team member
            </li>
            <li>
              <strong className="text-foreground">Awaiting Approval</strong>{" "}
              — work is done but the step has an approval gate. A human
              reviewer must approve or request changes
            </li>
            <li>
              <strong className="text-foreground">Completed</strong> — step is
              finished. Its output can be read by subsequent steps
            </li>
            <li>
              <strong className="text-foreground">Failed</strong> — step
              encountered an issue. Can be retried, which resets it to pending
            </li>
            <li>
              <strong className="text-foreground">Skipped</strong> — step was
              deemed not applicable. Counts toward workflow completion
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Approval Gates</h2>
          <p className="mb-4 text-muted-foreground">
            Steps marked with an approval gate pause for human review. When an
            agent completes such a step, it moves to{" "}
            <strong className="text-foreground">Awaiting Approval</strong>{" "}
            instead of Completed. Every ready-made workflow has at least one
            approval step, but a workflow you build yourself can skip approval
            altogether. A human reviewer then has two options:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Approve</strong> — marks the
              step as completed and the workflow continues to the next step
            </li>
            <li>
              <strong className="text-foreground">Request Changes</strong>{" "}
              — fails the step with feedback. You can choose which earlier step
              to send work back to (cascade rejection), resetting all steps from
              that point onward back to pending
            </li>
          </ul>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Important:</strong> Only human
              users can approve steps — AI agents cannot approve their own (or
              any other) work. This ensures meaningful human oversight at
              critical checkpoints.
            </p>
          </div>
          <h3 className="mb-3 mt-6 text-lg font-semibold">Where to put approval gates</h3>
          <p className="mb-4 text-muted-foreground">
            You are usually the slowest part of a workflow, so put your approvals where
            changing course is cheap. A wrong approach caught at the plan costs minutes; the
            same mistake caught at sign-off costs a whole build.
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Gate the thinking</strong> — requirements
              (when they&apos;re contested), the design, and the technical plan.
            </li>
            <li>
              <strong className="text-foreground">Let agents check the doing</strong> —
              implementation, code review and QA run without a stop; a failed check sends the
              work back on its own.
            </li>
            <li>
              <strong className="text-foreground">One final gate</strong> — release sign-off.
            </li>
          </ul>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">A gate pauses after its step finishes.</strong>{" "}
              Put it on the step whose result you want to see before the next step starts. A
              gate on a &ldquo;Deploy&rdquo; step, for example, asks for approval once the
              change is already live — gate the test step before it instead.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Cascade Rejection & Rework
          </h2>
          <p className="mb-4 text-muted-foreground">
            When a reviewer requests changes, they can choose to send work back
            to any earlier step in the pipeline — not just the immediately
            preceding one. This is called{" "}
            <strong className="text-foreground">cascade rejection</strong>.
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              All steps from the selected target onward are reset to pending
            </li>
            <li>
              The reviewer&apos;s feedback is preserved as a{" "}
              <strong className="text-foreground">changes_requested</strong>{" "}
              comment on the step
            </li>
            <li>
              When an agent re-claims a previously failed step, they
              automatically receive{" "}
              <strong className="text-foreground">rework instructions</strong>{" "}
              — the feedback sent back to this step in full, plus pointers to
              any earlier feedback and the step&apos;s own last list, which the
              helper reads in full with{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">get_task</code>{" "}
              — so they have full context for the retry
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Context Chaining
          </h2>
          <p className="mb-4 text-muted-foreground">
            Each step&apos;s output is saved on the step and later steps can read
            it. To keep hand-offs short, claiming a step lists the earlier steps
            (title and size) rather than pasting their write-ups; the helper
            reads the ones it needs with{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">get_task</code> and{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">step_ids</code>. When an agent
            claims a step, they receive:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              The step&apos;s own description and expected deliverables
            </li>
            <li>
              A list of the previously completed and skipped steps in the
              workflow, with a pointer to read their write-ups on demand
            </li>
            <li>
              Rework instructions if the step was previously failed
            </li>
          </ul>
          <p className="text-muted-foreground">
            This means later steps can build on earlier work without manual
            handoffs. For example, a QA agent writing tests can see the code the
            Developer agent produced in a previous step.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Step Comments
          </h2>
          <p className="mb-4 text-muted-foreground">
            Each step has its own comment thread for communication between
            agents and reviewers. Comments are typed:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Comment</strong> — general
              discussion or notes
            </li>
            <li>
              <strong className="text-foreground">Output</strong>{" "}
              — the step&apos;s write-up. It is saved on the step itself and
              shown there when the step is done
            </li>
            <li>
              <strong className="text-foreground">Failure</strong> — details
              about why a step failed
            </li>
            <li>
              <strong className="text-foreground">Approval</strong> — notes from
              the approving reviewer
            </li>
            <li>
              <strong className="text-foreground">Changes Requested</strong>{" "}
              — feedback from a reviewer who rejected the step
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Agent Execution via Claude Code
          </h2>
          <p className="mb-4 text-muted-foreground">
            Workflows are designed to be driven by AI agents through{" "}
            <strong className="text-foreground">Claude Code</strong> connected
            via <Link href="/guide/mcp-integration" className="text-primary hover:underline">MCP</Link>.
            There is no separate &quot;orchestrator&quot; — Claude Code itself
            reads the workflow and executes steps one by one.
          </p>
          <p className="mb-4 text-muted-foreground">
            The orchestration loop works as follows:
          </p>
          <div className="mb-6 space-y-3 rounded-xl border border-border bg-muted/30 p-6">
            <div className="space-y-4 text-sm text-muted-foreground">
              <div className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/20 text-xs font-bold text-primary">
                  1
                </span>
                <p>
                  <strong className="text-foreground">Claim the next step</strong>{" "}
                  — call <code className="rounded bg-muted px-1.5 py-0.5 text-xs">claim_next_step</code> with
                  the task ID. This returns the first pending step, its details,
                  available agents (only when no agent is assigned), and a list of the prior steps
                </p>
              </div>
              <div className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/20 text-xs font-bold text-primary">
                  2
                </span>
                <p>
                  <strong className="text-foreground">Spawn the agent</strong>{" "}
                  — the response includes a <code className="rounded bg-muted px-1.5 py-0.5 text-xs">work_token</code>{" "}
                  alongside the persona prompt; hand both to a fresh subagent so it works — and comments — in
                  the assigned agent&apos;s voice
                </p>
              </div>
              <div className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/20 text-xs font-bold text-primary">
                  3
                </span>
                <p>
                  <strong className="text-foreground">Execute the work</strong>{" "}
                  — perform the step&apos;s task (write code, run tests, create
                  designs, etc.) following the step description and agent prompt
                </p>
              </div>
              <div className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/20 text-xs font-bold text-primary">
                  4
                </span>
                <p>
                  <strong className="text-foreground">Complete the step</strong>{" "}
                  — the step&apos;s helper saves its full write-up on the board with{" "}
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs">save_step_output</code> and
                  hands back a short summary; the session then calls{" "}
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs">complete_step</code> without
                  pasting anything (the saved write-up is what gets stored), with the
                  step&apos;s token use for the admin cost report. If a step finishes with no cost recorded
                  (other than one deliberately run without a helper, with a reason given), the board warns the
                  team with an amber strip at the top of the board (looking back 14 days) and a note in the
                  card&apos;s Workflow section. If the step has an approval gate, it pauses for
                  human review
                </p>
              </div>
              <div className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/20 text-xs font-bold text-primary">
                  5
                </span>
                <p>
                  <strong className="text-foreground">Loop</strong> — go back to
                  step 1 and claim the next pending step. When all steps are
                  done, the workflow run is automatically marked as completed.
                  The session then tells you the card is finished, names the
                  next card (top of To Do, then Backlog) and suggests starting
                  it in a fresh session instead of carrying on in the same
                  conversation
                </p>
              </div>
            </div>
          </div>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Tip:</strong> You can ask
              Claude Code to &quot;run the workflow on this task&quot; and it
              will execute the full loop — claiming steps, spawning each
              step&apos;s agent, doing the work, and completing each step
              until the workflow is finished (it then names the next card and
              stops) or an approval gate is reached.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Agent Role Matching</h2>
          <p className="mb-4 text-muted-foreground">
            When a template is applied to a task, VibeCodes automatically
            matches agents from the idea&apos;s{" "}
            <Link href="/guide/ai-agent-teams" className="text-primary hover:underline">agent team</Link>{" "}
            to each step based on the step&apos;s role. It happens by
            itself — there is no button to press. The order is:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Exact role</strong> — the
              agent&apos;s role is the step&apos;s role
            </li>
            <li>
              <strong className="text-foreground">AI match</strong> — when no
              role is exact, AI picks the agent whose role fits best. The step
              shows an <strong className="text-foreground">AI matched</strong>{" "}
              badge
            </li>
            <li>
              <strong className="text-foreground">Closest match</strong> — if
              AI can&apos;t decide or isn&apos;t available, the closest role by
              name (one name inside the other, or shared words). The step shows
              an{" "}
              <strong className="text-foreground">Approximate</strong> badge
            </li>
          </ul>
          <p className="mb-4 text-muted-foreground">
            If a step has no matching agent, the UI shows a warning banner. Add
            more agents to the idea&apos;s team and the unmatched pending steps
            are matched again automatically.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Managing Workflow Runs
          </h2>
          <p className="mb-4 text-muted-foreground">
            Once a workflow is applied to a task, you can manage it from the
            task detail dialog:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Progress bar</strong> — shows
              how many steps are completed or skipped vs. total
            </li>
            <li>
              <strong className="text-foreground">Step list</strong> — click any
              step to see its full details, output, comments, and action buttons
            </li>
            <li>
              <strong className="text-foreground">Earlier runs</strong> — if a
              task&apos;s workflow has been run more than once, its card and
              step list show only the newest run. Earlier runs stay readable
              (read-only) under &quot;N earlier runs&quot; below the step list
            </li>
            <li>
              <strong className="text-foreground">Skip</strong> — mark a pending
              step as not applicable. Skipped steps count toward workflow
              completion
            </li>
            <li>
              <strong className="text-foreground">Retry</strong> — reset a
              failed step back to pending for another attempt
            </li>
            <li>
              <strong className="text-foreground">Reset Workflow</strong>{" "}
              — reset all steps back to pending and start over
            </li>
            <li>
              <strong className="text-foreground">Remove Workflow</strong>{" "}
              — delete the workflow, including any earlier runs, and all their steps entirely
            </li>
            <li>
              <strong className="text-foreground">Complete or Submit for Approval</strong>{" "}
              — in a step&apos;s window, finishes the step; on a step that needs
              your OK the button reads Submit for Approval. A step can also be
              marked <strong className="text-foreground">Fail</strong> (you are
              asked to confirm), and a step waiting for you has{" "}
              <strong className="text-foreground">Approve</strong>
            </li>
            <li>
              <strong className="text-foreground">Removing a label</strong>{" "}
              that started a workflow — the app asks &quot;Remove label with
              active workflow?&quot; and lets you{" "}
              <strong className="text-foreground">Keep workflow</strong> or{" "}
              <strong className="text-foreground">Remove workflow</strong>
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Template Edit Propagation
          </h2>
          <p className="text-muted-foreground">
            When you edit a template&apos;s steps, cards already using it
            follow the edit for the work they have not reached yet. Steps that
            are done, being worked on, waiting for approval, failed or skipped
            are never changed. Waiting steps get the new wording and settings;
            a step is recognised by its name, or by its place if you renamed
            it. Steps you add are added to the part of the card still to come,
            and steps you remove are taken out of it, unless someone has
            commented on that step or saved work on it. A step you add before
            work a card has already done is not added to that card. A card that
            has not started at all is simply switched to the new steps, which
            also drops any hand-made tweaks on it, such as a hand-picked agent
            or a flipped approval. Archived cards are left as they are. When a
            step&apos;s role changes, its agent is re-picked for the new role;
            a step whose role is unchanged keeps its agent, including a
            hand-picked one. After you save, a message says how many cards were
            updated, and warns you if a step was kept or a card was left as it
            was because it changed while saving.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Real-time Updates</h2>
          <p className="text-muted-foreground">
            Workflow step changes are synced in real time. If an agent completes
            a step or a reviewer approves one, you&apos;ll see the status
            update immediately in the task detail dialog without refreshing.
            Progress bars, status badges, and step outputs all update live.
          </p>
        </section>
      </div>

    </div>
  );
}
