"use client";

import { countsAsUnread } from "@/lib/team-chat/unread";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import type { PictureRef } from "@/lib/team-chat/pictures-server";
import {
  getTeamChatSummary,
  loadTeamChat,
  sendTeamChatMessage,
  editTeamChatMessage,
  deleteTeamChatMessage,
  touchTeamChat,
  listMyChatSessions,
  getMyChatAppGuess,
  getChatSessionNames,
  type SendChoice,
  type TeamChatSummary,
} from "@/actions/team-chat";
import { readBoardLoad, boardIdeaIdFromPath } from "@/lib/board-load-reads-client";
import type { TeamChatMessageRow } from "@/lib/team-chat/post";
import { MAX_HELD_IDS, tsKey, type ReadClaim } from "@/lib/team-chat/read-state";
import type { User, TeamChatHandover } from "@/types";

export interface ChatSession {
  sid: string;
  tool: "claude" | "codex" | "antigravity";
  label: string;
  machine: string | null;
  /** The Mac app on that session is too old to take a message. */
  old: boolean;
}

export type ChatLoadState = "idle" | "loading" | "ready" | "error";

export interface ChatCard {
  id: string;
  number: number;
  title: string;
}

interface TeamChatContextValue {
  ideaId: string;
  currentUserId: string;
  isOwner: boolean;
  people: Map<string, User>;
  mentionable: User[];
  cards: ChatCard[];
  open: boolean;
  setOpen: (open: boolean) => void;
  messages: TeamChatMessageRow[];
  loadState: ChatLoadState;
  hasMore: boolean;
  loadingMore: boolean;
  unread: number;
  summary: TeamChatSummary | null;
  summaryFailed: boolean;
  /** First message that was unread when the panel opened (for the "New" line). */
  newFromId: string | null;
  focusMessageId: string | null;
  setFocusMessageId: (id: string | null) => void;
  reload: () => void;
  loadOlder: () => Promise<void>;
  /** true = sent, false = failed (already toasted), or the sessions to choose between. */
  send: (body: string, opts?: { replyToMessageId?: string | null; chosenSids?: string[]; passOn?: boolean; pictures?: PictureRef[] }) => Promise<boolean | { needsChoice: SendChoice[] }>;
  edit: (id: string, body: string) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  upsertMessages: (rows: TeamChatMessageRow[]) => void;
  /**
   * The panel tells the provider whether the reader is looking at the newest message. Unread
   * clears only then (acceptance check A6.1), and again whenever they scroll back down.
   */
  reportAtNewest: (atNewest: boolean) => void;
  /** Your own hand-overs, newest state per message (only yours: the row rule hides the rest). */
  handovers: Map<string, TeamChatHandover[]>;
  /** Your open sessions on this project (empty for people who have none). */
  sessions: ChatSession[];
  /**
   * Read the open sessions again now (at most once every few seconds), so a session opened since
   * the last minute's read shows in the @ list as soon as you type "@" (card 1158 follow-up).
   */
  refreshSessions: () => void;
  /** The tab name behind each AI session reply, by message id, for the reply's sign-off. */
  sessionNames: Map<string, string>;
  /**
   * True when one of your open sessions can really take a message from here (its Mac app is new
   * enough). Everything that promises messaging a session is gated on this. With no session open
   * there is no app version to check, so it is false.
   */
  canMessageSessions: boolean;
  /**
   * True when the chat may TALK about messaging sessions: a session of yours can take a message
   * now, or none is open and your most recently used Mac app was new enough (a guess from the
   * server; see getMyChatAppGuess). The pointer, the hover text, the message-box wording and the
   * empty-chat guide all follow this one value, so they do not flicker as sessions open and close.
   * With a session open, that session's own app version decides (canMessageSessions).
   */
  sessionsOffered: boolean;
  /** A request to put words in the message box ("Write to @Claude"). It sends nothing. */
  draftRequest: { text: string; n: number } | null;
  requestDraft: (text: string) => void;
  /** The message being replied to, if any. */
  replyTo: TeamChatMessageRow | null;
  setReplyTo: (m: TeamChatMessageRow | null) => void;
}

const Ctx = createContext<TeamChatContextValue | null>(null);

export function useTeamChat(): TeamChatContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useTeamChat must be used inside TeamChatProvider");
  return v;
}

const HEARTBEAT_MS = 60_000;
/** Typing "@" re-reads your open sessions, but not more often than this. */
const SESSIONS_REFRESH_GAP_MS = 5_000;
/** Tab names are asked for at most this many replies at a time (the server's own cap). */
const NAMES_BATCH = 200;
/** A reply that comes back unnamed is asked once more after this long. */
const NAME_RETRY_MS = 3_000;
const NAME_TRIES = 2;
// A summary read this recently is not read again by the closed-chat beat (card 1174, stage 2):
// the tab-focus beat right after load repeated the read the page had just made. The 60s timer
// and every other refresh still read as before.
const SUMMARY_FRESH_MS = 15_000;
/** Pages of 50 fetched to fill a gap, at most; a gap longer than this is left as history. */
const MAX_FILL_PAGES = 10;
/** Unresolved gap checks in a row before the browser stops trying to fill one. */
const MAX_FILL_TRIES = 3;

function oldestOf(rows: TeamChatMessageRow[]): TeamChatMessageRow | undefined {
  return mergeMessages([], rows)[0];
}

function errMsg(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export function mergeMessages(current: TeamChatMessageRow[], incoming: TeamChatMessageRow[]): TeamChatMessageRow[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) =>
    a.created_at === b.created_at ? a.id.localeCompare(b.id) : a.created_at < b.created_at ? -1 : 1
  );
}

interface ProviderProps {
  ideaId: string;
  currentUserId: string;
  isOwner: boolean;
  mentionable: User[];
  cards: ChatCard[];
  children: React.ReactNode;
}

/**
 * On a board page, the first chat lookups come from the board's single load call
 * (card 1174, stage 2). Returns undefined when this lookup must ask the server itself.
 */
function takeFirstLoad<K extends "chatSummary" | "chatSessions" | "chatAppGuess">(ideaId: string, key: K) {
  if (typeof window === "undefined" || boardIdeaIdFromPath(window.location.pathname) !== ideaId) {
    return Promise.resolve(undefined);
  }
  return readBoardLoad(ideaId, key);
}

export function TeamChatProvider({ ideaId, currentUserId, isOwner, mentionable, cards, children }: ProviderProps) {
  const storageKey = `vc-team-chat-open:${ideaId}`;
  const [open, setOpenState] = useState(false);
  const [messages, setMessages] = useState<TeamChatMessageRow[]>([]);
  const [loadState, setLoadState] = useState<ChatLoadState>("idle");
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unread, setUnread] = useState(0);
  const [summary, setSummary] = useState<TeamChatSummary | null>(null);
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [newFromId, setNewFromId] = useState<string | null>(null);
  const [focusMessageId, setFocusMessageId] = useState<string | null>(null);
  const [handoverRows, setHandoverRows] = useState<TeamChatHandover[]>([]);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const loadSessionsRef = useRef<(() => Promise<void>) | null>(null);
  const lastSessionsRefresh = useRef(0);
  // The list of open sessions has been read at least once (an empty list is only "none open" then).
  const [sessionsKnown, setSessionsKnown] = useState(false);
  // The last good answer about the Mac app from the person's newest session. Kept when a later
  // read fails, so the wording does not flip back and forth on a bad connection.
  const [appGuess, setAppGuess] = useState(false);
  const [replyTo, setReplyTo] = useState<TeamChatMessageRow | null>(null);
  const [draftRequest, setDraftRequest] = useState<{ text: string; n: number } | null>(null);
  const requestDraft = useCallback((text: string) => setDraftRequest((d) => ({ text, n: (d?.n ?? 0) + 1 })), []);
  const openRef = useRef(false);
  const lastReadRef = useRef<string | null>(null);
  const atNewestRef = useRef(false);
  const messagesRef = useRef<TeamChatMessageRow[]>([]);
  messagesRef.current = messages;
  // The oldest message of the block held without gaps. Messages older than this are history: a
  // chat opened with a long unread backlog still clears it (the server does not check below it).
  const floorRef = useRef<string | null>(null);
  // Gap checks in a row that were not resolved by a load; stops a gap that cannot be filled from
  // being retried for ever.
  const fillTriesRef = useRef(0);
  // A gap was too long to fill. Nothing is marked read for the rest of this visit (the number
  // stays honest); a reload starts clean.
  const gapUnfilledRef = useRef(false);
  // Counts completed read marks, so a slow beat does not put an older unread number back.
  const readEpochRef = useRef(0);
  const loadLatestRef = useRef<(opts?: { mark?: boolean; reachBack?: string | null }) => Promise<boolean>>(
    async () => false
  );
  // Set after the first successful load. From then on, loads run in the background: the list
  // stays on screen and the state stays "ready" (a swap to "Loading messages..." would empty the
  // list and throw the reader back to the top).
  const loadedOnceRef = useRef(false);
  // A background refresh failed and nothing has fetched since; opening the chat tries again.
  const staleRef = useRef(false);

  const people = useMemo(() => new Map(mentionable.map((u) => [u.id, u])), [mentionable]);

  // Set when someone else's message lands while the chat is closed, so a count that was being
  // fetched at that moment (and so may not include it) is fetched once more.
  const liveWhileCountingRef = useRef(false);

  // When the summary was last asked for (0 after a failure, so the next beat retries).
  const summaryAskedAtRef = useRef(0);

  const refreshSummary = useCallback(async (): Promise<TeamChatSummary | null> => {
    const run = async (canRetry: boolean): Promise<TeamChatSummary | null> => {
      liveWhileCountingRef.current = false;
      summaryAskedAtRef.current = Date.now();
      try {
        const s = (await takeFirstLoad(ideaId, "chatSummary")) ?? (await getTeamChatSummary(ideaId));
        if (canRetry && liveWhileCountingRef.current && !openRef.current) return run(false);
        setSummary(s);
        setSummaryFailed(false);
        lastReadRef.current = s.lastReadAt;
        if (!openRef.current) setUnread(s.unreadCount);
        if (!s.lastReadAt) {
          // First visit: create the read row now so nothing already posted shows as unread.
          lastReadRef.current = new Date().toISOString();
          // No message id: this only creates the read row (stamped now by the database).
          touchTeamChat(ideaId).catch(() => undefined);
        }
        return s;
      } catch {
        summaryAskedAtRef.current = 0;
        setSummaryFailed(true);
        return null;
      }
    };
    return run(true);
  }, [ideaId]);

  // Adds messages to the list and to the ref in one step. The ref is what read marking uses,
  // and it must include a message the moment it arrives, not at the next render.
  const hold = useCallback((rows: TeamChatMessageRow[]) => {
    messagesRef.current = mergeMessages(messagesRef.current, rows);
    setMessages((prev) => mergeMessages(prev, rows));
  }, []);

  // What this browser says it holds, for the server to check. Undefined when it holds nothing.
  const buildClaim = useCallback((mark: boolean): ReadClaim | undefined => {
    const held = messagesRef.current;
    if (held.length === 0) return undefined;
    const sent = held.slice(-MAX_HELD_IDS);
    const floor = floorRef.current;
    const floorId =
      floor && sent.some((m) => m.id === floor) ? floor : floor || held.length > MAX_HELD_IDS ? sent[0].id : null;
    return { upToMessageId: held[held.length - 1].id, heldIds: sent.map((m) => m.id), floorId, mark };
  }, []);

  // Marks read what this browser holds, as far as the server agrees it is gap-free. A tab that is
  // hidden marks nothing, whichever way this was reached. If the server finds a message in the
  // way that was not loaded, load it and try once more; the unread number stays until it is read.
  const markRead = useCallback(
    async (canRetry = true): Promise<void> => {
      if (document.visibilityState !== "visible" || gapUnfilledRef.current) return;
      const claim = buildClaim(true);
      if (!claim) return;
      try {
        const res = await touchTeamChat(ideaId, claim);
        if (res.gap) {
          if (canRetry && fillTriesRef.current < MAX_FILL_TRIES) {
            fillTriesRef.current += 1;
            const filled = await loadLatestRef.current({ mark: false, reachBack: res.missingAt });
            // The load takes time: only mark if the chat is still open and still at the newest
            // message (markRead itself re-checks that the tab is visible).
            if (filled && openRef.current && atNewestRef.current) await markRead(false);
          }
          return;
        }
        fillTriesRef.current = 0;
        readEpochRef.current += 1;
        setUnread(0);
        // Later "New" lines count only what arrived after this point (server time, not ours).
        const newest = messagesRef.current.find((m) => m.id === claim.upToMessageId);
        if (newest && (!lastReadRef.current || tsKey(newest.created_at) > tsKey(lastReadRef.current))) {
          lastReadRef.current = newest.created_at;
        }
      } catch {
        // The read time is not saved and the badge stays. The next heartbeat (while the reader is
        // still at the newest message) saves it and clears the number.
      }
    },
    [ideaId, buildClaim]
  );

  const loadLatest = useCallback(
    async (opts?: { mark?: boolean; reachBack?: string | null }): Promise<boolean> => {
      const background = loadedOnceRef.current;
      const prevNewest = messagesRef.current[messagesRef.current.length - 1];
      if (!background) setLoadState("loading");
      try {
        const first = await loadTeamChat(ideaId);
        let fetched = first;
        let page = first;
        let oldest = oldestOf(first);
        // More than one page missed: the latest page does not reach back to what is held, so
        // fetch older pages until it does (or the cap is reached, then the rest is history).
        // How far back to reach: the server's first missing message, else the newest held one.
        const reachBack = opts?.reachBack ?? prevNewest?.created_at ?? null;
        const reaches = () => !reachBack || page.length < 50 || !oldest || tsKey(oldest.created_at) <= tsKey(reachBack);
        let pages = 1;
        while (background && !reaches() && pages < MAX_FILL_PAGES) {
          page = await loadTeamChat(ideaId, oldest!.created_at);
          pages += 1;
          fetched = fetched.concat(page);
          oldest = oldestOf(fetched);
        }
        // The ref is current before React renders: the read time below is taken from it.
        hold(fetched);
        // Opened (or an empty chat refreshed): older history is not checked. A gap that could not be
        // filled stays a gap, so nothing newer than it is marked read, and nothing is retried.
        if (!background || !reachBack) floorRef.current = oldest?.id ?? null;
        else if (!reaches()) {
          fillTriesRef.current = MAX_FILL_TRIES;
          gapUnfilledRef.current = true;
        }
        // "Load older" owns this flag once messages are held; a refresh must not set it again.
        // A refresh that finds nothing held (empty chat, then many missed) is the first list.
        if (!background || !prevNewest) setHasMore(first.length >= 50);
        loadedOnceRef.current = true;
        staleRef.current = false;
        setLoadState("ready");
        // A refresh never leaves "ready", so the panel sees no change from "not at newest" to
        // "at newest" and would not mark these messages read. Do it here, but only for a reader who
        // is looking at the newest message in a visible tab (as the heartbeat does). A scrolled-up
        // reader keeps them as unread. atNewestRef is the position before this refresh, which is
        // right: the panel keeps someone at the newest where they were.
        if (opts?.mark !== false && background && openRef.current && atNewestRef.current) void markRead();
        return true;
      } catch {
        // Check the live value: the first load may have succeeded while this one was running.
        if (loadedOnceRef.current) {
          // Keep the messages and "ready". Open: tell the reader once, since they may be missing
          // some (not again at every beat while it keeps failing). Closed: stay quiet, and try
          // again when the chat is next opened.
          if (!staleRef.current && openRef.current) toast.error("Could not refresh the chat");
          staleRef.current = true;
        } else {
          setLoadState("error");
          toast.error("Could not load the chat");
        }
        return false;
      }
    },
    [ideaId, markRead, hold]
  );
  loadLatestRef.current = loadLatest;

  const setOpen = useCallback(
    (next: boolean) => {
      const wasOpen = openRef.current;
      setOpenState(next);
      openRef.current = next;
      if (!next) atNewestRef.current = false;
      // Closing: fetch the real unread number, which also counts messages that arrived while
      // the reader was scrolled up and so were never marked read.
      if (!next && wasOpen) void refreshSummary();
      // Opening after a failed background refresh: catch up now.
      if (next && staleRef.current) void loadLatest();
      try {
        window.localStorage.setItem(storageKey, next ? "1" : "0");
      } catch {
        // Private mode: the panel still works, it just is not remembered.
      }
      if (next) {
        const firstUnread = messagesRef.current.find(
          (m) => countsAsUnread(m, currentUserId) && (!lastReadRef.current || m.created_at > lastReadRef.current)
        );
        setNewFromId(firstUnread?.id ?? null);
      }
    },
    [storageKey, currentUserId, refreshSummary, loadLatest]
  );

  // Marks messages read only for a reader who can actually see the newest one: panel open, at
  // the newest message, tab visible. Returns whether it did. A hidden tab is left unread; the
  // heartbeat marks it read when the tab comes back (it runs on "visibilitychange").
  const markReadIfSeen = useCallback((): boolean => {
    if (!openRef.current || !atNewestRef.current || document.visibilityState !== "visible") return false;
    void markRead();
    return true;
  }, [markRead]);

  const reportAtNewest = useCallback(
    (atNewest: boolean) => {
      const was = atNewestRef.current;
      atNewestRef.current = atNewest && openRef.current;
      if (atNewestRef.current && !was) markReadIfSeen();
    },
    [markReadIfSeen]
  );

  // Restore open state, and open from a deep link (?chat=open&message=<id>).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromLink = params.get("chat") === "open";
    let remembered = false;
    try {
      remembered = window.localStorage.getItem(storageKey) === "1";
    } catch {
      remembered = false;
    }
    if (fromLink) {
      const msg = params.get("message");
      if (msg) setFocusMessageId(msg);
    }
    if (fromLink || remembered) {
      setOpenState(true);
      openRef.current = true;
    }
    void refreshSummary();
  }, [storageKey, refreshSummary]);

  // On phones the panel fills the screen and sits above the card window, so a card that
  // opens (restored panel + card link, back/forward, "Open to review") would be hidden under
  // it and the first tap would close it unseen. Close the panel whenever a card is requested.
  // This runs after the restore effect above, so it wins over a remembered "open".
  const searchParams = useSearchParams();
  const urlTaskId = searchParams.get("taskId");
  const urlOpenNonce = searchParams.get("open");
  useEffect(() => {
    if (urlTaskId && window.matchMedia("(max-width: 767px)").matches) setOpen(false);
  }, [urlTaskId, urlOpenNonce, setOpen]);

  // Load messages the first time the panel is shown.
  useEffect(() => {
    if (open && loadState === "idle") void loadLatest();
  }, [open, loadState, loadLatest]);

  // Once messages are loaded for a freshly opened panel, work out the "New" line.
  const newLineDone = useRef(false);
  useEffect(() => {
    if (open && loadState === "ready" && !newLineDone.current) {
      newLineDone.current = true;
      const firstUnread = messages.find(
        (m) => countsAsUnread(m, currentUserId) && (!lastReadRef.current || m.created_at > lastReadRef.current)
      );
      setNewFromId(firstUnread?.id ?? null);
    }
  }, [open, loadState, messages, currentUserId]);

  // Hand-over status lines (your own rows only) and the sessions you could pass a message to.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    const load = async () => {
      const { data, error } = await supabase
        .from("team_chat_handovers")
        .select("*")
        .eq("idea_id", ideaId)
        .eq("owner_id", currentUserId)
        .order("created_at", { ascending: false })
        .limit(100);
      if (cancelled) return;
      if (error) toast.error("Could not load the status of messages passed to your sessions");
      else setHandoverRows((data ?? []) as TeamChatHandover[]);
    };
    const loadSessions = async () => {
      try {
        const r = (await takeFirstLoad(ideaId, "chatSessions")) ?? (await listMyChatSessions(ideaId));
        if (!cancelled && r.ok) {
          setSessions(r.sessions);
          setSessionsKnown(true);
        }
      } catch {
        // A hint only: the composer still works without it.
      }
      try {
        const g = (await takeFirstLoad(ideaId, "chatAppGuess")) ?? (await getMyChatAppGuess());
        if (!cancelled && g.ok) setAppGuess(g.recentEnough);
      } catch {
        // A failed guess leaves the wording as it was (today's, until a read succeeds).
      }
    };
    void load();
    void loadSessions();
    loadSessionsRef.current = loadSessions;
    const timer = setInterval(() => void loadSessions(), 60_000);
    const channel = supabase
      .channel(`team-chat-handovers:${ideaId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "team_chat_handovers", filter: `owner_id=eq.${currentUserId}` },
        (payload) => {
          const row = payload.new as Partial<TeamChatHandover> | undefined;
          if (!row?.id || row.idea_id !== ideaId) return;
          setHandoverRows((prev) => [row as TeamChatHandover, ...prev.filter((h) => h.id !== row.id)]);
        }
      )
      .subscribe();
    return () => {
      cancelled = true;
      loadSessionsRef.current = null;
      clearInterval(timer);
      void supabase.removeChannel(channel);
    };
  }, [ideaId, currentUserId]);
  const handovers = useMemo(() => {
    const map = new Map<string, TeamChatHandover[]>();
    for (const h of handoverRows) map.set(h.message_id, [...(map.get(h.message_id) ?? []), h]);
    return map;
  }, [handoverRows]);

  // Live updates.
  useEffect(() => {
    const supabase = createClient();
    let subscribedBefore = false;
    const channel = supabase
      .channel(`team-chat:${ideaId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "team_chat_messages", filter: `idea_id=eq.${ideaId}` },
        (payload) => {
          const row = payload.new as Partial<TeamChatMessageRow> | undefined;
          if (!row || !row.id || !row.created_at) return;
          const msg = row as TeamChatMessageRow;
          // loadedOnceRef: an empty chat that was opened and closed holds no messages, but its
          // first load already happened and reopening does not reload, so keep the message.
          if (messagesRef.current.length > 0 || openRef.current || loadedOnceRef.current) {
            hold([msg]);
          }
          if (payload.eventType === "INSERT" && countsAsUnread(msg, currentUserId)) {
            // Open: only a reader looking at the newest message has read it; the panel reports
            // when they scroll down. Closed: it counts as unread.
            if (!openRef.current) {
              setUnread((n) => n + 1);
              liveWhileCountingRef.current = true;
            } else if (atNewestRef.current && !markReadIfSeen()) {
              // At the newest message but the tab is hidden: not read until the tab returns.
              setUnread((n) => n + 1);
            }
          }
        }
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          // After a reconnect, fetch what was missed while offline.
          if (subscribedBefore) {
            if (openRef.current || messagesRef.current.length > 0) void loadLatest();
            // Closed: the unread number may be too low after messages were missed.
            if (!openRef.current) void refreshSummary();
          }
          subscribedBefore = true;
        }
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [ideaId, currentUserId, markReadIfSeen, loadLatest, refreshSummary, hold]);

  // "Here now" heartbeat, paused while the tab is hidden. With the chat open it also checks
  // whether something newer exists than what is shown (a live event can be missed without any
  // sign) and loads it only then, so the cost is the summary query the beat already made.
  // Edits and deletes made while an event was missed are not covered by this check: they show
  // after the next reload or reconnect.
  useEffect(() => {
    let running = false;
    const beat = async () => {
      if (document.visibilityState !== "visible" || running) return;
      running = true;
      const epoch = readEpochRef.current;
      try {
        let summaryNow: TeamChatSummary | null = null;
        let loadFailed = false;
        if (openRef.current) {
          summaryNow = await refreshSummary();
          const newest = summaryNow?.newest;
          if (newest && loadedOnceRef.current && !messagesRef.current.some((m) => m.id === newest.id)) {
            loadFailed = !(await loadLatest({ mark: false }));
          }
        }
        // Decided now, after the waits above: a tab hidden meanwhile marks nothing.
        const markingRead =
          openRef.current &&
          atNewestRef.current &&
          document.visibilityState === "visible" &&
          !loadFailed &&
          !gapUnfilledRef.current;
        if (markingRead && messagesRef.current.length > 0) {
          // Saves "here now" and the read time together, and fills a gap if the server finds one.
          await markRead();
          return;
        }
        // Closed: keep the Chat button's new-message mark right even if the live feed missed a message.
        // This only refreshes the count; nothing is marked read.
        if (!openRef.current && Date.now() - summaryAskedAtRef.current > SUMMARY_FRESH_MS) await refreshSummary();
        // Scrolled up, hidden, failed load or closed: presence only. An open chat also asks the
        // server whether it is missing a message (mark false), which marks nothing.
        const claim =
          openRef.current && loadedOnceRef.current && !gapUnfilledRef.current ? buildClaim(false) : undefined;
        const res = await touchTeamChat(ideaId, claim);
        if (res.gap && !loadFailed && fillTriesRef.current < MAX_FILL_TRIES) {
          fillTriesRef.current += 1;
          if (await loadLatest({ mark: false, reachBack: res.missingAt })) summaryNow = await refreshSummary();
        } else if (claim && !res.gap) {
          fillTriesRef.current = 0;
        }
        // A reader scrolled up keeps their place; their number is the server's count. Not applied
        // if they reached the newest message while this was running (their read mark won, or the number was cleared since).
        if (openRef.current && summaryNow && epoch === readEpochRef.current) {
          setUnread(summaryNow.unreadCount);
        }
      } catch {
        // Try again at the next beat.
      } finally {
        running = false;
      }
    };
    const t = window.setInterval(beat, HEARTBEAT_MS);
    const onVisible = () => void beat();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ideaId, refreshSummary, loadLatest, markRead, buildClaim]);

  const loadOlder = useCallback(async () => {
    const oldest = messagesRef.current[0];
    if (!oldest || loadingMore) return;
    setLoadingMore(true);
    try {
      const rows = await loadTeamChat(ideaId, oldest.created_at);
      hold(rows);
      setHasMore(rows.length >= 50);
    } catch (e) {
      toast.error(errMsg(e, "Could not load older messages"));
    } finally {
      setLoadingMore(false);
    }
  }, [ideaId, loadingMore, hold]);

  const send = useCallback(
    async (body: string, opts?: { replyToMessageId?: string | null; chosenSids?: string[]; passOn?: boolean; pictures?: PictureRef[] }) => {
      try {
        const res = await sendTeamChatMessage(ideaId, body, opts);
        if (!res.ok) {
          toast.error(res.error);
          return false;
        }
        if (res.needsChoice) return { needsChoice: res.needsChoice };
        const { message, notifyFailed } = res;
        hold([message]);
        if (notifyFailed) {
          toast.warning("Sent, but the people you mentioned may not have been notified");
        }
        return true;
      } catch (e) {
        toast.error(errMsg(e, "Could not send the message"));
        return false;
      }
    },
    [ideaId, hold]
  );

  const edit = useCallback(async (id: string, body: string) => {
    try {
      const res = await editTeamChatMessage(id, body);
      if (!res.ok) {
        toast.error(res.error);
        return false;
      }
      setMessages((prev) =>
        prev.map((m) => (m.id === id ? { ...m, body: body.trim(), edited_at: new Date().toISOString() } : m))
      );
      return true;
    } catch (e) {
      toast.error(errMsg(e, "Could not edit the message"));
      return false;
    }
  }, []);

  const remove = useCallback(async (id: string) => {
    try {
      const res = await deleteTeamChatMessage(id);
      if (!res.ok) {
        toast.error(res.error);
        return false;
      }
      setMessages((prev) =>
        prev.map((m) => (m.id === id ? { ...m, body: "", mentions: [], deleted_at: new Date().toISOString() } : m))
      );
      return true;
    } catch (e) {
      toast.error(errMsg(e, "Could not delete the message"));
      return false;
    }
  }, []);

  const upsertMessages = useCallback(
    (rows: TeamChatMessageRow[]) => {
      hold(rows);
    },
    [hold]
  );

  const reload = useCallback(() => {
    void loadLatest();
  }, [loadLatest]);

  const refreshSessions = useCallback(() => {
    const now = Date.now();
    if (now - lastSessionsRefresh.current < SESSIONS_REFRESH_GAP_MS) return;
    lastSessionsRefresh.current = now;
    void loadSessionsRef.current?.();
  }, []);

  // Card 1158 follow-up: name the tab each AI session reply came from. A reply that arrives live
  // can beat the server's record of which tab wrote it, so one that comes back unnamed is asked
  // once more a few seconds later. After that it shows without a name. A session that names itself
  // later (e90cd22f) is picked up when the next session reply arrives: the ones still without a
  // name are asked about in that same request, so nothing polls for a name that may never come.
  const [sessionNames, setSessionNames] = useState<Map<string, string>>(() => new Map());
  const nameTries = useRef<Map<string, number>>(new Map());
  const sessionNamesRef = useRef(sessionNames);
  useEffect(() => {
    sessionNamesRef.current = sessionNames;
  }, [sessionNames]);
  const askNames = useCallback(
    (ids: string[]) => {
      for (let k = 0; k < ids.length; k += NAMES_BATCH) {
        const batch = ids.slice(k, k + NAMES_BATCH);
        for (const id of batch) nameTries.current.set(id, (nameTries.current.get(id) ?? 0) + 1);
        void getChatSessionNames(ideaId, batch)
          .catch(() => ({}) as Record<string, string>)
          .then((found) => {
            if (Object.keys(found).length > 0) {
              setSessionNames((prev) => {
                const next = new Map(prev);
                for (const [id, name] of Object.entries(found)) next.set(id, name);
                return next;
              });
            }
            const again = batch.filter((id) => !found[id] && (nameTries.current.get(id) ?? 0) < NAME_TRIES);
            if (again.length > 0) window.setTimeout(() => askNames(again), NAME_RETRY_MS);
          });
      }
    },
    [ideaId]
  );
  useEffect(() => {
    const ids = messages.filter((m) => m.posted_via === "ai_session" && !sessionNamesRef.current.has(m.id)).map((m) => m.id);
    if (ids.some((id) => !nameTries.current.has(id))) askNames(ids);
  }, [messages, askNames]);

  const canMessageSessions = sessions.some((x) => !x.old);
  const value: TeamChatContextValue = {
    ideaId,
    currentUserId,
    isOwner,
    people,
    mentionable,
    cards,
    open,
    setOpen,
    messages,
    loadState,
    hasMore,
    loadingMore,
    unread,
    summary,
    summaryFailed,
    newFromId,
    focusMessageId,
    setFocusMessageId,
    reload,
    loadOlder,
    send,
    edit,
    remove,
    upsertMessages,
    reportAtNewest,
    handovers,
    sessions,
    refreshSessions,
    sessionNames,
    canMessageSessions,
    sessionsOffered: canMessageSessions || (sessionsKnown && sessions.length === 0 && appGuess),
    draftRequest,
    requestDraft,
    replyTo,
    setReplyTo,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
