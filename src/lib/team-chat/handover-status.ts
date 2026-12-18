import type { Database } from "@/types/database";
import { SESSION_TOOL_NAMES, type SessionTool } from "./session-label";

export type HandoverState = Database["public"]["Tables"]["team_chat_handovers"]["Row"]["state"];

export interface HandoverStatusInput {
  state: HandoverState;
  tool: SessionTool;
  /** "Claude on Studio Mac" when a choice was needed, else null. */
  label?: string | null;
  /** Why it is waiting or not passed on: busy, draft, closed, offline, or a plain sentence. */
  reason?: string | null;
  passedAt?: string | null;
  /** A plain Telegram message: no tool was named, so a question asks which session, not which tool. */
  anyTool?: boolean;
  expiresAt?: string | null;
  /** Set when the message was edited after it was passed on. */
  editedAfterPassed?: boolean;
  /** How many pictures the passed message had: "Passed to Claude, with 1 picture, at 11:02". */
  pictureCount?: number;
}

const utcClock = (iso: string) => new Date(iso).toISOString().slice(11, 16);

/**
 * The one status line, shared by the website and Telegram (same words as the approved mock).
 * `fmt` turns a time into "14:06"; the website passes the reader's own clock.
 */
export function handoverStatusText(h: HandoverStatusInput, fmt: (iso: string) => string = utcClock): string {
  const tool = SESSION_TOOL_NAMES[h.tool];
  const target = h.label?.trim() || tool;
  switch (h.state) {
    case "choosing":
      return h.anyTool ? "Which session is this for?" : `Which ${tool} is this for?`;
    case "handing":
      return `Passing this on to ${target}...`;
    case "passed": {
      const n = Math.max(0, Math.floor(h.pictureCount ?? 0));
      const pics = n > 0 ? `, with ${n === 1 ? "1 picture" : `${n} pictures`}` : "";
      const at = h.passedAt ? `${pics ? "," : ""} at ${fmt(h.passedAt)}` : "";
      return `Passed to ${target}${pics}${at}${h.editedAfterPassed ? ", before you edited it" : ""}`;
    }
    case "unsure":
      return `Typed into ${tool}, but it didn't confirm it. Check there before you send it again`;
    case "cancelled":
      // "owner": the person pressed "Don't pass it on". Anything else here is a deleted message.
      return h.reason === "owner" ? "Not passed on: you chose not to pass it on" : "Not passed on: the message was deleted";
    case "expired":
      return h.label ? "Not passed on: it waited 24 hours. Send it again if you still need it" : "Not passed on: you didn't choose within 24 hours. Send it again if you still need it";
    case "refused":
      return `Not passed on: ${h.reason ?? "it could not be passed on"}`;
    case "waiting": {
      const until = h.expiresAt ? fmt(h.expiresAt) : null;
      switch (h.reason) {
        case "closed":
          return `${h.label?.trim() ? target : `That ${tool}`} has closed, so this is waiting. It gets this if you resume it${until ? ` before ${until} tomorrow` : " within 24 hours"}`;
        case "offline":
          return `The Mac running ${tool} is asleep or offline. ${tool} gets this when it's back`;
        case "draft":
        case "asking":
          return `${tool} has half-typed words or a question on its screen, so this is waiting`;
        default:
          return `${tool} is busy. It gets this when it finishes`;
      }
    }
  }
}

