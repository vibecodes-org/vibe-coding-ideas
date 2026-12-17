"use client";

import { useEffect, useRef, useMemo } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useBotRoles } from "@/components/bot-roles-context";
import { getRoleColor } from "@/lib/agent-colors";
import { getInitials } from "@/lib/utils";
import { SquareTerminal } from "lucide-react";
import type { User } from "@/types";

/** One of the signed-in person's own open sessions, offered in team chat only. */
export interface MentionSession {
  sid: string;
  tool: "claude" | "codex" | "antigravity";
  /** "Claude on Studio Mac": the name shown. */
  label: string;
  machine: string | null;
  /** The Mac app is too old to take a message: shown greyed and cannot be picked. */
  old: boolean;
}

export type MentionEntry = { kind: "user"; user: User } | { kind: "session"; session: MentionSession };

/** The shown order in team chat: people, then your sessions, then agents. Keyboard picks index into this. */
export function orderMentionEntries(users: User[], sessions: MentionSession[]): MentionEntry[] {
  return [
    ...users.filter((u) => !u.is_bot).map((user) => ({ kind: "user" as const, user })),
    ...sessions.map((session) => ({ kind: "session" as const, session })),
    ...users.filter((u) => u.is_bot).map((user) => ({ kind: "user" as const, user })),
  ];
}

interface MentionAutocompleteProps {
  filteredMembers: User[];
  selectedIndex: number;
  onSelect: (user: User) => void;
  /**
   * Team chat lists the project's people first, then its agents (the approved mock).
   * Card comments keep agents first. The caller's list must already be in the shown
   * order, because keyboard selection indexes into it.
   */
  peopleFirst?: boolean;
  /** Team chat only: the person's own open sessions, listed between people and agents. */
  sessions?: MentionSession[];
  onSelectSession?: (session: MentionSession) => void;
}

/** The small second line of a session row: the Mac (or tab) name taken from "Claude on Studio Mac". */
export function sessionDetail(label: string, tool: MentionSession["tool"], machine: string | null): string {
  const name = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" }[tool];
  return label.startsWith(`${name} on `) ? label.slice(name.length + 4) : (machine ?? "Your open session");
}

const groupHeading = "px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground";

export function MentionAutocomplete({
  filteredMembers,
  selectedIndex,
  onSelect,
  peopleFirst = false,
  sessions = [],
  onSelectSession,
}: MentionAutocompleteProps) {
  const botRoles = useBotRoles();
  const listRef = useRef<HTMLDivElement>(null);

  const { agents, members } = useMemo(() => {
    const agents: User[] = [];
    const members: User[] = [];
    for (const m of filteredMembers) {
      if (m.is_bot) {
        agents.push(m);
      } else {
        members.push(m);
      }
    }
    return { agents, members };
  }, [filteredMembers]);

  // Scroll selected item into view
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const items = list.querySelectorAll("[data-mention-item]");
    const selected = items[selectedIndex] as HTMLElement | undefined;
    selected?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  if (filteredMembers.length === 0 && sessions.length === 0) {
    return (
      <div className="absolute bottom-full left-0 z-50 mb-1 w-64 rounded-lg border bg-popover p-2 shadow-md">
        <p className="text-center text-xs text-muted-foreground">
          No team members found
        </p>
      </div>
    );
  }

  // Flat index follows the shown order (agents first, or people first in team chat)
  let flatIndex = 0;

  function renderItem(user: User) {
    const idx = flatIndex++;
    const initials = getInitials(user.full_name);

    const role = user.is_bot ? botRoles?.[user.id] : undefined;
    const colors = user.is_bot ? getRoleColor(role) : null;

    return (
      <button
        key={user.id}
        type="button"
        data-mention-item
        className={`flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm transition-colors ${
          idx === selectedIndex
            ? "bg-accent text-accent-foreground"
            : "hover:bg-accent/50"
        }`}
        onMouseDown={(e) => {
          e.preventDefault();
          onSelect(user);
        }}
      >
        <Avatar className="h-5 w-5">
          <AvatarImage src={user.avatar_url ?? undefined} />
          <AvatarFallback className={`text-[9px] ${colors ? `${colors.avatarBg} ${colors.avatarText}` : ""}`}>
            {initials}
          </AvatarFallback>
        </Avatar>
        <div className="flex flex-col leading-tight">
          <span>{user.full_name ?? user.email}</span>
          {user.is_bot && botRoles?.[user.id] && (
            <span className="text-[11px] text-muted-foreground">{botRoles[user.id]}</span>
          )}
        </div>
      </button>
    );
  }

  function renderSession(session: MentionSession) {
    const idx = flatIndex++;
    return (
      <button
        key={session.sid}
        type="button"
        data-mention-item
        data-mention-session
        disabled={session.old}
        className={`flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm transition-colors ${
          session.old ? "cursor-not-allowed opacity-50" : idx === selectedIndex ? "bg-accent text-accent-foreground" : "hover:bg-accent/50"
        }`}
        onMouseDown={(e) => {
          e.preventDefault();
          if (!session.old) onSelectSession?.(session);
        }}
      >
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-violet-500/15 text-violet-300">
          <SquareTerminal className="h-3 w-3" />
        </span>
        <div className="flex flex-col leading-tight">
          <span>{{ claude: "Claude", codex: "Codex", antigravity: "Antigravity" }[session.tool]}</span>
          <span className="text-[11px] text-muted-foreground">
            {session.old ? "Needs the new VibeCodes app" : sessionDetail(session.label, session.tool, session.machine)}
          </span>
        </div>
      </button>
    );
  }

  const sessionGroup =
    sessions.length > 0 ? (
      <>
        <div className={`${groupHeading} ${members.length > 0 ? "mt-1 border-t border-border pt-2" : ""}`}>Your open sessions</div>
        {sessions.map((x) => renderSession(x))}
      </>
    ) : null;

  return (
    <div className="absolute bottom-full left-0 z-50 mb-1 w-[272px] max-w-full rounded-lg border bg-popover shadow-md">
      <div ref={listRef} className="max-h-48 overflow-y-auto p-1">
        {peopleFirst ? (
          <>
            {members.length > 0 && (
              <>
                <div className={groupHeading}>People on this project</div>
                {members.map((member) => renderItem(member))}
              </>
            )}
            {sessionGroup}
            {agents.length > 0 && (
              <>
                <div className={`${groupHeading} ${members.length > 0 || sessions.length > 0 ? "mt-1 border-t border-border pt-2" : ""}`}>
                  Agents on this project
                </div>
                {agents.map((agent) => renderItem(agent))}
              </>
            )}
          </>
        ) : (
          <>
            {agents.length > 0 && (
              <>
                <div className={groupHeading}>Your Agents</div>
                {agents.map((agent) => renderItem(agent))}
              </>
            )}
            {members.length > 0 && (
              <>
                <div className={`${groupHeading} ${agents.length > 0 ? "mt-1 border-t border-border pt-2" : ""}`}>
                  Members
                </div>
                {members.map((member) => renderItem(member))}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
