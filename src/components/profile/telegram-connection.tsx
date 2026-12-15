"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { TelegramPlane } from "@/components/icons/telegram-plane";
import { QrCode } from "@/components/profile/qr-code";
import {
  disconnectTelegram,
  getTelegramConnectResult,
  getTelegramStatus,
  saveTelegramProjects,
  startTelegramConnect,
  type TelegramStatus,
} from "@/actions/chat-apps";

type Enabled = Extract<TelegramStatus, { enabled: true }>;
type Phase =
  | { k: "loading" }
  | { k: "load_failed" }
  | { k: "ready"; status: Enabled }
  | { k: "waiting"; url: string }
  | { k: "problem"; text: string; button: string };

const POLL_MS = 3000;

function isPhone() {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 767px), (pointer: coarse)").matches;
}

/** Plain messages for each way a connect can end. */
const CONNECT_PROBLEMS = {
  expired: { text: "This code has run out. Codes last 10 minutes and work once.", button: "Get a new one" },
  already_linked: {
    text: "That Telegram account is already connected to a different VibeCodes account. Send /stop to the bot from it first, then try again.",
    button: "Try again",
  },
  other_connected: {
    text: "Your VibeCodes account is already connected to a different Telegram account. Disconnect it first, then try again.",
    button: "Try again",
  },
  unreachable: {
    text: "We couldn't reach Telegram just now. Your team chat still works as normal.",
    button: "Try again",
  },
} as const;

export function TelegramDialog({
  open,
  onOpenChange,
  onChanged,
  project,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after connecting, disconnecting or saving, so a screen showing the state can refresh. */
  onChanged?: () => void;
  /** The project this was opened from (the chat panel); on a first connection only this one is switched on. */
  project?: { id: string; title: string };
}) {
  const projectId = project?.id;
  const [before, setBefore] = useState(false);
  const [phase, setPhase] = useState<Phase>({ k: "loading" });
  const [off, setOff] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  // Phone only: the link has been opened, and the person has since come back to this tab.
  const [opened, setOpened] = useState(false);
  const [returned, setReturned] = useState(false);
  const loadSeq = useRef(0);

  const startConnect = useCallback(async () => {
    setBusy(true);
    setOpened(false);
    setReturned(false);
    try {
      const r = await startTelegramConnect(projectId);
      if (r.ok) setPhase({ k: "waiting", url: r.url });
      else setPhase({ k: "problem", ...CONNECT_PROBLEMS.unreachable });
    } catch {
      setPhase({ k: "problem", ...CONNECT_PROBLEMS.unreachable });
    } finally {
      setBusy(false);
    }
  }, [projectId]);

  /** Loads where the person stands. When not connected and asked to, goes straight on to make the link. */
  const load = useCallback(
    async (autoStart: boolean) => {
      const seq = ++loadSeq.current;
      try {
        const s = await getTelegramStatus();
        if (seq !== loadSeq.current) return;
        if (!s.enabled) {
          setPhase({ k: "load_failed" });
          return;
        }
        setBefore(s.connectedBefore);
        setOff(new Set(s.projects.filter((p) => !p.on).map((p) => p.id)));
        if (!s.connected && autoStart) {
          await startConnect();
          return;
        }
        setPhase({ k: "ready", status: s });
      } catch {
        if (seq === loadSeq.current) setPhase({ k: "load_failed" });
      }
    },
    [startConnect]
  );

  useEffect(() => {
    if (!open) return;
    setPhase({ k: "loading" });
    void load(true);
  }, [open, load]);

  // While the link is out, ask every 3 seconds (and when the tab comes back) whether Start was pressed.
  const waiting = phase.k === "waiting";
  useEffect(() => {
    if (!open || !waiting) return;
    let stopped = false;
    const check = async () => {
      try {
        const r = await getTelegramConnectResult();
        if (stopped || r.status === "waiting") return;
        if (r.status === "connected") {
          toast.success("Telegram connected");
          onChanged?.();
          await load(false);
        } else {
          setPhase({ k: "problem", ...CONNECT_PROBLEMS[r.status] });
        }
      } catch {
        // A missed check is retried on the next tick; the person sees the waiting state meanwhile.
      }
    };
    const id = setInterval(check, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      setReturned(true);
      void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [open, waiting, load, onChanged]);

  async function handleDisconnect() {
    setConfirmStop(false);
    setBusy(true);
    try {
      const r = await disconnectTelegram();
      if (!r.ok) throw new Error(r.error);
      toast.success("Telegram disconnected");
      onChanged?.();
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not disconnect. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSave() {
    setSaving(true);
    try {
      // Only what changed is sent, so a project made while this box was open is left as it started.
      const r = await saveTelegramProjects(changes);
      if (!r.ok) throw new Error(r.error);
      toast.success("Saved");
      onChanged?.();
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const status = phase.k === "ready" && phase.status.connected ? phase.status : null;
  const dirty =
    !!status &&
    (off.size !== status.projects.filter((p) => !p.on).length ||
      status.projects.some((p) => !p.on !== off.has(p.id)));
  const changes = status
    ? status.projects.filter((p) => !p.on !== off.has(p.id)).map((p) => ({ ideaId: p.id, on: !off.has(p.id) }))
    : [];
  const allOff = !!status && status.projects.length > 0 && status.projects.every((p) => off.has(p.id));
  const showSave = !!status && !status.blocked;
  const phone = isPhone();

  const waitingLine = (
    <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
      <Loader2 className="h-3.5 w-3.5 animate-spin" />
      Waiting for you to press Start in Telegram...
    </p>
  );

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        {/* grid-cols-1 lets the column shrink, so a long project name is cut short instead of widening the box. */}
        <DialogContent className="grid-cols-1 sm:max-w-md z-[70]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TelegramPlane className="h-5 w-5" />
              Telegram
            </DialogTitle>
            <DialogDescription>Get team chat messages on Telegram and reply from there.</DialogDescription>
          </DialogHeader>

          {phase.k === "loading" && <p className="py-4 text-sm text-muted-foreground">Loading…</p>}

          {phase.k === "load_failed" && (
            <div className="space-y-3">
              <Problem text="We couldn't load your Telegram settings." />
              <Button
                variant="outline"
                className="w-full"
                onClick={() => {
                  setPhase({ k: "loading" });
                  void load(true);
                }}
              >
                Try again
              </Button>
            </div>
          )}

          {phase.k === "problem" && (
            <>
              <Problem text={phase.text} />
              <Button className="w-full" onClick={startConnect} disabled={busy}>
                {phase.button}
              </Button>
            </>
          )}

          {phase.k === "waiting" && (
            <>
              <Info project={project?.title || undefined} before={before} />
              {phone ? (
                <>
                  <Button asChild variant={returned ? "outline" : "default"} className="w-full gap-2">
                    <a href={phase.url} target="_blank" rel="noreferrer" onClick={() => setOpened(true)}>
                      <TelegramPlane className="h-4 w-4" />
                      {opened || returned ? "Open Telegram again" : "Open Telegram"}
                    </a>
                  </Button>
                  {returned ? (
                    waitingLine
                  ) : (
                    <p className="text-center text-xs text-muted-foreground">
                      Telegram opens. Press Start there, then come back here. This link is only for you, so don&apos;t share it.
                    </p>
                  )}
                </>
              ) : (
                <>
                  <div className="flex items-center gap-4">
                    <div className="size-40 shrink-0 rounded-lg bg-white p-1.5">
                      <QrCode value={phase.url} label="Scan to open Telegram" className="block h-[148px] w-[148px]" />
                    </div>
                    <ol className="list-decimal space-y-2 pl-[18px] text-sm">
                      <li>Scan this with your phone&apos;s camera.</li>
                      <li>
                        Press <b>Start</b> in Telegram.
                      </li>
                      <li>This box changes by itself.</li>
                    </ol>
                  </div>
                  <p className="text-xs text-muted-foreground">This code is only for you, so don&apos;t share it.</p>
                  {waitingLine}
                  <Button asChild variant="outline" className="w-full gap-2">
                    <a href={phase.url} target="_blank" rel="noreferrer">
                      <TelegramPlane className="h-4 w-4" />
                      Open Telegram on this computer
                    </a>
                  </Button>
                </>
              )}
            </>
          )}

          {status && (
            <>
              {status.blocked && (
                <Problem text="You've blocked the VibeCodes bot, so messages can't reach you. Unblock it in Telegram and this clears by itself." />
              )}
              <div className="flex items-center gap-3 rounded-lg border border-border p-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-violet-600 text-sm font-medium text-white">
                  {initials(status.username ?? status.displayName)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {status.username ? `@${status.username.replace(/^@/, "")}` : (status.displayName ?? "Telegram")}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {status.connectedAt
                      ? `Connected ${formatDistanceToNow(new Date(status.connectedAt), { addSuffix: true })}`
                      : "Connected"}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="border-destructive/40 text-destructive hover:border-destructive hover:bg-destructive/10"
                  onClick={() => setConfirmStop(true)}
                  disabled={busy}
                >
                  Disconnect
                </Button>
              </div>
              {status.blocked ? (
                status.botUsername && (
                  <Button asChild className="w-full gap-2">
                    <a href={`https://t.me/${status.botUsername}`} target="_blank" rel="noreferrer">
                      <TelegramPlane className="h-4 w-4" />
                      Open Telegram
                    </a>
                  </Button>
                )
              ) : (
                <div>
                  {allOff && (
                    <div className="mb-4">
                      <Problem text="All your projects are switched off, so nothing will reach you yet. Switch on the ones you want, then press Save." />
                    </div>
                  )}
                  <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Projects</p>
                  {status.projects.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      You&apos;re not on any projects yet. When you are, switch them on here.
                    </p>
                  ) : (
                    <ul className="max-h-56 overflow-y-auto">
                      {status.projects.map((p) => (
                        <li key={p.id}>
                          <label className="flex cursor-pointer items-center justify-between gap-3 py-1.5 text-sm">
                            <span className="min-w-0 truncate" title={p.title}>{p.title}</span>
                            <Switch
                              checked={!off.has(p.id)}
                              onCheckedChange={(on) =>
                                setOff((prev) => {
                                  const next = new Set(prev);
                                  if (on) next.delete(p.id);
                                  else next.add(p.id);
                                  return next;
                                })
                              }
                              aria-label={`Send ${p.title} to Telegram`}
                            />
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-2 text-xs text-muted-foreground">
                    Switch a project on to get its messages on Telegram. New projects start switched off.
                  </p>
                </div>
              )}
            </>
          )}

          <DialogFooter>
            {showSave ? (
              <>
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button onClick={handleSave} disabled={!dirty || saving}>
                  {saving ? "Saving…" : "Save"}
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Close
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmStop} onOpenChange={setConfirmStop}>
        <AlertDialogContent className="z-[80]">
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect Telegram?</AlertDialogTitle>
            <AlertDialogDescription>
              You&apos;ll stop getting team chat messages on Telegram, and you won&apos;t be able to reply from there. Messages
              already sent stay in your Telegram until you delete them. We keep your project switches, so they&apos;re the same
              if you connect again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDisconnect} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Disconnect
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function initials(name: string | null): string {
  const letters = (name ?? "").replace(/^@/, "").split(/[\s_.-]+/).filter(Boolean);
  const two = letters.length > 1 ? letters[0][0] + letters[1][0] : (letters[0] ?? "T").slice(0, 2);
  return two.toUpperCase();
}

/** An amber box for something the person needs to know or fix. */
function Problem({ text }: { text: string }) {
  return (
    <div className="flex gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 p-3 text-sm text-amber-200" role="alert">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{text}</span>
    </div>
  );
}

function Info({ project, before }: { project?: string; before: boolean }) {
  const name = project ? <b>{project}</b> : null;
  let middle: React.ReactNode;
  if (before) {
    middle = name ? (
      <>Your project switches come back as you left them, and {name} will be switched on.</>
    ) : (
      "Your project switches come back as you left them."
    );
  } else if (name) {
    middle = (
      <>
        Only {name} will be switched on. Your other projects start off, and you can switch them on here once you&apos;re
        connected.
      </>
    );
  } else {
    middle = "All your projects start switched off. Once you're connected, choose the ones you want here.";
  }
  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
      <p>
        You get the team chat of each project you switch on, privately on Telegram. Reply there and your reply appears in
        that project&apos;s chat.
      </p>
      <p className="text-foreground">{middle}</p>
      <p>
        Telegram keeps its own copy of these messages on its servers. We don&apos;t ask for your phone number. You can
        disconnect at any time.
      </p>
    </div>
  );
}

/** The Settings row's button: opens the dialog. */
export function TelegramConnection() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" className="gap-2" onClick={() => setOpen(true)}>
        <TelegramPlane className="h-4 w-4" />
        Telegram
      </Button>
      <TelegramDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
