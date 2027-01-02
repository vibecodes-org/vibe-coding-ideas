import Link from "next/link";
import { SquareTerminal, ArrowLeft } from "lucide-react";

export const metadata = {
  title: "Launching Claude Code, Codex or Antigravity Guide",
  description:
    "Start Claude Code, Codex or Antigravity already wired to your board with one click — deep-link launch, project folder setup, copy-command fallback, and more on VibeCodes.",
};

export default function LaunchingClaudeCodePage() {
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
          <SquareTerminal className="h-6 w-6 text-emerald-400" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight">
          Launching Claude Code, Codex or Antigravity
        </h1>
      </div>

      <div className="space-y-10">
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Overview</h2>
          <p className="mb-4 text-muted-foreground">
            <strong className="text-foreground">Launch</strong> is a
            one-click way to start your coding agent already wired to a
            board. The primary button in the board toolbar always follows
            your <strong className="text-foreground">remembered agent</strong>{" "}
            — it reads{" "}
            <strong className="text-foreground">&quot;Launch Claude Code&quot;</strong>{" "}
            or <strong className="text-foreground">&quot;Launch Codex&quot;</strong>,
            whichever you last picked (new accounts default to Claude Code). On
            a Mac or Windows PC it opens the{" "}
            <strong className="text-foreground">browser terminal</strong> docked
            on the board, running that agent; anywhere else it opens a Terminal
            window on your computer (Claude Code through a{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              claude-cli://
            </code>{" "}
            deep link, Codex through the VibeCodes helper). Either way it
            connects the VibeCodes MCP server and offers you the next task on
            the board.
          </p>
          <p className="text-muted-foreground">
            Instead of copying commands and explaining context by hand, one
            click hands your agent everything it needs: which project to
            open, how to connect, and what&apos;s waiting on your board.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Where You Can Launch From</h2>
          <p className="mb-4 text-muted-foreground">
            There are several entry points throughout the app — wherever you
            are, launching Claude Code, Codex or Antigravity is close at hand:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Board toolbar</strong> — a
              split button: &quot;Launch &lt;your agent&gt;&quot; plus a
              chevron (labelled{" "}
              <strong className="text-foreground">&quot;More ways to launch&quot;</strong>
              ) that opens the launch menu. Hover the button to see where it
              will open
            </li>
            <li>
              <strong className="text-foreground">Task card menu</strong> (the{" "}
              <strong className="text-foreground">...</strong> on a card) —
              on a Mac or Windows PC, a{" "}
              <strong className="text-foreground">&quot;Launch in browser terminal&quot;</strong>{" "}
              heading with three choices under it:{" "}
              <strong className="text-foreground">&quot;Claude Code&quot;</strong>,{" "}
              <strong className="text-foreground">&quot;Codex&quot;</strong>{" "}
              and{" "}
              <strong className="text-foreground">&quot;Antigravity&quot;</strong>,
              then one tucked-away{" "}
              <strong className="text-foreground">&quot;Open in a terminal instead&quot;</strong>{" "}
              item that opens a short list (Claude Code, and Codex on a Mac) for a Terminal window.
              On other devices the card menu keeps its five choices:{" "}
              <strong className="text-foreground">&quot;Launch in Claude Code&quot;</strong>,{" "}
              <strong className="text-foreground">&quot;Launch in browser terminal&quot;</strong>,{" "}
              <strong className="text-foreground">&quot;Launch in Codex&quot;</strong>,{" "}
              <strong className="text-foreground">&quot;Launch Codex in browser terminal&quot;</strong>{" "}
              and{" "}
              <strong className="text-foreground">&quot;Launch Antigravity in browser terminal&quot;</strong>.
            </li>
            <li>
              <strong className="text-foreground">Task detail header</strong> — a
              terminal icon. On a Mac or Windows PC it is labelled{" "}
              <strong className="text-foreground">&quot;Launch in browser terminal&quot;</strong>{" "}
              and opens the browser terminal for that task (the task window
              closes so the terminal is visible); otherwise it is labelled{" "}
              <strong className="text-foreground">&quot;Launch in Claude Code&quot;</strong>{" "}
              and opens a Terminal window
            </li>
            <li>
              <strong className="text-foreground">MCP connection banner</strong>
            </li>
            <li>
              <strong className="text-foreground">Dashboard setup checklist</strong>
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">When the browser terminal can&apos;t start</h2>
          <p className="text-muted-foreground">
            If the helper isn&apos;t installed, isn&apos;t answering or is out of
            date, or the secure link can&apos;t come up, the terminal panel shows
            an{" "}
            <strong className="text-foreground">&quot;Open Claude Code in a terminal instead&quot;</strong>{" "}
            button. It opens Claude Code in a Terminal window for the same card
            and project folder, and it works without the helper. The failed tab
            stays put, so you can still hit Retry.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">The Launch Options Dropdown</h2>
          <p className="mb-4 text-muted-foreground">
            The chevron next to the launch button opens a menu with three
            agent groups (Claude Code, Codex and Antigravity) — your remembered agent&apos;s group listed first
            with a <strong className="text-foreground">&quot;Your default&quot;</strong>{" "}
            tag on its heading, then the other two agents&apos; groups. Each group
            has one <strong className="text-foreground">&quot;In the browser&quot;</strong>{" "}
            item on a Mac or Windows PC. Terminal windows are a backup, tucked
            into a single{" "}
            <strong className="text-foreground">&quot;Open in a terminal instead&quot;</strong>{" "}
            item further down: it opens a short list with Claude Code (a Terminal
            window that works even when the helper is down) and, on a Mac, Codex
            (which still needs the helper). On other devices each group keeps
            an <strong className="text-foreground">&quot;In a terminal window&quot;</strong>{" "}
            item, listed first. Codex&apos;s terminal window
            is not offered on Windows yet. Each item launches exactly
            the agent and destination it names and never changes your default.
            The rest of the menu:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">
                &quot;Default agent: X · Switch to Y&quot;
              </strong>{" "}
              — a footer line under the three groups, with a &quot;Switch to&quot;
              link for each of the other two agents. A &quot;Switch to&quot;
              link only updates which agent the button remembers; it never
              starts a session.
            </li>
            <li>
              <strong className="text-foreground">&quot;This machine — &lt;name&gt;&quot;</strong>{" "}
              — a line showing this computer&apos;s name and the folder saved
              for it, when one is set
            </li>
            <li>
              <strong className="text-foreground">&quot;Start a new project…&quot;</strong>
            </li>
            <li>
              <strong className="text-foreground">&quot;Copy launch command&quot;</strong>{" "}
              — copies the command for your remembered agent (shown on the
              item&apos;s sub-line). Copying can fail (the browser may refuse
              it); if so you&apos;ll see an error message, so try again or
              select the command by hand
            </li>
            <li>
              <strong className="text-foreground">&quot;Set exact folder (advanced)…&quot;</strong>
            </li>
            <li>
              <strong className="text-foreground">&quot;Install guide&quot;</strong>{" "}
              — links to{" "}
              <a
                href="https://code.claude.com/docs/en/setup"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                code.claude.com/docs/en/setup
              </a>{" "}
              for Claude Code, or{" "}
              <a
                href="https://learn.chatgpt.com/docs/codex/cli"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                learn.chatgpt.com/docs/codex/cli
              </a>{" "}
              for Codex, or{" "}
              <a
                href="https://antigravity.google/docs/cli"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                antigravity.google/docs/cli
              </a>{" "}
              for Antigravity — whichever is your remembered agent
            </li>
          </ul>
          <p className="mt-4 text-muted-foreground">
            <strong className="text-foreground">The &quot;Set up&quot; panel</strong>{" "}
            is not a menu item. It appears inside the terminal itself when
            Claude Code, Codex or Antigravity isn&apos;t on your Mac and your helper is up
            to date: the tab offers to install it for you. It runs the
            maker&apos;s own installer in the tab so you can watch, then helps
            you sign in, then starts it. Nothing runs until you click. If
            you&apos;d rather do it yourself, it shows the one command to paste
            into Terminal. On a Windows PC this is coming next: for now the tab
            asks you to install it using the maker&apos;s own instructions,
            then click Start again.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Launching Codex</h2>
          <p className="mb-4 text-muted-foreground">
            Codex normally opens in the browser terminal. A Terminal window on
            your Mac is a backup, under{" "}
            <strong className="text-foreground">&quot;Open in a terminal instead&quot;</strong>;
            it goes through the VibeCodes helper, the same helper the in-browser
            terminal uses. On a Windows PC, Codex runs in the browser terminal
            for now; the Terminal window is coming next.
            It needs:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>The VibeCodes helper installed and reasonably up to date</li>
            <li>The Codex CLI installed and signed in with your own ChatGPT account</li>
            <li>
              A real, existing project folder — unlike Claude Code, Codex
              can&apos;t create one for you on the fly. If none is recorded
              yet, launching Codex opens the folder dialog first and
              continues the launch as soon as you save one.
            </li>
          </ul>
          <p className="mt-4 text-muted-foreground">
            A Codex session gets the same extras as a Claude Code one in the
            browser terminal: its{" "}
            <strong className="text-foreground">own copy of the files</strong>{" "}
            when another session is already working in the project,{" "}
            <strong className="text-foreground">auto mode</strong> (
            <strong className="text-foreground">Start in auto mode</strong> in
            Settings; a second Codex check approves or refuses anything beyond
            editing the project&apos;s files, and you can change it in a
            running session with{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">/permissions</code>
            ) and{" "}
            <strong className="text-foreground">Remote Control</strong> (below).
            A Terminal window launch has none of these. On a Windows PC, Codex
            has no Remote Control yet.
          </p>
          <p className="mb-4 text-muted-foreground">
            On a Mac, when a Codex session started from VibeCodes ends, its
            conversations leave Codex&apos;s own resume list, and reopening the
            session from VibeCodes brings them back.
          </p>
          <h3 className="mb-3 mt-6 text-lg font-medium">Codex on your phone</h3>
          <p className="mb-4 text-muted-foreground">
            Turn on{" "}
            <strong className="text-foreground">Start with Remote Control on</strong>{" "}
            in Settings and every Codex session you start on that Mac joins one
            shared connection. You link your phone once: the first session
            shows a code, and you open ChatGPT on your phone, choose Codex, add
            a computer and enter it. After that each session just appears
            there, with its own model, settings and messages.
          </p>
          <p className="text-muted-foreground">
            When you stop a session its work stops too, and its conversation
            goes into Codex&apos;s archive, where it can&apos;t be messaged.
            Reopen it from VibeCodes to carry on. While another Codex session
            is running, a phone linked to your Mac may still be able to read
            it or take it back out of the archive. Remote Control
            needs Codex signed in with your ChatGPT account. If it can&apos;t be
            turned on, the session starts without it and says so.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Launching Antigravity</h2>
          <p className="mb-4 text-muted-foreground">
            Antigravity is Google&apos;s coding agent. It runs in the in-app
            browser terminal on your Mac through the VibeCodes helper, and you
            choose it from a card&apos;s{" "}
            <strong className="text-foreground">&quot;Launch in browser terminal&quot;</strong>{" "}
            list (pick <strong className="text-foreground">Antigravity</strong>) or the same Claude Code / Codex / Antigravity picker. It
            needs:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>The VibeCodes helper installed and reasonably up to date</li>
            <li>
              The Antigravity command line tool (<code className="rounded bg-muted px-1.5 py-0.5 text-xs">agy</code>)
              installed and signed in with your own Google account. The
              &quot;Set up&quot; panel can install it for you with the line from{" "}
              <a
                href="https://antigravity.google/docs/cli"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                antigravity.google/docs/cli
              </a>
              .
            </li>
            <li>
              A one-time sign-in to the VibeCodes board the first time it
              connects. The first session asks you to approve it in your
              browser; after that it stays connected.
            </li>
          </ul>
          <p className="mt-4 text-muted-foreground">
            Antigravity gets the same extras as Claude Code: its{" "}
            <strong className="text-foreground">own copy of the files</strong>{" "}
            when another session is already working in the project,{" "}
            <strong className="text-foreground">auto mode</strong> (it approves
            routine edits and commands itself and still asks before anything it
            can&apos;t undo),{" "}
            <strong className="text-foreground">Remote Control</strong> (it
            shows its own link in the terminal; in a session that starts on a
            task, VibeCodes types{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">/remote-control</code>{" "}
            for you once the task is under way, never over something you are
            typing), a{" "}
            <strong className="text-foreground">starting model and effort</strong>{" "}
            and its own{" "}
            <strong className="text-foreground">model for each workflow tier</strong>{" "}
            (both under Settings → Model Tiers → Antigravity).
          </p>
          <p className="mt-4 text-muted-foreground">
            What is still different: it has no Terminal window launch and no
            memory-limit setting. Effort runs from Low to X-High. Tiers use the
            Gemini models only, so a session started on a Claude model runs its
            steps on that Claude model, and the card says so. Choosing a model
            for each step needs a personal Google account, according to
            Antigravity&apos;s own notes, and a helper&apos;s permission
            request disappears after 60 seconds. VibeCodes keeps
            Antigravity&apos;s paid credits switched off for these sessions.
            Its steps show token counts but no money, because the price list
            has no Antigravity models yet.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Running It In The Browser — Multiple Sessions at Once
          </h2>
          <p className="mb-4 text-muted-foreground">
            On a Mac or Windows PC, the main{" "}
            <strong className="text-foreground">&quot;Launch Claude Code&quot;</strong>{" "}
            button does this by default; you can also pick{" "}
            <strong className="text-foreground">
              &quot;In the browser&quot;
            </strong>{" "}
            from the launch menu. It opens a live terminal
            docked to the bottom of the board, mirroring Claude Code, Codex or Antigravity
            running on your own machine through the VibeCodes helper. Your code
            and files stay on your computer. When you use the browser terminal,
            what it shows travels through VibeCodes to reach your browser. With
            an up-to-date helper it&apos;s encrypted end to end, so VibeCodes
            can&apos;t read it. If a session isn&apos;t, it shows a
            &quot;Not encrypted end-to-end&quot; label.
          </p>
          <p className="mb-4 text-muted-foreground">
            You&apos;re not limited to one session at a time. You can run
            several sessions concurrently — any mix of terminal windows and
            in-browser tabs — each working on its own task:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Tabs in the dock</strong> —
              every launch (toolbar, task card, or the dock&apos;s{" "}
              <strong className="text-foreground">&quot;+&quot;</strong>)
              opens a new tab rather than replacing what&apos;s already
              running. The dock shows how many in-browser sessions you can
              have running at once. If you&apos;re at that limit, the screen
              lists every session that is running, grouped by board, with
              Reconnect and End buttons so you can free a slot there and then
              press Try again.
            </li>
            <li>
              <strong className="text-foreground">
                Sessions running out of view
              </strong>{" "}
              — reloading the browser tab brings back every session that was
              open in it. If you close the tab instead, its sessions keep
              running. The terminal bar then shows an amber note such as
              &quot;2 more running here, not in this window&quot;. Press it to
              see those sessions and bring each one back as a tab with
              Reconnect, or stop it with End.
            </li>
            <li>
              <strong className="text-foreground">
                Automatic worktree isolation
              </strong>{" "}
              — your second and later concurrent sessions on the same repo,
              whether Claude Code, Codex or Antigravity, each get their own
              private git worktree (a full copy under{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                &lt;repo&gt;/.claude/worktrees/&lt;session-id&gt;
              </code>
              , on its own branch) so two sessions never collide editing the
              same files. Your first/only session keeps working in the repo
              folder itself, unchanged — and the folder VibeCodes remembers
              for the project is always the repo itself, never one of those
              copies. This also counts a Claude Code, Codex or Antigravity
              session you started yourself, for example in Terminal: if one is already
              working in the project folder on that Mac when VibeCodes starts
              a session, the new session gets its own copy. A session you
              start by hand after an in-app one is not moved, so start it
              with{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                claude --worktree
              </code>{" "}
              if you want it kept apart.
              <br />
              An isolated session&apos;s work stays on its own branch until
              it&apos;s brought home: when that second (isolated) session
              finishes, it merges its own work back into main itself — the
              same way it would on any other repo — rather than leaving the
              work stranded on a side branch.
              <br />
              The &quot;stay where you started, don&apos;t{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                cd
              </code>{" "}
              between them&quot; rule an isolated session follows is narrow
              on purpose: it only means don&apos;t hop between{" "}
              <em>this one repo&apos;s</em> worktree copy and its main
              checkout — that&apos;s what would corrupt the folder VibeCodes
              has recorded for the project. It&apos;s not a rule against
              leaving the folder altogether. The session is always free to{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                cd
              </code>{" "}
              into a completely different project for unrelated work, and
              once this session&apos;s changes are merged (or you&apos;re
              simply done with it), the worktree has done its job — there is
              nothing left to protect.
            </li>
            <li>
              <strong className="text-foreground">Copies are tidied away</strong>{" "}
              — when a session ends, its copy is removed straight away if
              nothing in it could be lost. Anything not yet saved to GitHub is
              kept, and so is a copy with a program still running in it or
              with a file that exists only there, such as your own settings
              file. A session that is still running, or has only lost its
              connection, hasn&apos;t ended. Copies made by Claude Code&apos;s
              helpers are cleared the same way once their session has ended.
              Reopen a session whose copy was removed and the copy is set up
              again, though installed packages may need installing again.
              Copies you made yourself are never touched, and on a Windows PC
              copies aren&apos;t tidied away yet.
            </li>
            <li>
              <strong className="text-foreground">My sessions</strong> — the
              dock&apos;s{" "}
              <strong className="text-foreground">&quot;My sessions&quot;</strong>{" "}
              button lists every session running across all your ideas, with
              a one-click <strong className="text-foreground">End</strong> per
              session and an{" "}
              <strong className="text-foreground">&quot;End all sessions&quot;</strong>{" "}
              panic button for when you just want everything stopped.
            </li>
            <li>
              <strong className="text-foreground">Up to 10 sessions</strong>{" "}
              can run at once. Two or three can be shown{" "}
              <strong className="text-foreground">side by side</strong> in the
              dock (on a screen wide enough), and in the session list you can{" "}
              <strong className="text-foreground">rename</strong> a session or
              end it
            </li>
            <li>
              <strong className="text-foreground">Names</strong> — a session
              opened from a card takes the card&apos;s title. Any other
              session names itself after what you ask it to do, and the name
              follows when you move on to a different job. A quick question
              usually leaves it alone. You can also tell it to change the name
              (&quot;rename this session to Holiday menu&quot;). Until it has
              a name, the tab shows when it was opened, like &quot;Session ·
              14:32&quot;. A name you type always wins; clear it and the
              automatic one comes back. Automatic names need an up-to-date
              VibeCodes Mac app
            </li>
            <li>
              <strong className="text-foreground">Read-only</strong> — each
              session has a Read-only switch. With it on you can watch the
              session live while your keystrokes are ignored
            </li>
            <li>
              <strong className="text-foreground">Helper row</strong> — under
              the session list, a row shows whether the VibeCodes helper is
              running, its version and your computer&apos;s name. From there
              you can stop it, and when an update is available an{" "}
              <strong className="text-foreground">Update now</strong> button
              installs it (about a minute; your files are untouched)
            </li>
            <li>
              <strong className="text-foreground">First time on a computer</strong>{" "}
              — the dock shows a one-time install panel for the helper (about a
              minute). On a device that can&apos;t run the browser terminal
              (it works on desktop Mac and Windows for now), the panel says so
              and points you to the terminal-window launch instead
            </li>
            <li>
              <strong className="text-foreground">Pop-out</strong> — any
              in-browser session can be popped into its own browser window
              (the tab&apos;s{" "}
              <strong className="text-foreground">&quot;Pop out&quot;</strong>{" "}
              button). It&apos;s the exact same session, just in different
              glass: closing the popped-out window brings it back to the dock
              automatically, or use{" "}
              <strong className="text-foreground">
                &quot;Bring back to dock&quot;
              </strong>{" "}
              on the popped-out window or on the dock&apos;s tab at any time.
            </li>
          </ul>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              Each session runs a real Claude Code, Codex or Antigravity process on your computer —
              running several at once uses more of your machine&apos;s
              resources. Close sessions you&apos;re done with rather than
              leaving them running indefinitely.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">What the Launch Actually Does</h2>
          <p className="mb-4 text-muted-foreground">
            The launch generates a prompt that tells Claude Code to do four
            things, in order:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Move into the project directory</strong>
            </li>
            <li>
              <strong className="text-foreground">Connect the{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                vibecodes
              </code>{" "}
              MCP server</strong>{" "}
              via Claude Code&apos;s built-in{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">/mcp</code>{" "}
              sign-in flow — a human-in-the-loop OAuth handshake. It does{" "}
              <strong className="text-foreground">not</strong> hand-build URLs.
            </li>
            <li>
              <strong className="text-foreground">Record the project folder</strong>{" "}
              so future launches reopen it automatically (in the browser terminal the
              helper app does this itself before Claude starts)
            </li>
            <li>
              <strong className="text-foreground">Pick up board work</strong>
            </li>
          </ul>
          <p className="text-muted-foreground">
            A board launch reads the board, tells you which unstarted task is
            next up, and asks whether you want it — so you can say yes, or point
            the session at something else entirely (a bug you just spotted, work
            you left half-finished). Say yes and it moves the task to{" "}
            <strong className="text-foreground">In Progress</strong>. If the
            task has a workflow it uses{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              claim_next_step
            </code>{" "}
            (each step already records who does it, so the task isn&apos;t
            assigned to the session); otherwise it assigns the task to you. Launching from a specific task skips the question and goes
            straight to that task.
          </p>
          <p className="mt-4 text-muted-foreground">
            When a task&apos;s whole workflow is finished (not just paused for
            your approval), the session tells you so, names the next card from{" "}
            <strong className="text-foreground">To Do</strong> (then Backlog),
            and suggests starting it in a fresh session from that card&apos;s
            &quot;...&quot; menu instead of carrying on in the same growing
            conversation. It then stops and waits; say &quot;keep going
            here&quot; if you would rather stay in the same session. If you
            finish or skip the last step on the card&apos;s web page, the
            session says nothing until you talk to it, but in the browser
            terminal the bar below appears by itself in the tab that ran the
            card, if that tab is still open. Approving the last step is
            different: the session is waiting on that approval, so it is told
            to carry on, as for any other step.
          </p>
          <p className="mt-4 text-muted-foreground">
            In the browser terminal the board also puts up a bar at the
            bottom of that session&apos;s tab by itself, as soon as the
            card&apos;s last step is finished, by the session or by you on the
            web page (the session doesn&apos;t have to ask for it). The board
            remembers which tab last picked up or finished a step on each
            card, so the bar only ever goes to a tab that ran the card, never
            to someone else&apos;s session or another board: &quot;Card finished. Next up:
            &lt;card&gt;&quot; with{" "}
            <strong className="text-foreground">&quot;Not now&quot;</strong> and{" "}
            <strong className="text-foreground">&quot;Start in a new tab&quot;</strong>.
            Start in a new tab opens the next card exactly as the card&apos;s
            &quot;Launch in browser terminal&quot; choices do, with the same kind of
            agent, and the old tab&apos;s bar then offers{" "}
            <strong className="text-foreground">&quot;Close this session&quot;</strong>.
            Nothing starts until you click. &quot;Not now&quot;, or saying
            &quot;keep going here&quot;, removes the bar. On a phone the bar
            only tells you to start it from your Mac. When the card was the
            last one waiting, the bar says so and offers Dismiss and Close
            this session.
          </p>
          <p className="mt-4 text-muted-foreground">
            When a step reaches a human approval gate, the session still
            prints its short summary, and in the browser terminal a bar also
            appears under that session&apos;s tab:{" "}
            <strong className="text-foreground">&quot;Waiting for your approval&quot;</strong>{" "}
            with <strong className="text-foreground">&quot;Open to review&quot;</strong>,
            which opens the step window on the board. When you approve it on
            the web page the bar changes to{" "}
            <strong className="text-foreground">&quot;Approved&quot;</strong> with{" "}
            <strong className="text-foreground">&quot;Carry on&quot;</strong>, and
            if you send it back it shows{" "}
            <strong className="text-foreground">&quot;Sent back&quot;</strong> with{" "}
            <strong className="text-foreground">&quot;Tell it to redo&quot;</strong>.
            When you approve or send back a step yourself on the web page,
            the session carries on by itself:
            the Mac app types one fixed sentence (naming only the card
            number) as soon as the session is free, and never over a message
            you are half-way through typing. Until then the bar shows why it
            is waiting, with a{" "}
            <strong className="text-foreground">&quot;Cancel&quot;</strong>{" "}
            button; after Cancel, the{" "}
            <strong className="text-foreground">&quot;Carry on&quot;</strong> button is
            back. It works the same in a popped-out window. If someone else
            approved it, the approval is more than 48
            hours old, or your Mac app is older than 0.4.15, nothing is typed
            until you click the button yourself. A tab you are not looking at shows an amber lock{" "}
            <strong className="text-foreground">&quot;approve&quot;</strong> label, and the
            folded terminal bar shows how many tabs are waiting.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Existing Folder vs New Project</h2>
          <p className="mb-4 text-muted-foreground">
            How Claude Code chooses where to work depends on your idea:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">If the idea has a GitHub repo</strong>{" "}
              — Claude Code opens or clones that repo automatically
            </li>
            <li>
              <strong className="text-foreground">If the idea has no repo</strong>{" "}
              — use{" "}
              <strong className="text-foreground">&quot;Start a new project…&quot;</strong>
              . The dialog (titled{" "}
              <strong className="text-foreground">&quot;Start a new project&quot;</strong>)
              lets you set a{" "}
              <strong className="text-foreground">&quot;New folder name&quot;</strong>{" "}
              and pick where to{" "}
              <strong className="text-foreground">&quot;Create it inside&quot;</strong>{" "}
              (defaults to{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                ~/projects
              </code>
              ). Claude Code runs{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">git init</code>{" "}
              (or{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">git clone</code>{" "}
              if a repo exists) when it launches.
            </li>
            <li>
              <strong className="text-foreground">&quot;Set exact folder (advanced)…&quot;</strong>{" "}
              — point Claude Code at an existing absolute path
            </li>
          </ul>
          <p className="mb-4 text-muted-foreground">
            <strong className="text-foreground">In the browser terminal on a Mac</strong>,
            the VibeCodes helper sorts out the folder itself before Claude Code
            or Codex starts, and shows each step in the terminal. It uses this
            Mac&apos;s saved folder if it&apos;s really there; otherwise it looks
            for your existing copy of the board&apos;s GitHub project in your
            usual code folders; otherwise it downloads it into{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              ~/projects
            </code>
            ; and a board with no GitHub project gets a new folder there. Each
            Mac only ever uses its own saved folder. If the folder can&apos;t be
            got ready (no access to a private project, no internet, git not
            installed yet), the terminal says why and offers{" "}
            <strong className="text-foreground">&quot;Start again&quot;</strong>{" "}
            — it never starts somewhere else.
          </p>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Important:</strong> the path
              must be a fully-expanded absolute path —{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">~</code>{" "}
              and{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">$HOME</code>{" "}
              are <strong className="text-foreground">not</strong> supported.{" "}
              Tip: in your terminal,{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">cd</code>{" "}
              to the folder and run{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">pwd</code>{" "}
              — that prints the exact path to paste here.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Privacy</h2>
          <p className="mb-4 text-muted-foreground">
            Your code and files stay on your computer. When you use the
            browser terminal, what it shows travels through VibeCodes to reach
            your browser. With an up-to-date helper it&apos;s encrypted end to
            end, so VibeCodes can&apos;t read it. If a session isn&apos;t, it
            shows a &quot;Not encrypted end-to-end&quot; label.
          </p>
          <h3 className="mb-3 mt-6 text-lg font-medium">Your folder path</h3>
          <p className="mb-4 text-muted-foreground">
            The folder path you save is private to you. As the app states:
          </p>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">
                &quot;Saved to your account — follows you between browsers,
                never shown to other collaborators.&quot;
              </strong>
            </p>
          </div>
          <p className="mt-4 text-muted-foreground">
            The path is saved to your account for each computer, so the{" "}
            <strong className="text-foreground">&quot;This machine&quot;</strong>{" "}
            line in the dropdown shows the folder for the computer you are on.
          </p>
          <p className="mt-4 text-muted-foreground">
            If you choose{" "}
            <strong className="text-foreground">Create new project</strong>{" "}
            instead, the folder doesn&apos;t exist yet, so the app keeps that
            choice on this computer only and says{" "}
            <strong className="text-foreground">
              &quot;Stored on this device only&quot;
            </strong>
            . Once the folder exists and you pick it with{" "}
            <strong className="text-foreground">Use existing folder</strong>,
            it&apos;s saved to your account like any other.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Copy-Command Fallback</h2>
          <p className="mb-4 text-muted-foreground">
            Deep links are convenient but not bulletproof — the{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
              claude-cli://
            </code>{" "}
            link can be blocked by the browser, or silently ignored if the
            generated OS URL is too long.
          </p>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              When that happens, use{" "}
              <strong className="text-foreground">&quot;Copy launch command&quot;</strong>
              . It copies the full command — you&apos;ll see the toast{" "}
              <strong className="text-foreground">
                &quot;Launch command copied — paste it in your terminal&quot;
              </strong>{" "}
              — and you paste it straight into your terminal. It carries the full instructions, so
              reach for it any time the deep link doesn&apos;t open. If the
              copy itself fails, you&apos;ll see a message saying the command
              couldn&apos;t be copied.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Starting model and effort</h2>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              Choose which model a new in-browser session starts on, and how
              hard it thinks, for Claude Code, Codex and Antigravity under{" "}
              <strong className="text-foreground">Settings → Model Tiers</strong>
              , on each agent&apos;s own tab.{" "}
              <strong className="text-foreground">Default</strong> uses the
              site&apos;s choice. For Claude Code the model applies to new
              sessions and the effort to new and resumed ones; resumed sessions
              keep the model they were already on. Codex and Antigravity keep
              their model and effort together as one pair and apply them to new
              sessions; reopened ones keep the pair they were already on. If
              VibeCodes can&apos;t work out an Antigravity session&apos;s model,
              or can&apos;t confirm it is still offered, the terminal says so and
              the session opens on Antigravity&apos;s own default.
              In a Claude Code session you can change them any time by typing{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                /model
              </code>{" "}
              or{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                /effort
              </code>
              ; in Codex or Antigravity, type{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                /model
              </code>
              .
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Memory limit</h2>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              A long session slows down and costs more as its conversation grows,
              so a session tidies up its memory at a size you choose: it
              summarises the conversation so far and carries on. Pick the size
              for Claude Code and for Codex under{" "}
              <strong className="text-foreground">
                Settings → Model Tiers
              </strong>
              . <strong className="text-foreground">Default</strong> uses the
              site&apos;s choice, or the agent&apos;s own size if the site has
              none. It applies to new and resumed in-browser sessions from your
              next launch or resume, and the copied launch command carries it
              too. In a Claude Code session you can change it any time by typing{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                /autocompact
              </code>
              . Board agents tidy up at 400,000 tokens, or sooner if your memory limit is lower.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Sessions can message each other</h2>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              Sessions running on the{" "}
              <strong className="text-foreground">same Mac</strong> can send
              each other short messages. Ask one, for example, to &quot;get the
              other session to review your plan&quot;. The message appears in
              the other terminal marked with who sent it, and the reply comes
              back the same way. Two Claude Code sessions use Claude Code&apos;s
              own built-in messaging. When a Codex or Antigravity session is involved, the
              VibeCodes helper app passes the message across on your Mac: it
              stays on your Mac and is not sent through VibeCodes&apos;
              servers. On a Windows PC this is coming next.
              The same helper lets a session send a picture into the project&apos;s
              team chat (it reaches Telegram too) with one short command naming the
              picture file, without stopping to ask for permission.
            </p>
            <p className="mt-3 text-sm text-muted-foreground">
              A message from another session can ask for things, but it{" "}
              <strong className="text-foreground">cannot approve anything</strong>
              : not a &quot;run this command?&quot; question, not a workflow
              step. It is never typed into one of those questions; if the
              session is busy, or you are typing in it, the message waits and is
              handed over when the session is free. An Antigravity session gets a
              waiting message typed in as soon as it finishes its reply; one
              you have just reopened, or started without a card, gets messages
              once it has finished its first reply. The sender is always told
              plainly whether it was delivered, is waiting, or could not be
              delivered. Limits: 10 messages a minute and 60 an hour into any
              one session, 2,000 characters each, and a message still waiting
              after 30 minutes is dropped. Messages involving Codex or Antigravity need the
              latest VibeCodes helper app, and both sessions must have been
              started from the in-browser terminal.
            </p>
            <p className="mt-3 text-sm text-muted-foreground">
              When a message reaches a session whose tab you are not looking at,
              the tab shows a small blue{" "}
              <strong className="text-foreground">message</strong> label until
              you open it. With the terminal panel folded away, the bar shows a
              matching blue chip (for example &quot;1 tab has a message&quot;)
              instead. The label needs the latest VibeCodes helper app. Messages
              passed between two Claude Code sessions through Claude Code&apos;s
              own built-in messaging do not show the label, because they never
              go through the helper app.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Troubleshooting</h2>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">
                Terminal shows &quot;model not found&quot; as soon as the session starts
              </strong>{" "}
              — your starting-model setting names a model Claude Code doesn&apos;t
              recognise. Fix it in{" "}
              <strong className="text-foreground">Settings → Model Tiers</strong>{" "}
              (or ask an admin to check the platform default on the admin
              Platform tab), then start a fresh session. Resumed sessions
              aren&apos;t affected — they keep the model they were already
              running on.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Desktop Only</h2>
          <div className="mb-4 rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              The browser terminal needs a Mac or Windows PC, and the Terminal-window launch
              (Claude Code via the{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                claude-cli://
              </code>{" "}
              scheme, or Codex through the VibeCodes helper) only works on{" "}
              <strong className="text-foreground">desktop</strong>. On a phone, the
              task card menu instead shows{" "}
              <strong className="text-foreground">
                &quot;Launching runs on your Mac, so it isn&apos;t available here.&quot;
              </strong>{" "}
              plus a working{" "}
              <strong className="text-foreground">
                &quot;Copy &lt;your agent&gt; command for this task&quot;
              </strong>{" "}
              item — it copies the command to paste into Terminal on your
              Mac, without launching anything from the phone itself.
            </p>
          </div>
          <p className="text-muted-foreground">
            You need Claude Code (or Codex or Antigravity) installed first. See the{" "}
            <Link
              href="/guide/mcp-integration"
              className="text-primary hover:underline"
            >
              MCP Integration guide
            </Link>{" "}
            for install and connection details.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Related Guides</h2>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              To understand the underlying MCP connection that the launch sets
              up, read the{" "}
              <Link
                href="/guide/mcp-integration"
                className="text-primary hover:underline"
              >
                MCP Integration guide &rarr;
              </Link>{" "}
              And to learn what happens when the picked-up task has a workflow,
              see the{" "}
              <Link
                href="/guide/workflows"
                className="text-primary hover:underline"
              >
                Workflows guide &rarr;
              </Link>
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
