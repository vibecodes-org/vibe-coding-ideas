"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { TelegramPlane } from "@/components/icons/telegram-plane";
import { TelegramDialog } from "@/components/profile/telegram-connection";
import { getTelegramStatus, type TelegramStatus } from "@/actions/chat-apps";

/** Optional Telegram line for the profile step. Shows nothing when Telegram is not available or cannot be checked. */
export function TelegramOnboardingLine() {
  const [status, setStatus] = useState<Extract<TelegramStatus, { enabled: true }> | null>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => {
    getTelegramStatus()
      .then((s) => setStatus(s.enabled ? s : null))
      .catch(() => setStatus(null));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  if (!status) return null;
  return (
    <div className="mb-6">
      <label className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-foreground">
        Telegram
        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">optional</span>
      </label>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">
          {status.connected
            ? `Connected as ${status.username ? `@${status.username.replace(/^@/, "")}` : (status.displayName ?? "your Telegram account")}`
            : "Get your team chat messages on Telegram and reply from there."}
        </p>
        <Button type="button" variant="outline" size="sm" className="shrink-0 gap-2" onClick={() => setOpen(true)}>
          {!status.connected && <TelegramPlane className="h-4 w-4" />}
          {status.connected ? "Manage" : "Connect"}
        </Button>
      </div>
      <TelegramDialog open={open} onOpenChange={setOpen} onChanged={load} />
    </div>
  );
}
