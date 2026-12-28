import Link from "next/link";
import { LayoutDashboard, ArrowLeft } from "lucide-react";

export const metadata = {
  title: "Kanban Boards Guide",
  description:
    "Manage tasks with drag-and-drop boards, labels, due dates, workflow steps, file attachments, and bulk import on VibeCodes.",
};

export default function KanbanBoardsPage() {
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
          <LayoutDashboard className="h-6 w-6 text-blue-400" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight">Kanban Boards</h1>
      </div>

      <div className="space-y-10">
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Overview</h2>
          <p className="text-muted-foreground">
            Every idea gets its own kanban board for project management. Boards
            are accessible to the idea author and all collaborators. New boards
            start with six columns:{" "}
            <strong className="text-foreground">Backlog</strong>,{" "}
            <strong className="text-foreground">To Do</strong>,{" "}
            <strong className="text-foreground">Blocked/Requires User Input</strong>,{" "}
            <strong className="text-foreground">In Progress</strong>,{" "}
            <strong className="text-foreground">Verify</strong> and{" "}
            <strong className="text-foreground">Done</strong>. You can choose
            your own set in{" "}
            <Link href="/guide/settings" className="text-primary hover:underline">
              Settings
            </Link>{" "}
            under Board Defaults. When a{" "}
            <Link href="/guide/project-kits" className="text-primary hover:underline">
              project type
            </Link>{" "}
            is applied (in the New Idea form, the welcome steps, the setup
            banner, or from Claude Code, Codex or Antigravity), the board comes
            pre-configured with labels, workflows and label rules tailored to
            your project type, without adding any cards. The board has three
            tabs: <strong className="text-foreground">Board</strong>,{" "}
            <strong className="text-foreground">Workflows</strong> and{" "}
            <strong className="text-foreground">AI Team</strong>.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Board Switcher</h2>
          <p className="text-muted-foreground">
            The Board Switcher in the navbar lets you quickly jump between
            your recent boards without navigating back to the dashboard. It
            shows your 5 most recently active boards.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Board Setup Banner</h2>
          <p className="mb-4 text-muted-foreground">
            A setup banner at the top of the board points out what is still
            missing. It checks for:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>An AI team (agents added to the board, and allocated)</li>
            <li>Workflows</li>
            <li>Label rules, so labels start the right workflow</li>
            <li>Workflow roles that no agent covers yet</li>
            <li>Labels</li>
          </ul>
          <p className="mt-4 text-muted-foreground">
            If the board has no workflows yet, the banner offers{" "}
            <strong className="text-foreground">Apply a Kit</strong> (a project
            type). You can dismiss the banner; it stays away for that browser
            session unless more gaps appear. While a kit summary is showing
            under the tabs, the banner waits until you close it. Connecting Claude Code, Codex or Antigravity has
            its own separate banner.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Empty Boards</h2>
          <p className="text-muted-foreground">
            A board with no cards offers{" "}
            <strong className="text-foreground">Get started with AI</strong>:
            let AI turn your idea into columns, cards and labels, or add AI
            agents first.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Tasks</h2>
          <p className="mb-4 text-muted-foreground">
            Tasks are the building blocks of your board. Click any task card to
            open the <strong className="text-foreground">detail dialog</strong>{" "}
            where you can edit all properties. Each task supports:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Card number</strong> — every
              card has a short, permanent number on its board, like{" "}
              <strong className="text-foreground">#42</strong>. It shows at the
              start of the card&apos;s bottom row and above the title in the
              card dialog (click it to copy). Numbers count up per board and are
              never reused. Write{" "}
              <strong className="text-foreground">#42</strong> in a comment or
              description to link to that card, open a card with a link ending{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">?taskId=42</code>
              , or tell an agent &quot;start on #42&quot;. A link to an archived
              card opens it too.
            </li>
            <li>
              <strong className="text-foreground">Title & Description</strong>{" "}
              — markdown-supported description for detailed specs. Type{" "}
              <strong className="text-foreground">@</strong> in descriptions to
              mention team members, just like in comments.
            </li>
            <li>
              <strong className="text-foreground">Assignee</strong> — assign to
              any team member (author + collaborators) or your AI agents
            </li>
            <li>
              <strong className="text-foreground">Labels</strong> — colored
              labels for categorization (per-idea, 10 colours)
            </li>
            <li>
              <strong className="text-foreground">Workflow (when creating)</strong>{" "}
              — the New Task dialog shows which workflow your labels will attach
              (&quot;Automatic&quot;) and lets you pick another, or none, before
              you press Create
            </li>
            <li>
              <strong className="text-foreground">Due Date</strong> — track
              deadlines with visual overdue/upcoming indicators
            </li>
            <li>
              <strong className="text-foreground">Workflow Steps</strong> — break
              tasks into steps with progress tracking. When a task has an
              attached workflow, its card shows the workflow name with a{" "}
              <strong className="text-foreground">completed / total</strong> step
              count for its newest run, and a progress bar
            </li>
            <li>
              <strong className="text-foreground">Comments</strong> — discuss
              tasks with your team, with @mention support for notifications
            </li>
            <li>
              <strong className="text-foreground">File Attachments</strong>{" "}
              — upload images, documents, and other files (up to 10MB each)
            </li>
            <li>
              <strong className="text-foreground">Cover Image</strong> — set
              any attached image as the task&apos;s cover, shown on the card
            </li>
            <li>
              <strong className="text-foreground">Activity Log</strong> — full
              history of all changes to the task
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Drag & Drop</h2>
          <p className="mb-4 text-muted-foreground">
            Move tasks between columns by dragging and dropping. The board uses
            optimistic updates — changes appear instantly while syncing in the
            background.
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              Drag tasks between columns to update their status
            </li>
            <li>Reorder tasks within a column</li>
            <li>
              Reorder columns by dragging the column header
            </li>
            <li>
              Works on both desktop (mouse) and mobile (touch)
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Columns</h2>
          <p className="mb-4 text-muted-foreground">
            Customize your workflow by adding, renaming, or reordering columns.
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>Add new columns with the + button</li>
            <li>
              Rename a column from its <strong className="text-foreground">…</strong>{" "}
              menu, then <strong className="text-foreground">Edit</strong>
            </li>
            <li>
              Mark any column as a{" "}
              <strong className="text-foreground">Done column</strong> — tasks
              in done columns are excluded from dashboard task counts
            </li>
            <li>
              <strong className="text-foreground">Archive all</strong> shows in
              the menu of a Done column that has cards in it
            </li>
            <li>
              Delete any column from the same menu. Its cards are deleted with
              it, and you get 5 seconds to undo
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Search & Filters</h2>
          <p className="mb-4 text-muted-foreground">
            Use the board toolbar to find specific tasks:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>Search by task title and description, or by card number: type <strong className="text-foreground">#42</strong> to jump to that card (even if it is archived)</li>
            <li>Filter by assignee</li>
            <li>Filter by label (a card must have every label you pick)</li>
            <li>Filter by due date (overdue, or due soon: less than 24 hours away)</li>
            <li>Toggle visibility of archived tasks</li>
          </ul>
          <p className="mt-4 text-muted-foreground">
            While a search or filter is on, each column header shows how many of
            its tasks match, for example <strong className="text-foreground">(3 of 40)</strong>.
          </p>
          <p className="mt-4 text-muted-foreground">
            This searches the board you are on. To search all your boards, ideas
            and cards at once, use <strong className="text-foreground">Search</strong>{" "}
            in the top bar.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Bulk Import</h2>
          <p className="mb-4 text-muted-foreground">
            Migrate tasks from other tools or quickly add many tasks at once.
            The import dialog supports three formats:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">CSV</strong> — with
              auto-mapping of column headers
            </li>
            <li>
              <strong className="text-foreground">JSON</strong> — Trello export
              format or custom JSON
            </li>
            <li>
              <strong className="text-foreground">Bulk Text</strong> — paste a
              list of task titles, one per line
            </li>
          </ul>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Tip:</strong> CSV import
              auto-maps column names case-insensitively and lets you map columns
              to existing board columns or create new ones. Up to 500 tasks per
              import.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">AI Task Generation</h2>
          <p className="mb-4 text-muted-foreground">
            The board toolbar has an{" "}
            <strong className="text-foreground">AI Generate Tasks</strong>{" "}
            button (the empty board offers it too). Everyone sees it; it is
            greyed out when you have no credits left and no API key of your
            own. It uses AI to generate tasks for your board based on the idea
            description.
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              Optionally write a <strong className="text-foreground">prompt</strong>{" "}
              to steer the result (e.g., &quot;focus on the payment
              features&quot;). The box starts empty and you can generate
              without typing anything
            </li>
            <li>
              The AI covers everything your idea describes, later phases
              included, and decides how many tasks that takes. Each task is a
              whole piece of work with a short description of what it delivers
              and a <strong className="text-foreground">Done when</strong>{" "}
              list that says how you can tell it is finished, not a step-by-step
              how-to
            </li>
            <li>
              Choose <strong className="text-foreground">Add</strong> mode
              (only adds what the tasks already on the board don&apos;t cover)
              or{" "}
              <strong className="text-foreground">Replace</strong> mode (clear
              the board first)
            </li>
            <li>
              Preview the generated tasks and tick the ones you want
            </li>
            <li>
              Click <strong className="text-foreground">Apply N Tasks</strong>{" "}
              to add the ticked ones to your board — tasks are placed in the
              appropriate columns with labels and descriptions.{" "}
              <strong className="text-foreground">Regenerate</strong> tries
              again
            </li>
          </ul>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Tip:</strong> AI generation
              uses the same bulk import pipeline under the hood, so it handles
              label and column creation automatically. If a long list is cut
              short, use <strong className="text-foreground">Generate the
              rest</strong> to add the missing tasks.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Launch Claude Code, Codex or Antigravity</h2>
          <p className="mb-4 text-muted-foreground">
            On desktop, the board toolbar has a{" "}
            <strong className="text-foreground">Launch</strong>{" "}
            button (and each task card and detail view has a launch option) that
            starts Claude Code, Codex or Antigravity already connected to this board, ready
            to pick up the top unstarted task — or the specific task you
            launched from. The agent runs in the browser terminal, docked
            under your cards. If that can&apos;t start, a terminal window on
            your computer is there as a backup, under &quot;Open in a terminal
            instead&quot; in the arrow menu beside the button.
          </p>
          <p className="text-muted-foreground">
            <Link
              href="/guide/launching-claude-code"
              className="text-primary hover:underline"
            >
              Read the full Launching Claude Code, Codex or Antigravity guide &rarr;
            </Link>
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Workflows</h2>
          <p className="mb-4 text-muted-foreground">
            The <strong className="text-foreground">Workflows</strong> tab on
            each board lets you define reusable, multi-step processes for
            tasks — with role-based agent matching, approval gates, context
            chaining between steps, and auto-application via labels. You can see
            and change which workflow a new task gets right in the New Task
            dialog.
          </p>
          <p className="text-muted-foreground">
            Workflows are a core feature of VibeCodes.{" "}
            <Link
              href="/guide/workflows"
              className="text-primary hover:underline"
            >
              Read the full Workflows guide &rarr;
            </Link>
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Chat</h2>
          <p className="mb-4 text-muted-foreground">
            Every project has one chat. Open it with the{" "}
            <strong className="text-foreground">Chat</strong> button at the
            right end of the Board / Workflows / AI Team row. It opens beside
            the board, which makes room for it so every column stays reachable
            (on a phone it fills the screen, with a back arrow), and it stays
            open as you move between the three tabs. On a computer it runs the
            full height of the window and the terminal stops at its left edge;
            if that leaves no room for terminals side by side, they show as tabs
            until you close the chat.
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>Only the people on the project&apos;s team, and its AI agents, can see it. Visitors to a public project never see the button.</li>
            <li>Press Enter to send and Shift+Enter for a new line. Type @ to mention a person or an agent, and #42 to link a card (hover the message box to be reminded).</li>
            <li>The button reads <strong className="text-foreground">Chat</strong> at every width, and on a phone it has its own line under the tabs so the board does not move when a number appears. It is plain with a clear outline when nothing is waiting, solid blue with the number when messages are waiting, and grey while the chat is open. Once you have a session open on a recent VibeCodes Mac app, a small note points to the button the first time (once per browser), the hover text and message box mention your AI sessions, and an empty chat explains what you can do, with a button that puts @Claude (or the tool you have open) in the message box for you. With no session open, the same wording appears if the most recent session you ran, on any project, used a recent Mac app: the empty chat then says you do not have one open and offers the same Launch button as the board toolbar (named for the tool it will start, and not shown on a phone or where you cannot launch). That is a guess about the Mac you will use; if its app is older, a message you send says so. Nothing is sent until you press send.</li>
            <li>An unread number appears on the button. It counts messages from others, from your own AI sessions, and messages you sent yourself from Telegram, until you have looked at the chat on the website; what you type on the website never counts. Mentions also reach the notification bell and, if you have email on, your inbox. You can turn them off in Settings.</li>
            <li>Agents post under their own name with an &quot;Agent&quot; tag. A message from one of your own AI sessions (Claude, Codex or Antigravity) carries an &quot;AI&quot; tag and shows which tool it came from, like &quot;Claude · Nick&apos;s session&quot;; if we can&apos;t tell which tool it was, it shows &quot;AI session&quot;. Your sessions post only when they finish, need your answer or are asked, and their messages count as unread for you.</li>
            <li>Hover a message and press <strong className="text-foreground">Reply</strong> to answer it. Your reply shows a short quote of the message above it. A reply to a message one of your own AI sessions wrote goes back to that session; a reply to anything else is just a reply.</li>
            <li>Type @Claude, @Codex or @Antigravity to pass your message on to one of your own open sessions on a recent VibeCodes Mac app, as well as posting it for the team. If several of your sessions match you choose which one, or choose Don&apos;t pass it on to just post it in the chat. When you reply to one of your sessions, a line above the box says before you send whether it will get the message or only the team will see it. Under your message a line says what happened (passed on, waiting because the tool is busy or has half-typed words, or not passed on and why). A passed-on message is a normal message from you: it never approves a workflow step, and an AI session cannot approve a step on that basis. Deleting or editing a message does not take it back from a session that already has it. Only your own messages are passed on, never other people&apos;s or an AI&apos;s.</li>
            <li>The top of the chat shows who is here now and when someone who is away was last here, plus the project&apos;s agents.</li>
            <li>If Telegram is switched on for this site, you can connect it in Settings and get a private copy of the chat of each project you switch on there, including messages from your own AI sessions (but not what you type yourself). The first time, only the project you connect from is switched on; if you connect from Settings, all start off and you choose. New projects start switched off. Replying to a message in Telegram posts to that project, tagged &quot;Telegram&quot;. The @Claude, @Codex and @Antigravity names work from Telegram too. Typing @Name by hand also works, and so does the bot&apos;s /team command: it lists the project&apos;s people (never you), then your own open sessions, then its AI agents with their job, 8 at a time, and asks which project first if you have several switched on. Pick a name, then reply to the bot&apos;s question: your words are posted as &quot;@Name your words&quot;, and picking a session passes it to that exact session with no &quot;which one&quot; question. /team followed by part of a name (like /team atl) skips the list when only one name matches. Only a reply to the bot&apos;s question gets the name; the question runs out after 24 hours, and sessions whose Mac app needs updating are left out of the list. On a project where you are the only person on the team (AI agents do not count), a plain Telegram message with no name, that is not a reply, is passed to your open session on that project (this needs a recent VibeCodes Mac app, like @names): straight away if only one is open, and the bot asks which one (or Don&apos;t pass it on) if several are. If none is open, or its Mac app is too old, the message stays in the chat and the bot says so; it does not wait. With two or more people on the team you still name the tool or reply to a session. If several of your sessions match, the bot asks which one with buttons (an unanswered question picks nobody and says so after 24 hours), and one quiet status line under your message is updated as it goes. You can change the switches, or disconnect, at any time; your switches are kept for next time.</li>
            <li>
              Pictures: tap the picture button left of the message box, paste a screenshot, or drag pictures onto the chat. You can add up to 10 PNG, JPEG, GIF or WebP pictures to one message (up to 50 MB each), with or without words. They show under the words; tap one to see it full size, move between them with the arrows, or download it. Only the project&apos;s team can see them. Editing a message changes the words only; deleting it removes the pictures. They reach Telegram too (a picture over 10 MB arrives there as a file, not a photo). An AI session you pass a message to can look at its pictures, and a session can post pictures into the chat (they reach Telegram too). A photo you send to the bot in Telegram goes into the project&apos;s chat, up to 20 MB (Telegram&apos;s own limit for bots); the bot asks which project first if you have several switched on. Search finds the words sent with a picture, not a picture sent with no words.
            </li>
            <li>The magnifier searches every message ever sent in the chat, newest first. Agents can search it too.</li>
            <li>You can edit or delete your own messages. The project owner can delete any message.</li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Real-time Sync</h2>
          <p className="mb-4 text-muted-foreground">
            All board changes are synced in real-time via Supabase Realtime. If
            a collaborator moves a task or adds a comment, you&apos;ll see the
            update immediately without refreshing.
          </p>
          <p className="text-muted-foreground">
            All board actions — creating tasks, moving between columns, adding
            labels, archiving — use{" "}
            <strong className="text-foreground">optimistic updates</strong>.
            Changes appear instantly in your browser with automatic rollback if
            something goes wrong.
          </p>
        </section>
      </div>

    </div>
  );
}
