"use client";

import { useEffect, useState } from "react";
import { MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { chatPointerSeen, markChatPointerSeen } from "@/lib/team-chat/chat-pointer";
import { useTeamChat } from "./team-chat-provider";

/** True while any dialog is open, so the pointer never sits on top of one. */
function useAnotherDialogOpen(): boolean {
  const [found, setFound] = useState(false);
  useEffect(() => {
    const check = () => setFound(!!document.querySelector('[role="dialog"], [role="alertdialog"]'));
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role"] });
    return () => observer.disconnect();
  }, []);
  return found;
}

export function TeamChatButton() {
  const { open, setOpen, unread, canMessageSessions } = useTeamChat();
  // Read after mount (never during render) so the server and browser agree on the first paint.
  const [seen, setSeen] = useState(true);
  const [hidden, setHidden] = useState(false);
  const dialogOpen = useAnotherDialogOpen();
  // eslint-disable-next-line react-hooks/set-state-in-effect -- browser storage can only be read after mount
  useEffect(() => setSeen(chatPointerSeen()), []);
  // Opening the chat by any route (this button, a notification link, a keyboard shortcut) ends the pointer for good.
  useEffect(() => {
    if (!open) return;
    markChatPointerSeen();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reacting to the chat opening from any route
    setSeen(true);
  }, [open]);

  const showPointer = canMessageSessions && !open && !seen && !hidden && !dialogOpen;
  useEffect(() => {
    if (!showPointer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHidden(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showPointer]);

  const waiting = !open && unread > 0;
  const hover = canMessageSessions ? "Message your team and AI sessions" : "Message your team";

  return (
    // Phones: its own line under the tabs, so the board does not move when the number appears.
    <div className="relative flex w-full justify-end sm:ml-auto sm:w-auto">
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => setOpen(!open)}
              aria-pressed={open}
              aria-label={unread > 0 ? `Chat, ${unread} unread` : "Chat"}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
                open
                  ? "border-zinc-600 bg-zinc-800 text-zinc-100"
                  : waiting
                    ? "border-blue-600 bg-blue-600 font-semibold text-white hover:bg-blue-700"
                    : "border-zinc-500 text-zinc-100 hover:bg-zinc-800"
              )}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Chat</span>
              {unread > 0 && (
                <span
                  className={cn(
                    "rounded-full px-1.5 text-[11px] font-semibold leading-4",
                    waiting ? "bg-white text-blue-700" : "bg-zinc-600 text-zinc-100"
                  )}
                >
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end">
            {hover}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {showPointer && (
        <div
          role="region"
          aria-label="New: message your AI sessions here"
          className="absolute right-0 top-[42px] z-50 w-[290px] max-w-[calc(100vw-2rem)] rounded-[10px] border border-blue-500 bg-zinc-900 p-3.5 text-left text-[13px] shadow-[0_12px_30px_rgba(0,0,0,0.7)]"
        >
          <i className="absolute -top-[7px] right-[26px] h-3 w-3 rotate-45 border-l border-t border-blue-500 bg-zinc-900" aria-hidden="true" />
          <strong className="text-sm font-semibold text-zinc-100">New: message your AI sessions here</strong>
          <p className="mb-3 mt-1 text-zinc-300">
            Ask your open Claude, Codex or Antigravity session something, or talk to your team.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="h-8 rounded-md bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700"
            >
              Open chat
            </button>
            <button
              type="button"
              onClick={() => {
                markChatPointerSeen();
                setSeen(true);
              }}
              className="h-8 rounded-md border border-zinc-700 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
