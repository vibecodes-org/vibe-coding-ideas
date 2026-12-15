"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { toast } from "sonner";
import { TelegramPlane } from "@/components/icons/telegram-plane";
import { TelegramDialog } from "@/components/profile/telegram-connection";
import { getTelegramStatus, getTelegramTeamCount, type TelegramStatus } from "@/actions/chat-apps";

const HIDE_KEY = "vc-telegram-line-hidden";

export interface TelegramPanelInfo {
  status: Extract<TelegramStatus, { enabled: true }> | null;
  /** People on this project's team who also get the chat on Telegram. */
  count: number;
  reload: () => void;
}

/**
 * Loads whether Telegram is available and where this person stands, once when the panel opens.
 * A failure hides the line quietly: it is an extra, and the chat works the same without it.
 */
export function useTelegramPanelInfo(ideaId: string, open: boolean): TelegramPanelInfo {
  const [status, setStatus] = useState<TelegramPanelInfo["status"]>(null);
  const [count, setCount] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    Promise.all([getTelegramStatus(), getTelegramTeamCount(ideaId)])
      .then(([s, c]) => {
        if (cancelled) return;
        setStatus(s.enabled ? s : null);
        setCount(c);
      })
      .catch(() => {
        if (!cancelled) setStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [ideaId, open, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { status, count, reload };
}

export function TelegramPanelLine({ ideaId, ideaTitle, info }: { ideaId: string; ideaTitle?: string; info: TelegramPanelInfo }) {
  const [dialog, setDialog] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHidden(window.localStorage.getItem(HIDE_KEY) === "1");
    } catch {
      // Storage can be blocked; the line simply stays visible.
    }
  }, []);
  const { status } = info;
  if (!status) return null;

  const project = status.projects.find((p) => p.id === ideaId);
  const muted = status.connected && !!project && !project.on;
  const connectedHere = status.connected && !status.blocked && !muted;
  if (!status.connected && hidden) return null;

  const hide = () => {
    try {
      window.localStorage.setItem(HIDE_KEY, "1");
    } catch {
      // Not saved: it comes back next time, which is harmless.
    }
    setHidden(true);
    toast("Hidden. You can still connect in Settings.");
  };

  const open = (label: string) => (
    <button type="button" className="text-blue-400 hover:underline" onClick={() => setDialog(true)}>
      {label}
    </button>
  );

  return (
    <>
      <div className="mt-1.5 flex min-h-6 items-center gap-1.5 text-xs text-zinc-400">
        {status.blocked ? (
          <>
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span className="text-amber-300">You&apos;ve blocked our messages on Telegram</span>
            <span>·</span>
            {open("Fix")}
          </>
        ) : (
          <>
            <TelegramPlane className="h-3.5 w-3.5 shrink-0" />
            {!status.connected ? (
              <>
                {open("Get these messages on Telegram")}
                <button type="button" aria-label="Hide this" className="ml-auto mr-0.5 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200" onClick={hide}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </>
            ) : (
              <>
                <span>{connectedHere ? "Connected to Telegram" : "Connected to Telegram, but off for this project"}</span>
                <span>·</span>
                {open("Manage")}
              </>
            )}
          </>
        )}
      </div>
      <TelegramDialog
        open={dialog}
        onOpenChange={setDialog}
        onChanged={info.reload}
        project={{ id: ideaId, title: ideaTitle ?? "" }}
      />
    </>
  );
}

/** The sentence added to the privacy note, empty when no one on the team uses Telegram. */
export function telegramCountText(count: number): string {
  if (count <= 0) return "";
  return ` ${count} of them also ${count === 1 ? "gets" : "get"} it on Telegram.`;
}
