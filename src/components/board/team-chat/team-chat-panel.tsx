"use client";

import { sessionLabel, parseSessionTool } from "@/lib/team-chat/session-label";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { toast } from "sonner";
import { formatDistanceToNowStrict } from "date-fns";
import { TelegramPanelLine, telegramCountText, useTelegramPanelInfo } from "./telegram-panel-line";
import { Users, Lock, Search, Send, X, ImagePlus, ArrowLeft, Loader2, MessageSquare, Pencil, Trash2, SquareTerminal, Reply, Check, Clock, TriangleAlert } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { MentionAutocomplete, orderMentionEntries, type MentionSession } from "@/components/board/mention-autocomplete";
import { handoverStatusText } from "@/lib/team-chat/handover-status";
import { SESSION_TOOL_NAMES, firstName } from "@/lib/team-chat/session-label";
import { sessionDetail } from "@/components/board/mention-autocomplete";
import { cn, getInitials } from "@/lib/utils";
import { linkifyChat, mentionCandidates, extractToolMentions, splitSnippet, TEAM_CHAT_MAX_LENGTH } from "@/lib/team-chat/validate";
import { searchTeamChat, getTeamChatContext, getReplyTargetState, type ReplyTargetState, type SendChoice } from "@/actions/team-chat";
import type { TeamChatMessageRow } from "@/lib/team-chat/post";
import { buildChatEntries } from "./deleted-runs";
import { ChatPictures } from "./chat-pictures";
import { useChatPictureUploads } from "./use-chat-picture-uploads";
import { PICTURE_ACCEPT, parsePictures, formatSize } from "@/lib/team-chat/pictures";
import type { TeamChatSearchHit } from "@/lib/team-chat/read";
import type { User } from "@/types";
import { useTeamChat } from "./team-chat-provider";
import { useViewerTerminalAgent } from "@/hooks/use-viewer-terminal-agent";
import type { RecordedProjectPath } from "@/lib/launch-claude-code";

// The same launch button the board toolbar uses (same rules), loaded the same way.
const LaunchClaudeCodeButton = dynamic(
  () => import("@/components/board/launch-claude-code-button").then((m) => m.LaunchClaudeCodeButton),
  { ssr: false }
);

/** What the empty chat needs to offer the board's launch button. Absent on a read-only board. */
export interface ChatLaunchInfo {
  ideaGithubUrl: string | null;
  recordedProjectPaths: RecordedProjectPath[];
}

/** ok = passed on; wait = still on its way; warn = it did not happen, or is unconfirmed. */
function statusTone(state: string): "ok" | "wait" | "warn" {
  if (state === "passed") return "ok";
  if (state === "waiting" || state === "handing" || state === "choosing") return "wait";
  return "warn";
}

/** "Codex · Maya's session" for a session's message, else the author's name. */
function quoteLabel(m: TeamChatMessageRow, people: Map<string, User>): string {
  const tool = m.posted_via === "ai_session" ? parseSessionTool(m.session_tool) : null;
  return tool ? sessionLabel({ tool, ownerName: people.get(m.author_id)?.full_name }) : (people.get(m.author_id)?.full_name ?? "Someone");
}

const GROUP_WINDOW_MS = 5 * 60 * 1000;
const COUNTER_FROM = 3500;

function errMsg(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

// The chat panel is fixed at z-60 on phones and fills the screen, above the stock z-50
// dialogs (and at z-40 from 768px up, below them). The chat's own confirm box therefore sits
// at z-70; the card window opened by a #42 link is handled by closing the panel on small
// screens (see MessageText).
function ChatAlertContent({ children }: { children: React.ReactNode }) {
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay className="z-[70]" />
      <AlertDialogPrimitive.Content className="bg-card fixed top-[50%] left-[50%] z-[70] grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border border-border/60 p-6 shadow-2xl sm:max-w-lg">
        {children}
      </AlertDialogPrimitive.Content>
    </AlertDialogPortal>
  );
}

function Person({ user, size = "h-7 w-7" }: { user: User | undefined; size?: string }) {
  return (
    <Avatar className={size}>
      <AvatarImage src={user?.avatar_url ?? undefined} />
      <AvatarFallback className={cn("text-[10px]", user?.is_bot && "bg-emerald-900/60 text-emerald-200")}>
        {getInitials(user?.full_name ?? user?.email)}
      </AvatarFallback>
    </Avatar>
  );
}

/** A session's own picture: a terminal, since it is not a person's photo. */
function SessionIcon({ size = "h-7 w-7" }: { size?: string }) {
  return (
    <div
      data-testid="session-icon"
      className={cn("flex items-center justify-center rounded-full bg-violet-500/15 text-violet-300", size)}
    >
      <SquareTerminal className="h-4 w-4" aria-hidden />
    </div>
  );
}

/** "Claude · Nick's session" split into the bold name and the grey rest. */
function splitSessionLabel(label: string): { name: string; rest: string } {
  const i = label.indexOf(" · ");
  return i < 0 ? { name: label, rest: "" } : { name: label.slice(0, i), rest: label.slice(i + 1) };
}

function MessageText({ body }: { body: string }) {
  const { cards, ideaId, setOpen } = useTeamChat();
  const byNumber = useMemo(() => new Map(cards.map((c) => [c.number, c])), [cards]);
  const numbers = useMemo(() => new Set(cards.map((c) => c.number)), [cards]);
  const segments = useMemo(() => linkifyChat(body, numbers), [body, numbers]);
  return (
    <p className="whitespace-pre-wrap break-words text-sm text-zinc-200">
      {segments.map((s, i) => {
        if (s.type === "text") return <span key={i}>{s.text}</span>;
        if (s.type === "link")
          return (
            <a key={i} href={s.href} target="_blank" rel="noopener noreferrer" className="text-blue-400 underline">
              {s.text}
            </a>
          );
        const card = byNumber.get(s.number);
        return (
          <Link
            key={i}
            href={`/ideas/${ideaId}/board?taskId=${card?.id ?? ""}`}
            title={card?.title}
            onClick={() => {
              // The panel covers the whole screen below 768px, so close it to show the card.
              if (window.matchMedia("(max-width: 767px)").matches) setOpen(false);
            }}
            className="rounded bg-blue-500/15 px-1 font-medium text-blue-300 hover:bg-blue-500/25"
          >
            {s.text}
            {card ? <span className="ml-1 font-normal text-blue-200/80">{card.title}</span> : null}
          </Link>
        );
      })}
    </p>
  );
}

function MessageItem({
  m,
  prev,
  highlighted,
  readOnly,
}: {
  m: TeamChatMessageRow;
  prev: TeamChatMessageRow | undefined;
  highlighted: boolean;
  readOnly?: boolean;
}) {
  const { people, currentUserId, isOwner, edit, remove, handovers, messages, setReplyTo, sessionNames } = useTeamChat();
  const author = people.get(m.author_id);
  const isMine = m.author_id === currentUserId;
  const isBot = !!author?.is_bot;
  const sessionTool = m.posted_via === "ai_session" ? parseSessionTool(m.session_tool) : null;
  const session = sessionTool ? splitSessionLabel(sessionLabel({ tool: sessionTool, ownerName: author?.full_name })) : null;
  const tabLabel = session ? (sessionNames.get(m.id) ?? null) : null;
  const canEdit = !readOnly && !m.deleted_at && isMine;
  const canDelete = !readOnly && !m.deleted_at && (isMine || isOwner);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.body);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mentionsMe = m.mentions.includes(currentUserId);
  const canReply = !readOnly && !m.deleted_at;
  const quoted = m.reply_to_message_id ? messages.find((x) => x.id === m.reply_to_message_id) : undefined;
  const passed = isMine ? (handovers.get(m.id) ?? []) : [];
  const alreadyGiven = passed.some((h) => h.state === "passed" || h.state === "unsure");

  const grouped =
    !!prev &&
    prev.author_id === m.author_id &&
    prev.posted_via === m.posted_via &&
    (prev.session_tool ?? null) === (m.session_tool ?? null) &&
    (sessionNames.get(prev.id) ?? null) === (sessionNames.get(m.id) ?? null) &&
    !prev.deleted_at === !m.deleted_at &&
    new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < GROUP_WINDOW_MS &&
    new Date(prev.created_at).toDateString() === new Date(m.created_at).toDateString();

  async function save() {
    setSaving(true);
    const ok = await edit(m.id, draft);
    setSaving(false);
    if (ok) setEditing(false);
  }

  const actions = (
    <>
      {canReply && (
        <button
          type="button"
          onClick={() => setReplyTo(m)}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800"
        >
          <Reply className="h-3 w-3" /> Reply
        </button>
      )}
      {canEdit && (
        <button
          type="button"
          onClick={() => { setDraft(m.body); setEditing(true); }}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800"
        >
          <Pencil className="h-3 w-3" /> Edit
        </button>
      )}
      {canDelete && (
        <button
          type="button"
          onClick={() => setConfirmDelete(true)}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800"
        >
          <Trash2 className="h-3 w-3" /> Delete
        </button>
      )}
    </>
  );

  const tag =
    m.posted_via === "ai_session"
      ? sessionTool
        ? "AI"
        : "AI session"
      : m.posted_via === "telegram"
        ? "Telegram"
        : isBot || m.posted_via === "agent"
          ? "Agent"
          : null;

  return (
    <div
      id={`chat-msg-${m.id}`}
      className={cn(
        "group relative flex gap-2 rounded-md px-3 py-1 hover:bg-zinc-800/40",
        grouped ? "pt-0" : "pt-1.5",
        mentionsMe && "bg-blue-500/5",
        highlighted && "bg-amber-500/15 ring-1 ring-amber-500/40"
      )}
    >
      <div className="w-7 shrink-0">{!grouped && (session ? <SessionIcon /> : <Person user={author} />)}</div>
      <div className="min-w-0 flex-1">
        {!grouped && (
          <div
            data-testid="message-header"
            className={cn(
              "flex flex-wrap items-baseline gap-1.5",
              // Mouse: leave room at the right end of this line for the Edit/Delete bar, so the bar
              // sits on this line and never over the name, time or the line above.
              canEdit && "[@media(hover:hover)]:pr-48",
              !canEdit && canDelete && "[@media(hover:hover)]:pr-32",
              !canEdit && !canDelete && canReply && "[@media(hover:hover)]:pr-16"
            )}
          >
            <span className="text-sm font-semibold text-zinc-100">
              {session ? session.name : (author?.full_name ?? author?.email ?? "Someone")}
            </span>
            {session && session.rest && <span className="text-xs text-zinc-400">{session.rest}</span>}
            {session && tabLabel && (
              <span className="max-w-[16rem] truncate text-xs text-zinc-500" title={tabLabel}>
                · {tabLabel}
              </span>
            )}
            {tag && (
              <span
                className={cn(
                  "rounded px-1 text-[10px] font-medium",
                  tag === "Agent"
                    ? "bg-emerald-500/15 text-emerald-300"
                    : tag === "Telegram"
                      ? "bg-sky-500/15 text-sky-300"
                      : "bg-violet-500/15 text-violet-300"
                )}
              >
                {tag}
              </span>
            )}
            <span className="text-[11px] text-zinc-500">{timeLabel(m.created_at)}</span>
          </div>
        )}
        {m.reply_to_message_id && !m.deleted_at && (
          <button
            type="button"
            data-testid="reply-quote"
            onClick={() => quoted && document.getElementById(`chat-msg-${quoted.id}`)?.scrollIntoView({ block: "center" })}
            className="my-[3px] block w-full max-w-full truncate rounded-[3px] border-l-2 border-[#8e51ff] bg-zinc-800/50 px-2 py-0.5 text-left text-xs text-zinc-400"
          >
            {quoted ? (
              quoted.deleted_at ? (
                "Replying to a deleted message"
              ) : (
                <>
                  <span className="mr-1.5 font-medium text-[#c4b4ff]">{quoteLabel(quoted, people)}</span>
                  {quoted.body.slice(0, 100)}
                </>
              )
            ) : (
              "Replying to an earlier message"
            )}
          </button>
        )}
        {m.deleted_at ? (
          <p className="text-sm italic text-zinc-500">Message deleted</p>
        ) : editing ? (
          <div className="space-y-1.5">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={TEAM_CHAT_MAX_LENGTH}
              rows={3}
              aria-label="Edit message"
              className="w-full resize-none rounded-md border border-zinc-700 bg-zinc-900 p-2 text-sm text-zinc-100 focus:outline-none focus:ring-1 focus:ring-ring"
            />
            <div className="flex gap-2">
              <Button size="sm" onClick={save} disabled={saving || (!draft.trim() && parsePictures(m.pictures).length === 0)}>
                {saving ? "Saving..." : "Save"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft(m.body); }}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div>
            {m.body && <MessageText body={m.body} />}
            {m.edited_at && <span className="text-[11px] text-zinc-500"> (edited)</span>}
            <ChatPictures pictures={parsePictures(m.pictures)} who={author?.full_name ?? "Someone"} when={timeLabel(m.created_at)} />
          </div>
        )}
        {passed.length > 0 && !m.deleted_at && (
          <ul className="mt-0.5 space-y-0.5" data-testid="handover-status">
            {passed.map((h) => (
              <li
                key={h.id}
                data-tone={statusTone(h.state)}
                className={cn(
                  "flex items-start gap-[5px] text-[11px] leading-[1.45]",
                  statusTone(h.state) === "ok" ? "text-[#5ee9b5]" : statusTone(h.state) === "warn" ? "text-[#ffd230]" : "text-zinc-400"
                )}
              >
                {statusTone(h.state) === "ok" ? (
                  <Check className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                ) : statusTone(h.state) === "warn" ? (
                  <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                ) : (
                  <Clock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                )}
                <span>
                  {handoverStatusText(
                    {
                      state: h.state,
                      tool: h.tool,
                      anyTool: h.any_tool,
                      label: h.target_label,
                      reason: h.reason,
                      passedAt: h.passed_at,
                      expiresAt: h.expires_at,
                      editedAfterPassed: !!(m.edited_at && h.passed_at && m.edited_at > h.passed_at),
                      pictureCount: parsePictures(m.pictures).length,
                    },
                    timeLabel
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {(canEdit || canDelete || canReply) && !editing && (
          // Touch: no hover, so the controls take their own row under the text and never cover it.
          <div className="mt-1 hidden gap-1 text-xs [@media(hover:none)]:flex" data-testid="message-actions-touch">
            {actions}
          </div>
        )}
      </div>
      {(canEdit || canDelete || canReply) && !editing && (
        // Mouse: with a name line the bar sits on that line, at its right end (the line keeps room for
        // it), so it covers no words. On a grouped message there is no name line, so the bar sits
        // just above the top edge, over the gap; it can then cover the right end of the line above
        // (accepted). Sticky so it stays in view on very tall messages.
        <div
          data-testid="message-actions-mouse"
          className={cn(
            "pointer-events-none sticky z-10 -mr-2 hidden h-0 w-0 shrink-0 self-start [@media(hover:hover)]:block",
            // The bar sits 6px above this anchor on a name line, a full bar height above on a
            // grouped message. Stick it where the bar's top meets the list's top edge, no lower:
            // a larger gap pushes the bar down off the name line onto the first line of words.
            grouped ? "top-8" : "top-1.5"
          )}
        >
          <div className={cn("pointer-events-auto absolute right-0 top-0 hidden gap-1 whitespace-nowrap rounded-md border border-zinc-700 bg-zinc-900 p-0.5 text-xs shadow-md group-hover:flex group-focus-within:flex", grouped ? "-translate-y-full" : "-translate-y-1.5")}>
            {actions}
          </div>
        </div>
      )}
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <ChatAlertContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this message?</AlertDialogTitle>
            <AlertDialogDescription>
              Everyone on the team will see &quot;Message deleted&quot; in its place. This cannot be undone.
              {alreadyGiven && (
                <>
                  {" "}
                  {[...new Set(passed.filter((h) => h.state === "passed" || h.state === "unsure").map((h) => SESSION_TOOL_NAMES[h.tool]))].join(" and ")} has already been given this message. Deleting it doesn&apos;t take it back.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove(m.id)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </ChatAlertContent>
      </AlertDialog>
    </div>
  );
}

function DeletedRunLine({ count }: { count: number }) {
  return (
    <div className="flex gap-2 px-3 py-1" data-testid="deleted-run">
      <div className="w-7 shrink-0" />
      <p className="min-w-0 flex-1 text-sm italic text-zinc-500">{count} messages deleted</p>
    </div>
  );
}

function MessageList({
  items,
  highlightId,
  readOnly,
  newFromId,
}: {
  items: TeamChatMessageRow[];
  highlightId?: string | null;
  readOnly?: boolean;
  newFromId?: string | null;
}) {
  return (
    <>
      {buildChatEntries(items, { highlightId, newFromId }).map((entry) => {
        const first = entry.kind === "message" ? entry.message : entry.messages[0];
        return (
          <div key={first.id}>
            {entry.newDay && (
              <div className="my-2 flex items-center gap-2 px-3 text-[11px] text-zinc-500">
                <span className="h-px flex-1 bg-zinc-800" />
                {dayLabel(first.created_at)}
                <span className="h-px flex-1 bg-zinc-800" />
              </div>
            )}
            {newFromId === first.id && (
              <div className="my-1 flex items-center gap-2 px-3 text-[11px] font-medium text-red-400">
                <span className="h-px flex-1 bg-red-500/40" />
                New
                <span className="h-px flex-1 bg-red-500/40" />
              </div>
            )}
            {entry.kind === "deleted-run" ? (
              <DeletedRunLine count={entry.messages.length} />
            ) : (
              <MessageItem m={entry.message} prev={entry.prev} highlighted={highlightId === entry.message.id} readOnly={readOnly} />
            )}
          </div>
        );
      })}
    </>
  );
}

const TOOL_ORDER = ["claude", "codex", "antigravity"] as const;

/** The tools you have a usable session open in, in a steady order. */
function openTools(sessions: { tool: (typeof TOOL_ORDER)[number]; old: boolean }[]): (typeof TOOL_ORDER)[number][] {
  return TOOL_ORDER.filter((t) => sessions.some((x) => x.tool === t && !x.old));
}

function Composer() {
  const { ideaId, mentionable, currentUserId, send, sessions, refreshSessions, replyTo, setReplyTo, people, canMessageSessions, sessionsOffered, draftRequest } = useTeamChat();
  // With no session open the name is the tool a launch from here would start.
  const launchTool = useViewerTerminalAgent() ?? "claude";
  const [content, setContent] = useState("");
  // Several of your sessions match an @name: the form that asks which one. Escape goes back to words.
  const [choice, setChoice] = useState<SendChoice[] | null>(null);
  // A session picked from the @ list, per tool.
  const picked = useRef<Record<string, string>>({});
  // The session chosen in the "which one?" form, per tool. The form stays up until every tool it asks about has one.
  const [answered, setAnswered] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(0);
  const sending = pending > 0;
  const pics = useChatPictureUploads(ideaId, currentUserId);
  const fileInput = useRef<HTMLInputElement>(null);
  // The panel tells the box when pictures are dropped anywhere on the chat.
  useEffect(() => {
    const onDrop = (e: Event) => pics.add((e as CustomEvent<File[]>).detail);
    window.addEventListener("vc-chat-drop", onDrop);
    return () => window.removeEventListener("vc-chat-drop", onDrop);
  }, [pics.add]); // eslint-disable-line react-hooks/exhaustive-deps -- add is stable
  // Sends go out one after another, in the order typed, so a message typed while an earlier one is
  // still sending is neither lost nor sent out of order.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  // The block of failed words already put back at the start of the box.
  const restored = useRef("");
  const contentRef = useRef("");
  const update = (v: string) => {
    contentRef.current = v;
    setContent(v);
  };
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);

  // "Write to @Claude" in the empty chat: put the name in the box and focus it. Nothing is sent.
  const lastDraft = useRef(0);
  useEffect(() => {
    if (!draftRequest || draftRequest.n === lastDraft.current) return;
    lastDraft.current = draftRequest.n;
    const cur = contentRef.current;
    const next = cur.startsWith(draftRequest.text) ? cur : draftRequest.text + cur;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- answering a request from the empty chat
    update(next);
    const ta = ref.current;
    if (ta) {
      ta.focus();
      ta.setSelectionRange(draftRequest.text.length, draftRequest.text.length);
    }
  }, [draftRequest]);

  // Pressing Reply puts the cursor in the box, so the answer can be typed straight away.
  const replyingToId = replyTo?.id ?? null;
  useEffect(() => {
    if (replyingToId) ref.current?.focus();
  }, [replyingToId]);

  const filtered = useMemo(() => {
    if (mentionQuery === null) return [];
    return mentionCandidates(mentionable, mentionQuery, currentUserId);
  }, [mentionable, mentionQuery, currentUserId]);

  const sessionOptions: MentionSession[] = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return sessions.filter((x) => x.label.toLowerCase().startsWith(q) || SESSION_TOOL_NAMES[x.tool].toLowerCase().startsWith(q));
  }, [sessions, mentionQuery]);
  const entries = useMemo(() => orderMentionEntries(filtered, sessionOptions), [filtered, sessionOptions]);

  function selectSession(x: MentionSession) {
    if (x.old) return;
    picked.current[x.tool] = x.sid;
    const ta = ref.current;
    if (!ta) return;
    const pos = ta.selectionStart;
    const before = content.slice(0, pos);
    const at = before.lastIndexOf("@");
    if (at === -1) return;
    const name = SESSION_TOOL_NAMES[x.tool];
    update(before.slice(0, at) + `@${name} ` + content.slice(pos));
    setMentionQuery(null);
    requestAnimationFrame(() => {
      ta.focus();
      const p = at + name.length + 2;
      ta.setSelectionRange(p, p);
    });
  }

  function detectMention(value: string, pos: number) {
    const match = value.slice(0, pos).match(/(?:^|[\s])@(\S*)$/);
    if (match) {
      // The @ list just opened: re-read your open sessions so a new tab shows without waiting.
      if (mentionQuery === null) refreshSessions();
      setMentionQuery(match[1]);
      setMentionIndex(0);
    } else {
      setMentionQuery(null);
    }
  }

  function selectMention(user: User) {
    const ta = ref.current;
    if (!ta) return;
    const pos = ta.selectionStart;
    const before = content.slice(0, pos);
    const at = before.lastIndexOf("@");
    if (at === -1) return;
    const name = user.full_name ?? user.email;
    update(before.slice(0, at) + `@${name} ` + content.slice(pos));
    setMentionQuery(null);
    requestAnimationFrame(() => {
      ta.focus();
      const p = at + name.length + 2;
      ta.setSelectionRange(p, p);
    });
  }

  function answerChoice(tool: string, sid: string) {
    const next = { ...answered, [tool]: sid };
    if (choice && choice.every((c) => next[c.tool])) void submit(next);
    else setAnswered(next);
  }

  async function submit(answers: Record<string, string> = {}, passOn = true) {
    const text = content.trim();
    if (!text && pics.ready === 0) return;
    // Nothing is posted until every picture is up.
    if (pics.uploading) return;
    const { refs, taken } = pics.take();
    setChoice(null);
    setAnswered({});
    // One session per tool: those picked from the @ list, then those chosen in the form.
    const chosenSids = Object.values({ ...picked.current, ...answers });
    // Empty the box now, so words typed while this one is sending are never wiped when it finishes.
    update("");
    restored.current = "";
    setPending((n) => n + 1);
    const replyId = replyTo?.id ?? null;
    const run = chain.current.then(() => send(text, { replyToMessageId: replyId, chosenSids, ...(refs.length ? { pictures: refs } : {}), ...(passOn ? {} : { passOn: false }) }));
    chain.current = run.catch(() => false);
    const result = await run.catch(() => false);
    setPending((n) => n - 1);
    // Asked which session: nothing was sent. The words come back and the form shows.
    const ok = result === true;
    if (typeof result === "object") {
      setChoice(result.needsChoice);
      pics.putBack(taken);
    }
    else if (ok) {
      setReplyTo(null);
      picked.current = {};
    }
    // A failed send puts the words back (in front of anything typed since), so nothing is lost.
    // Two sends that both fail come back in the order typed: after the words already put back.
    if (!ok && typeof result !== "object") pics.putBack(taken);
    if (!ok && text) {
      const cur = contentRef.current;
      const prefix = restored.current && cur.startsWith(restored.current) ? restored.current : "";
      const block = prefix ? `${prefix}\n${text}` : text;
      const rest = cur.slice(prefix.length).replace(/^\n/, "");
      restored.current = block;
      const next = rest.trim() ? `${block}\n${rest}` : block;
      update(next);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (choice && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setChoice(null);
      setAnswered({});
      return;
    }
    if (mentionQuery !== null && entries.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIndex((i) => (i < entries.length - 1 ? i + 1 : 0));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIndex((i) => (i > 0 ? i - 1 : entries.length - 1));
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const entry = entries[Math.min(mentionIndex, entries.length - 1)];
        if (entry.kind === "user") selectMention(entry.user);
        else selectSession(entry.session);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMentionQuery(null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  // What the server says would happen to a reply to one of your own sessions' messages, asked
  // before sending so the box can say so (the browser cannot map a message to a session itself).
  const replyToOwnSession = !!replyTo && replyTo.posted_via === "ai_session" && replyTo.author_id === currentUserId;
  const replyToId = replyToOwnSession ? replyTo!.id : null;
  const [replyCheck, setReplyCheck] = useState<{ id: string; state: ReplyTargetState | "error" } | null>(null);
  useEffect(() => {
    if (!replyToId) return;
    let cancelled = false;
    getReplyTargetState(ideaId, replyToId)
      .then((r) => !cancelled && setReplyCheck({ id: replyToId, state: r.ok ? r.state : "error" }))
      .catch(() => !cancelled && setReplyCheck({ id: replyToId, state: "error" }));
    return () => {
      cancelled = true;
    };
  }, [replyToId, ideaId]);

  // The bar above the box that says where this goes, so nothing is passed on by surprise.
  const bar = (() => {
    if (replyTo) {
      const author = people.get(replyTo.author_id);
      if (replyTo.posted_via === "ai_session") {
        const tool = parseSessionTool(replyTo.session_tool);
        const toolName = tool ? SESSION_TOOL_NAMES[tool] : "that session";
        const title = `Replying to ${quoteLabel(replyTo, people)}`;
        if (replyTo.author_id !== currentUserId) {
          const first = firstName(author?.full_name) ?? "that person";
          return { icon: "reply" as const, title, small: `Only ${first}'s own replies go to ${first}'s sessions. The team will see yours.` };
        }
        const state = replyCheck?.id === replyTo.id ? replyCheck.state : null;
        const small =
          state === null
            ? "Checking where this goes..."
            : state === "ready"
              ? `Goes to that ${toolName} session. The team sees it too.`
              : state === "closed"
                ? "That session has closed. It gets this if you resume it within 24 hours. The team sees it now."
                : state === "old"
                  ? `Only the team will see this. The VibeCodes app on that Mac needs updating before ${toolName} can get it.`
                  : state === "gone"
                    ? `Only the team will see this. ${toolName} can't be reached any more.`
                    : state === "none"
                      ? "Only the team will see this."
                      : "Could not check whether that session is still open. The team will see this.";
        return { icon: "reply" as const, title, small };
      }
      return { icon: "reply" as const, title: `Replying to ${author?.full_name ?? "someone"}`, small: replyTo.body.slice(0, 80) };
    }
    // Promise delivery only to a tool that has a session to deliver to, and say nothing about
    // sessions to a person who cannot use them (no session ever, or only an old Mac app).
    const names = sessionsOffered
      ? extractToolMentions(content, mentionable)
          .filter((t) => sessions.some((x) => x.tool === t && !x.old))
          .map((t) => SESSION_TOOL_NAMES[t])
      : [];
    if (names.length > 0) return { icon: "session" as const, title: `Goes to ${names.join(" and ")}`, small: "The team sees it too." };
    return null;
  })();

  return (
    <div className="shrink-0 border-t border-zinc-800 p-3">
      {bar && (
        <div
          data-testid={replyTo ? "replying-to" : "goes-to"}
          className="mb-2 flex items-start gap-2 rounded-md border border-l-2 border-zinc-800 border-l-[#8e51ff] bg-[#111113] px-2 py-1.5 text-zinc-400"
        >
          {bar.icon === "reply" ? <Reply className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> : <SquareTerminal className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />}
          <div className="min-w-0 flex-1">
            <b className="block truncate text-xs font-medium text-zinc-200">{bar.title}</b>
            <small data-testid="goes-to-line" className="block text-[11px] leading-snug text-zinc-400">
              {bar.small}
            </small>
          </div>
          {replyTo && (
            <button type="button" aria-label="Cancel reply" onClick={() => setReplyTo(null)} className="shrink-0 text-zinc-400 hover:text-zinc-100">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
      <div className="relative">
        {choice && (
          <div role="group" aria-label="Which session" data-testid="session-choice" className="absolute bottom-full left-0 z-50 mb-1 w-[272px] max-w-full rounded-lg border bg-popover p-1 shadow-md">
            {choice.filter((c) => !answered[c.tool]).map((c) => (
              <div key={c.tool}>
                <div className="px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Which {SESSION_TOOL_NAMES[c.tool]} is this for?</div>
                {c.options.map((o) => (
                  <button
                    key={o.sid}
                    type="button"
                    onClick={() => answerChoice(c.tool, o.sid)}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm transition-colors hover:bg-accent/50"
                  >
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-violet-500/15 text-violet-300">
                      <SquareTerminal className="h-3 w-3" />
                    </span>
                    <div className="flex flex-col leading-tight">
                      <span>{SESSION_TOOL_NAMES[c.tool]}</span>
                      <span className="text-[11px] text-muted-foreground">{sessionDetail(o.label, c.tool, null)}</span>
                    </div>
                  </button>
                ))}
              </div>
            ))}
            <div className="mt-1 border-t border-border pt-1">
              <button
                type="button"
                onClick={() => void submit({}, false)}
                className="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm transition-colors hover:bg-accent/50"
              >
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-zinc-700/50 text-zinc-300">
                  <X className="h-3 w-3" />
                </span>
                <div className="flex flex-col leading-tight">
                  <span>Don&apos;t pass it on</span>
                  <span className="text-[11px] text-muted-foreground">Just post it in the chat</span>
                </div>
              </button>
            </div>
          </div>
        )}
        {mentionQuery !== null && (
          <MentionAutocomplete
            filteredMembers={filtered}
            selectedIndex={mentionIndex}
            onSelect={selectMention}
            peopleFirst
            sessions={sessionOptions}
            onSelectSession={selectSession}
          />
        )}
        <div className="flex items-end gap-2 rounded-lg border border-zinc-700 bg-zinc-900 p-2">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            onClick={() => fileInput.current?.click()}
            aria-label="Add pictures"
            title="Add pictures"
            className="h-8 w-8 shrink-0 text-zinc-300"
          >
            <ImagePlus className="h-4 w-4" />
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept={PICTURE_ACCEPT}
            multiple
            hidden
            data-testid="chat-picture-input"
            onChange={(e) => {
              pics.add(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
          {pics.items.length > 0 && (
            <div className="flex flex-wrap gap-1.5" data-testid="pending-pictures">
              {pics.items.map((p) => (
                <div
                  key={p.id}
                  title={`${p.name} · ${formatSize(p.size)}${p.error ? ` · ${p.error}` : ""}`}
                  className={cn("relative h-14 w-14 shrink-0 overflow-hidden rounded-md border bg-[#111113]", p.status === "error" ? "border-red-400/60" : "border-zinc-700")}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- local preview of the chosen file */}
                  <img src={p.previewUrl} alt={p.name} className="h-full w-full object-cover" />
                  {p.status === "uploading" && (
                    <span className="absolute inset-0 flex items-center justify-center bg-zinc-950/60 text-zinc-100" role="status" aria-label={`Uploading ${p.name}`}>
                      <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                    </span>
                  )}
                  {p.status === "error" && (
                    <button type="button" onClick={() => pics.retry(p.id)} aria-label={`Try ${p.name} again`} className="absolute inset-0 flex items-center justify-center bg-zinc-950/60 text-[10px] text-red-200">
                      Try again
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => pics.remove(p.id)}
                    aria-label={`Remove ${p.name}`}
                    className="absolute right-0.5 top-0.5 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-zinc-950/85 text-zinc-200"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            ref={ref}
            value={content}
            maxLength={TEAM_CHAT_MAX_LENGTH}
            rows={2}
            placeholder={
              sessionsOffered
                ? `Message your team or @${SESSION_TOOL_NAMES[canMessageSessions ? openTools(sessions)[0] : launchTool]}...`
                : "Message your team..."
            }
            aria-label="Message the team"
            onChange={(e) => {
              update(e.target.value);
              detectMention(e.target.value, e.target.selectionStart);
            }}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length === 0) return;
              // A paste that carries pictures adds them; any text in the same paste is left alone.
              if (!e.clipboardData.getData("text")) e.preventDefault();
              pics.add(files);
            }}
            title="Type #42 to link a card"
            className="max-h-32 min-h-[2.5rem] flex-1 resize-none bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          {pics.problems.map((t) => (
            <p key={t} role="alert" className="flex items-start gap-1.5 text-xs leading-snug text-red-300">
              <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{t}</span>
            </p>
          ))}
          {pics.failures.map((f) => (
            <p key={f.id} role="alert" className="flex items-start gap-1.5 text-xs leading-snug text-red-300">
              <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{f.text}</span>
              <button type="button" onClick={() => pics.retry(f.id)} className="ml-1 font-medium underline underline-offset-2 hover:text-red-200">
                Try again
              </button>
            </p>
          ))}
          </div>
          <Button size="icon" onClick={() => void submit()} disabled={(!content.trim() && pics.ready === 0) || pics.uploading || pics.failed} aria-label="Send message" className="h-8 w-8 shrink-0">
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </Button>
        </div>
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-zinc-500">
        <span>Enter to send · Shift+Enter for a new line · paste or drop pictures</span>
        {content.length >= COUNTER_FROM && (
          <span className={content.length >= TEAM_CHAT_MAX_LENGTH ? "text-red-400" : undefined}>
            {content.length}/{TEAM_CHAT_MAX_LENGTH}
          </span>
        )}
      </div>
    </div>
  );
}

type SearchView =
  | { kind: "none" }
  | { kind: "results" }
  | { kind: "context"; id: string; rows: TeamChatMessageRow[] | null };

export function SearchPane({ onClose }: { onClose: () => void }) {
  const { ideaId, people } = useTeamChat();
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [hits, setHits] = useState<TeamChatSearchHit[]>([]);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [more, setMore] = useState(false);
  const [view, setView] = useState<SearchView>({ kind: "none" });

  async function run(q: string, before?: string) {
    setState("loading");
    try {
      const rows = await searchTeamChat(ideaId, q, before ?? null);
      setHits((prev) => (before ? [...prev, ...rows] : rows));
      setMore(rows.length >= 20);
      setState("ready");
    } catch (e) {
      setState("error");
      toast.error(errMsg(e, "Search failed"));
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setSubmitted(q);
    setView({ kind: "results" });
    void run(q);
  }

  async function openContext(id: string) {
    // Show the loading state at once: the lookup can take a couple of seconds.
    setView({ kind: "context", id, rows: null });
    try {
      const rows = await getTeamChatContext(ideaId, id);
      setView((cur) => (cur.kind === "context" && cur.id === id ? { kind: "context", id, rows } : cur));
    } catch (e) {
      setView((cur) => (cur.kind === "context" && cur.id === id ? { kind: "results" } : cur));
      toast.error(errMsg(e, "Could not load that message"));
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form onSubmit={submit} className="flex shrink-0 items-center gap-2 border-b border-zinc-800 p-3">
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search this chat"
          aria-label="Search this chat"
          className="h-8 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 text-sm text-zinc-100 focus:outline-none focus:ring-1 focus:ring-ring"
        />
        <Button type="submit" size="sm" disabled={!query.trim() || state === "loading"}>Search</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>Close</Button>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto py-2">
        {view.kind === "context" ? (
          <>
            <button
              type="button"
              onClick={() => setView({ kind: "results" })}
              className="mb-2 flex items-center gap-1 px-3 text-xs text-blue-400 hover:underline"
            >
              <ArrowLeft className="h-3 w-3" /> Back to results
            </button>
            {view.rows === null ? (
              <p role="status" className="flex items-center justify-center gap-2 px-4 py-6 text-sm text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading the message...
              </p>
            ) : (
              <MessageList items={view.rows} highlightId={view.id} readOnly />
            )}
          </>
        ) : view.kind === "none" ? (
          <p className="px-4 py-6 text-center text-sm text-zinc-500">
            Search every message ever sent in this project&apos;s chat, newest matches first.
          </p>
        ) : state === "loading" && hits.length === 0 ? (
          <p className="flex items-center justify-center gap-2 px-4 py-6 text-sm text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Searching...
          </p>
        ) : state === "error" && hits.length === 0 ? (
          <div className="px-4 py-6 text-center text-sm text-red-400">
            Search failed.{" "}
            <button type="button" className="underline" onClick={() => void run(submitted)}>Try again</button>
          </div>
        ) : hits.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-zinc-500">No messages match &quot;{submitted}&quot;.</p>
        ) : (
          <>
            {hits.map((h) => {
              const author = people.get(h.author_id);
              return (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => void openContext(h.id)}
                  className="block w-full px-3 py-2 text-left hover:bg-zinc-800/50"
                >
                  <div className="flex items-baseline gap-2 text-xs text-zinc-400">
                    <span className="font-medium text-zinc-200">
                      {h.posted_via === "ai_session" && parseSessionTool(h.session_tool)
                        ? `${sessionLabel({ tool: parseSessionTool(h.session_tool), ownerName: author?.full_name })} (AI)`
                        : (author?.full_name ?? "Someone")}
                    </span>
                    <span>{dayLabel(h.created_at)} {timeLabel(h.created_at)}</span>
                  </div>
                  <p className="text-sm text-zinc-300">
                    {splitSnippet(h.snippet).map((p, i) =>
                      p.hit ? (
                        <mark key={i} className="rounded bg-amber-500/30 px-0.5 text-amber-100">{p.text}</mark>
                      ) : (
                        <span key={i}>{p.text}</span>
                      )
                    )}
                  </p>
                </button>
              );
            })}
            {more && (
              <div className="p-3 text-center">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={state === "loading"}
                  onClick={() => void run(submitted, hits[hits.length - 1]?.created_at)}
                >
                  {state === "loading" ? "Loading..." : "Show more matches"}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export const CHAT_PANEL_WIDTH_PX = 380;

/** The empty chat when you have a session open that can take a message (the approved design). */
function EmptyChatGuide({
  onlyMe,
  tools,
  sessionCount,
  onWrite,
  launch,
}: {
  onlyMe: boolean;
  tools: (typeof TOOL_ORDER)[number][];
  sessionCount: number;
  onWrite: (text: string) => void;
  /**
   * Only when no session is open: offers to start one. `tool` is the tool the launch will start;
   * `button` is the board's own launch button (absent where this person cannot launch from here).
   */
  launch?: { tool: (typeof TOOL_ORDER)[number]; button: React.ReactNode };
}) {
  const names = tools.map((t) => `@${SESSION_TOOL_NAMES[t]}`);
  const nameList = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0];
  const where =
    tools.length > 1
      ? "It goes to the matching session you have open on this project."
      : sessionCount > 1
        ? `It goes to one of your open ${SESSION_TOOL_NAMES[tools[0]]} sessions, and you choose which before it is sent.`
        : "It goes to the session you have open on this project.";
  return (
    <div className="px-4 py-3" data-testid="chat-empty-guide">
      <h3 className="mb-3.5 text-sm font-semibold text-zinc-100">What you can do here</h3>
      <ul className="m-0 list-none space-y-[18px] p-0">
        <li className="flex gap-3">
          <SquareTerminal className="mt-0.5 h-4 w-4 shrink-0 text-violet-400" aria-hidden="true" />
          <div>
            <b className="text-[13px] font-semibold text-zinc-100">Ask your AI session</b>
            {launch ? (
              <p className="mb-2 mt-0.5 text-[13px] text-zinc-400">
                You don&apos;t have one open on this project. Start one, then type{" "}
                <code className="rounded bg-zinc-800 px-1 text-zinc-200">@{SESSION_TOOL_NAMES[launch.tool]}</code> here to message it.
              </p>
            ) : (
              <p className="mb-2 mt-0.5 text-[13px] text-zinc-400">
                Type <code className="rounded bg-zinc-800 px-1 text-zinc-200">{nameList}</code> and your question. {where}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {launch?.button}
              {tools.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => onWrite(`@${SESSION_TOOL_NAMES[t]} `)}
                  className="min-h-10 rounded-md border border-zinc-700 px-3 text-xs font-medium text-zinc-100 hover:bg-zinc-800 sm:min-h-8"
                >
                  Write to @{SESSION_TOOL_NAMES[t]}
                </button>
              ))}
            </div>
          </div>
        </li>
        <li className="flex gap-3">
          <Users className="mt-0.5 h-4 w-4 shrink-0 text-blue-400" aria-hidden="true" />
          <div>
            <b className="text-[13px] font-semibold text-zinc-100">Talk to your team</b>
            <p className="mt-0.5 text-[13px] text-zinc-400">
              {onlyMe
                ? "You're the only person on this team so far. Invite people from the project page."
                : "No messages yet. Say hello, or @mention an agent to ask it something. Agents can read and post here too."}
            </p>
          </div>
        </li>
      </ul>
    </div>
  );
}

export function TeamChatPanel({ ideaTitle, launchInfo }: { ideaTitle?: string; launchInfo?: ChatLaunchInfo }) {
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const {
    currentUserId, open, setOpen, messages, loadState, hasMore, loadingMore, loadOlder, reload, summary, summaryFailed,
    newFromId, focusMessageId, setFocusMessageId, mentionable, reportAtNewest, ideaId,
    canMessageSessions, sessionsOffered, sessions, requestDraft,
  } = useTeamChat();
  const launchTool = useViewerTerminalAgent() ?? "claude";
  const telegram = useTelegramPanelInfo(ideaId, open);
  const me = currentUserId;
  const [searching, setSearching] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const prevCount = useRef(0);
  // The list element and newest message the last pass looked at. The list is new the first time
  // messages are really on screen: when the panel opens, when search closes, and when the first
  // load finishes (the element exists earlier, but shows "Loading messages..."). It starts at the
  // top, so these refs (which outlive it) must not decide whether to scroll.
  const builtFor = useRef<HTMLElement | null>(null);
  const lastId = useRef<string | null>(null);

  // From 768px up the panel sits beside the board, not over it (from 1024px it runs the full
  // window height and the terminal dock stops at its left edge; below that it sits above the dock): the board page reserves this
  // much room on its right (see the board page's root) so columns, the Launch button and the
  // Chat button stay in view. Below 768px the panel fills the screen and the board page
  // ignores the variable.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    root.style.setProperty("--vc-chat-inset", `${CHAT_PANEL_WIDTH_PX}px`);
    // On a phone the panel covers the terminal: let go of its keyboard focus so typing in the
    // chat never reaches the terminal. Nothing is torn down; only focus moves.
    if (window.innerWidth < 768) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.classList.contains("xterm-helper-textarea")) {
        active.blur();
      }
    }
    return () => {
      root.style.removeProperty("--vc-chat-inset");
    };
  }, [open]);

  // Escape closes the panel (the composer's own Escape handling runs first).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  // Scroll to the newest message. A newly built list always starts there; your own new message
  // always scrolls there; someone else's only does if the reader was already at the bottom; a
  // link to a message goes to that message; "Load older" (nothing new at the end) keeps its place.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || searching || loadState !== "ready") {
      // Search, "Loading messages..." or the error text is showing, not the messages.
      builtFor.current = null;
      reportAtNewest(false);
      return;
    }
    if (messages.length === 0) {
      // An empty chat has no list yet; the first message to arrive starts it at the newest.
      builtFor.current = null;
      prevCount.current = 0;
      lastId.current = null;
      reportAtNewest(true);
      return;
    }
    const fresh = builtFor.current !== el;
    builtFor.current = el;
    const newest = messages[messages.length - 1];
    const newestId = newest?.id ?? null;
    const gotNewest = newestId !== lastId.current;
    if (focusMessageId) {
      const target = document.getElementById(`chat-msg-${focusMessageId}`);
      if (target) {
        target.scrollIntoView({ block: "center" });
        prevCount.current = messages.length;
        lastId.current = newestId;
        reportAtNewest(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
        return;
      }
    }
    // An AI session's post under my name is not "mine": it must not pull me down the list.
    const mine = gotNewest && newest.author_id === me && newest.posted_via !== "ai_session";
    if (fresh || mine || (gotNewest && stickRef.current) || prevCount.current === 0) {
      el.scrollTop = el.scrollHeight;
      stickRef.current = true;
    }
    prevCount.current = messages.length;
    lastId.current = newestId;
    reportAtNewest(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  }, [messages, loadState, open, searching, focusMessageId, me, reportAtNewest]);

  useEffect(() => {
    if (!focusMessageId) return;
    const t = window.setTimeout(() => setFocusMessageId(null), 4000);
    return () => window.clearTimeout(t);
  }, [focusMessageId, setFocusMessageId]);

  if (!open) return null;

  const teamPeople = mentionable.filter((m) => !m.is_bot).length;
  const here = summary?.here ?? [];
  const hereIds = new Set(here.map((u) => u.id));
  const agents = mentionable.filter((m) => m.is_bot);
  const agentCount = summary?.agentCount ?? agents.length;
  const onlyMe = teamPeople <= 1;
  // The pile of faces is the whole team, people here now first, each with a green dot.
  const pile = [...mentionable.filter((m) => !m.is_bot)].sort(
    (a, b) => Number(hereIds.has(b.id)) - Number(hereIds.has(a.id))
  );
  const lastAway = summary?.away.find((u) => !hereIds.has(u.id) && u.id !== currentUserId);

  return (
    <aside
      aria-label="Chat"
      onDragEnter={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        window.dispatchEvent(new CustomEvent("vc-chat-drop", { detail: Array.from(e.dataTransfer.files) }));
      }}
      className="fixed inset-x-0 top-0 bottom-0 md:bottom-[var(--vc-term-dock-inset,0px)] lg:bottom-0 z-[60] flex flex-col border-zinc-800 bg-zinc-950 shadow-2xl md:z-40 md:inset-x-auto md:right-0 md:top-16 md:w-[380px] md:border-l"
    >
      <header className="shrink-0 border-b border-zinc-800 px-3 py-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Back to the board"
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 md:hidden"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <MessageSquare className="hidden h-4 w-4 text-zinc-300 md:block" />
          <h2 className="min-w-0 truncate text-sm font-semibold text-zinc-100">
            Chat
            {ideaTitle && (
              <span className="font-normal text-zinc-400 md:hidden">
                {" "}
                · {ideaTitle}
              </span>
            )}
          </h2>
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => setSearching((s) => !s)}
              aria-label="Search this chat"
              aria-pressed={searching}
              className={cn("rounded p-1.5 text-zinc-400 hover:bg-zinc-800", searching && "bg-zinc-800 text-zinc-100")}
            >
              <Search className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close chat"
              className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="mt-1.5 flex items-center gap-2 text-xs text-zinc-400">
          {pile.length > 0 && (
            <div className="flex -space-x-1.5" data-testid="chat-people-pile">
              {pile.slice(0, 5).map((u) => (
                <span key={u.id} className="relative" title={u.full_name ?? undefined}>
                  <Person user={u} size="h-5 w-5" />
                  {hereIds.has(u.id) && (
                    <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-1 ring-zinc-950" />
                  )}
                </span>
              ))}
            </div>
          )}
          <span>
            {summaryFailed
              ? "Could not check who is here"
              : here.length > 0
                ? `${here.length} here now`
                : "Nobody else is here right now"}
            {lastAway && summary && !summaryFailed && (
              <span className="text-zinc-500">
                {" · "}
                {(lastAway.full_name ?? "Someone").split(" ")[0]} was here{" "}
                {formatDistanceToNowStrict(new Date(lastAway.last_seen_at), { addSuffix: true })}
              </span>
            )}
          </span>
        </div>
        <div className="mt-1 flex items-center gap-1.5 text-xs text-zinc-400">
          {agents.length > 0 && (
            <div className="flex -space-x-1" data-testid="chat-agents-pile">
              {agents.slice(0, 3).map((a) => (
                <span key={a.id} className="relative" title={a.full_name ?? undefined}>
                  <Person user={a} size="h-4 w-4" />
                  <span className="absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-emerald-500 ring-1 ring-zinc-950" />
                </span>
              ))}
            </div>
          )}
          <span>
            {agentCount === 0
              ? "No AI agents on this project yet."
              : `${agentCount} AI ${agentCount === 1 ? "agent" : "agents"} on this project can read and post here.`}
          </span>
        </div>
        <p className="mt-1 flex items-center gap-1 text-[11px] text-zinc-500">
          <Lock className="h-3 w-3" /> Only the {teamPeople} {teamPeople === 1 ? "person" : "people"} on this project&apos;s team, and its agents, can see this chat.{telegramCountText(telegram.count)}
        </p>
        <TelegramPanelLine ideaId={ideaId} ideaTitle={ideaTitle} info={telegram} />
      </header>

      {searching ? (
        <SearchPane onClose={() => setSearching(false)} />
      ) : (
        <>
          <div
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              reportAtNewest(loadState === "ready" && stickRef.current);
            }}
            className="min-h-0 flex-1 overflow-y-auto py-2"
          >
            {loadState === "loading" || loadState === "idle" ? (
              <p className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading messages...
              </p>
            ) : loadState === "error" ? (
              <div className="px-4 py-8 text-center text-sm text-red-400">
                Could not load the chat.{" "}
                <button type="button" className="underline" onClick={reload}>Try again</button>
              </div>
            ) : messages.length === 0 ? (
              sessionsOffered ? (
                <EmptyChatGuide
                  onlyMe={onlyMe}
                  tools={openTools(sessions)}
                  sessionCount={sessions.filter((x) => !x.old).length}
                  onWrite={requestDraft}
                  launch={
                    canMessageSessions
                      ? undefined
                      : {
                          tool: launchTool,
                          button: launchInfo && (
                            <LaunchClaudeCodeButton
                              variant="board"
                              appearance="chat-guide"
                              ideaId={ideaId}
                              ideaTitle={ideaTitle ?? ""}
                              ideaGithubUrl={launchInfo.ideaGithubUrl}
                              recordedProjectPaths={launchInfo.recordedProjectPaths}
                            />
                          ),
                        }
                  }
                />
              ) : (
                <div className="px-6 py-8 text-center text-sm text-zinc-400">
                  <p className="font-medium text-zinc-200">
                    {onlyMe ? "You're the only person on this team so far." : "No messages yet."}
                  </p>
                  <p className="mt-1">
                    {onlyMe
                      ? "Invite people from the project page. Meanwhile, @mention an agent to ask it something: agents can read and post here too."
                      : "Say hello, or @mention an agent to ask it something. Agents can read and post here too."}
                  </p>
                </div>
              )
            ) : (
              <>
                {hasMore && (
                  <div className="pb-2 text-center">
                    <Button size="sm" variant="ghost" disabled={loadingMore} onClick={() => void loadOlder()}>
                      {loadingMore ? "Loading..." : "Load older messages"}
                    </Button>
                  </div>
                )}
                <MessageList items={messages} highlightId={focusMessageId} newFromId={newFromId} />
              </>
            )}
          </div>
          <Composer />
        </>
      )}
      {dragging && (
        <div
          data-testid="chat-drop-overlay"
          className="pointer-events-none absolute inset-2 z-[3] flex flex-col items-center justify-center gap-2 rounded-[10px] border-2 border-dashed border-[#8e51ff] bg-zinc-950/90 p-5 text-center text-zinc-100"
        >
          <ImagePlus className="h-5 w-5" />
          <b className="font-semibold">Drop pictures to add them</b>
          <small className="text-xs text-zinc-400">Up to 10 at a time · PNG, JPEG, GIF or WebP</small>
        </div>
      )}
    </aside>
  );
}
