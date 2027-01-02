// Card 1202: has this terminal session been given anything to do since it was opened?
//
// The Mac app says "busy" about three seconds after ANY session opens, and an untouched reopened
// tab can go on saying it for hours. So "busy" on its own is not work. These lines, which the app
// already sends to the session record, are the proof. Their names come from the app's own log
// messages: session-given-work.test.ts fails if the app rewords one.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

export const GIVEN_WORK_EVENTS = [
  // The agent reported in, which it does when it gets its first prompt since the tab opened.
  "bridge.peer-message-hooks-reporting",
  // A project with that reporting switched off: the person typed a line.
  "bridge.no-hook-has-ever-arrived-counting-the-person-s-typ",
  // A new session, not a reopened one: it starts on its opening message straight away.
  "bridge.project-folder-ready",
];

export async function sessionGivenWork(
  service: SupabaseClient<Database>,
  sid: string
): Promise<{ givenWork: boolean; error: string | null }> {
  const { data, error } = await service
    .from("terminal_session_events")
    .select("id")
    .eq("sid", sid)
    .eq("source", "bridge")
    .in("event", GIVEN_WORK_EVENTS)
    .limit(1);
  return { givenWork: (data ?? []).length > 0, error: error?.message ?? null };
}
