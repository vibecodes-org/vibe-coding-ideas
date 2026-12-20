import Link from "next/link";
import { Users, ArrowLeft } from "lucide-react";

export const metadata = {
  title: "Collaboration Guide",
  description:
    "Join projects, add collaborators, manage teams, and stay updated with notifications on VibeCodes.",
};

export default function CollaborationPage() {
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
          <Users className="h-6 w-6 text-blue-400" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight">Collaboration</h1>
      </div>

      <div className="space-y-10">
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Joining a Project</h2>
          <p className="mb-4 text-muted-foreground">
            On any public idea, click the{" "}
            <strong className="text-foreground">I want to build this</strong>{" "}
            button to <strong className="text-foreground">request</strong> to
            join. This doesn&apos;t add you immediately — it sends a request the
            idea author can <strong className="text-foreground">accept</strong>{" "}
            or <strong className="text-foreground">decline</strong>. While
            it&apos;s pending, the button shows{" "}
            <strong className="text-foreground">Requested</strong>; click it
            again to withdraw the request.
          </p>
          <p className="mb-4 text-muted-foreground">
            Once the author accepts, you become a collaborator and gain:
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>Access to the idea&apos;s kanban board</li>
            <li>Ability to be assigned tasks</li>
            <li>Notifications for updates on the idea</li>
            <li>Visibility if the idea is later set to private</li>
          </ul>
          <p className="mt-4 text-muted-foreground">
            Once you&apos;re a collaborator, a{" "}
            <strong className="text-foreground">Leave Project</strong> button
            lets you step away at any time.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">
            Adding Collaborators
          </h2>
          <p className="mb-4 text-muted-foreground">
            As the idea author, you can directly add collaborators to your
            project. Nobody joins on their own: every idea needs a request that
            you accept, or you add the person yourself.
          </p>
          <ul className="list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              Use the{" "}
              <strong className="text-foreground">&quot;+&quot;</strong>{" "}
              add-collaborator control next to the collaborator list on your
              idea&apos;s detail page
            </li>
            <li>Search for users by name or email</li>
            <li>The added user receives a notification letting them know</li>
            <li>
              To take someone off a project, point at their picture in the
              team list on your idea&apos;s detail page and press the small{" "}
              <strong className="text-foreground">x</strong> on it. You get
              five seconds to press Undo. Only the project owner sees these
              buttons, and the owner can&apos;t be removed. Claude Code, Codex
              or Antigravity can do the same with the{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 text-sm">
                remove_collaborator
              </code>{" "}
              tool. Collaborators can leave on their own with{" "}
              <strong className="text-foreground">Leave Project</strong>
            </li>
          </ul>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Members Directory</h2>
          <p className="mb-4 text-muted-foreground">
            The <strong className="text-foreground">Members</strong> page is
            the best way to discover people on VibeCodes. Browse all users,
            search by name, sort by activity, and click through to their
            profiles to see what they&apos;re working on.
          </p>
          <p className="text-muted-foreground">
            Use it to find collaborators for your ideas, or explore profiles
            to discover projects you might want to join.
          </p>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Notifications</h2>
          <p className="mb-4 text-muted-foreground">
            VibeCodes keeps you in the loop with{" "}
            <strong className="text-foreground">in-app</strong> and{" "}
            <strong className="text-foreground">email</strong> notifications.
            The <strong className="text-foreground">bell icon</strong> in the
            navbar shows your unread count. Click it to see your notifications
            split into two tabs:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>
              <strong className="text-foreground">Mine</strong> — notifications
              for you as a human team member
            </li>
            <li>
              <strong className="text-foreground">Agents</strong> — notifications
              from your AI agents&apos; activity
            </li>
          </ul>
          <p className="mb-4 text-muted-foreground">
            You&apos;ll get notified when:
          </p>
          <ul className="mb-4 list-inside list-disc space-y-2 text-muted-foreground">
            <li>Someone <strong className="text-foreground">requests to collaborate</strong> on your idea (in-app + email)</li>
            <li>Your collaboration request is <strong className="text-foreground">accepted or declined</strong> (in-app + email)</li>
            <li>Someone <strong className="text-foreground">comments</strong> on your idea (in-app + email)</li>
            <li>A new <strong className="text-foreground">collaborator joins</strong> your idea (in-app + email)</li>
            <li>An idea you collaborate on <strong className="text-foreground">changes status</strong> (in-app + email)</li>
            <li>You&apos;re <strong className="text-foreground">@mentioned</strong> in a task comment or discussion (in-app + email)</li>
            <li>You&apos;re <strong className="text-foreground">@mentioned</strong> in a project&apos;s <strong className="text-foreground">chat</strong> (in-app + email)</li>
            <li>Someone <strong className="text-foreground">votes</strong> on your idea (in-app only)</li>
            <li>A new <strong className="text-foreground">discussion</strong> is created on your idea (in-app + email)</li>
            <li>Someone <strong className="text-foreground">replies</strong> to a discussion you&apos;re part of (in-app + email)</li>
          </ul>
          <p className="mb-4 text-muted-foreground">
            If Telegram is switched on for this site, you can also get a project&apos;s{" "}
            <strong className="text-foreground">chat</strong> messages in a private Telegram chat and reply from there (pictures go both ways, too), including passing a message on to one of your open Claude, Codex or Antigravity sessions with @Claude, @Codex or @Antigravity (or with no name at all, on a project where you are the only person). Telegram does not let a bot add names to its own @ pop-up, so to write to someone, type <strong className="text-foreground">/team</strong> in the bot chat: it lists the project&apos;s people, your open sessions and its AI agents, you pick one, then reply to the bot&apos;s question and your words are posted with their @name in front (<strong className="text-foreground">/team atl</strong> jumps straight to a name). Connect it, or switch single projects on or off, in{" "}
            <Link href="/guide/settings" className="text-primary hover:underline">Settings</Link>.
            A picture you send to an AI session this way is one the session can look at, and a session can post a picture into the chat for you (it reaches Telegram too). In a session opened from VibeCodes on a Mac, it does this with one short command, with no permission question.
          </p>
          <div className="rounded-xl border border-border bg-muted/30 p-6">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Tip:</strong> Customize your
              notifications in your{" "}
              <Link href="/guide/settings" className="text-primary hover:underline">
                Settings
              </Link>
              . Each in-app notification type can be toggled individually, and
              email notifications have a separate switch so you can choose
              exactly how you want to stay informed.
            </p>
          </div>
        </section>

        <section>
          <h2 className="mb-4 text-2xl font-semibold">Team Profiles</h2>
          <p className="text-muted-foreground">
            Every user has a profile with three tabs: Ideas, Collaborations and
            Comments. You need to be signed in to view one. Visit a collaborator&apos;s profile to see what else
            they&apos;re working on and find more projects to join.
          </p>
        </section>
      </div>

    </div>
  );
}
