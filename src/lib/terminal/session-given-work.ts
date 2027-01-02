// Card 1202: has this terminal session been given anything to do since it was opened?
//
// The Mac app says "busy" about three seconds after ANY session opens, and an untouched reopened
// tab can go on saying it for hours. So "busy" on its own is not work. These lines, which the app
// already sends to the session record, are the proof. Their names come from the app's own log
// messages: session-given-work.test.ts fails if the app rewords one.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/types/database";

export type SessionLine = { event: string; detail: Json };

/** Written by the site (not the app) when the person types a prompt: see recordPersonGaveWork. */
export const PERSON_GAVE_WORK = "server.person-gave-work";

const OPENED = "bridge.bridge-started";
// The agent's first report since the tab opened, and what it was about.
const FIRST_REPORT = "bridge.peer-message-hooks-reporting";
const WORK = [
  // A project with that reporting switched off: the person typed a line.
  "bridge.no-hook-has-ever-arrived-counting-the-person-s-typ",
  // A new session, not a reopened one: it starts on its opening message straight away.
  "bridge.project-folder-ready",
  "bridge.chat-message-confirmed-late",
  PERSON_GAVE_WORK,
];
// Something the app typed in for someone else. `outcome` or `result` says whether it went in.
const TYPED_IN = [
  "bridge.carry-on-typed-in",
  "bridge.peer-message-typed-in",
  "bridge.held-peer-messages-typed-in",
  "bridge.held-peer-messages-typed-in-after-a-quiet-spell",
  "bridge.chat-message-handled",
];
// Written just before one of those: the text was left in the typing box, Enter never pressed.
const LEFT_UNSENT = [
  "bridge.peer-message-pasted-but-not-submitted-state-change",
  "bridge.chat-message-pasted-but-not-submitted-state-change",
];

export const GIVEN_WORK_EVENTS = [OPENED, FIRST_REPORT, ...WORK, ...TYPED_IN, ...LEFT_UNSENT];

/** `lines` oldest first. Only what came after the session was last opened counts. */
export function showsGivenWork(lines: SessionLine[]): boolean {
  let reports = false;
  let unproven = false;
  let leftUnsent = false;
  for (const { event, detail } of lines.slice(lines.findLastIndex((l) => l.event === OPENED) + 1)) {
    const d = detail && typeof detail === "object" && !Array.isArray(detail) ? detail : {};
    if (WORK.includes(event)) return true;
    if (event === FIRST_REPORT) {
      // Claude can report "I'm idle" or "may I?" in a tab nobody has touched. Any other first report
      // comes with a prompt. A notice in the middle of real work is never the first report.
      if (d.event !== "Notification") return true;
      reports = true;
    } else if (LEFT_UNSENT.includes(event)) {
      leftUnsent = true;
    } else if (TYPED_IN.includes(event)) {
      const said = d.outcome ?? d.result;
      if (said === "delivered" || said === "passed") return true;
      if ((said === "unconfirmed" || said === "unsure") && !leftUnsent) unproven = true;
      leftUnsent = false;
    }
  }
  // The app presses Enter, then waits for the agent's report to prove the text went in. Where that
  // reporting is switched off no proof can ever come, so pressing Enter is as good as it gets.
  return unproven && !reports;
}

// How far the Mac's clock may be behind ours before its own lines look older than its opening.
const CLOCK_SLACK_MS = 60_000;

/**
 * `openedAtMs` is when this running copy of the session was let in (its token's issue time). The same
 * session can be opened again later, and its opening line reaches the record a few seconds after its
 * first check-in: without this, that check-in would be judged on what was done the time before.
 */
export async function sessionGivenWork(
  service: SupabaseClient<Database>,
  sid: string,
  openedAtMs: number
): Promise<{ givenWork: boolean; error: string | null }> {
  const { data, error } = await service
    .from("terminal_session_events")
    .select("event, detail")
    .eq("sid", sid)
    .in("source", ["bridge", "server"])
    .in("event", GIVEN_WORK_EVENTS)
    .gte("at", new Date(openedAtMs - CLOCK_SLACK_MS).toISOString())
    .order("at", { ascending: false })
    .limit(200);
  return { givenWork: showsGivenWork((data ?? []).reverse()), error: error?.message ?? null };
}

/**
 * The person typed a prompt themselves. The app's record only keeps the agent's FIRST report, so if
 * that was an "I'm idle" notice, nothing else would show that real work came after it.
 */
export async function recordPersonGaveWork(
  service: SupabaseClient<Database>,
  { sid, userId, openedAtMs }: { sid: string; userId: string; openedAtMs: number }
): Promise<{ error: string | null }> {
  const { givenWork, error: readError } = await sessionGivenWork(service, sid, openedAtMs);
  if (givenWork) return { error: null };
  if (readError) return { error: readError };
  const { error } = await service
    .from("terminal_session_events")
    .insert({ user_id: userId, sid, source: "server", event: PERSON_GAVE_WORK, at: new Date().toISOString() });
  return { error: error?.message ?? null };
}
