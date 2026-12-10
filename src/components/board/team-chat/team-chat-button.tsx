"use client";

import { MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTeamChat } from "./team-chat-provider";

export function TeamChatButton() {
  const { open, setOpen, unread } = useTeamChat();
  return (
    <button
      type="button"
      onClick={() => setOpen(!open)}
      aria-pressed={open}
      aria-label={unread > 0 ? `Team chat, ${unread} unread` : "Team chat"}
      className={cn(
        "ml-auto inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
        open
          ? "border-zinc-600 bg-zinc-800 text-zinc-100"
          : "border-zinc-800 text-zinc-300 hover:bg-zinc-800/60"
      )}
    >
      <MessageSquare className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">Team chat</span>
      {unread > 0 && (
        <span className="rounded-full bg-red-500 px-1.5 text-[10px] font-semibold leading-4 text-white">
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </button>
  );
}
