// @vitest-environment jsdom
// Card 677c6ddf: the bell's number never went up by itself. The top bar has two bells (one
// per screen size) and both asked for live updates under one name, which ended them for both.
// Real top bar, real bells and the real live-updates library: that refusal is the library's own.
// Only the far end is made up. It answers as a real Supabase server did, recorded on 2 Jan 2027.
import { StrictMode } from "react";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { RealtimeClient } from "@supabase/realtime-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { renderAt } from "@/test/fake-address";
import { fakeSupabase } from "@/test/fake-supabase";
import { Navbar } from "./navbar";

vi.mock("next/navigation", async () => ({
  ...(await import("@/test/fake-address")).navigationMock,
  usePathname: () => "/dashboard",
}));
vi.mock("@/hooks/use-user", () => ({ useUser: () => ({ user: { id: "me" }, loading: false }) }));
vi.mock("./feedback-dialog", () => ({ FeedbackDialog: () => null }));
vi.mock("./board-switcher", () => ({ BoardSwitcher: () => null }));
vi.mock("@/actions/notifications", () => ({}));
vi.mock("@/actions/collaborators", () => ({}));

type Frame = [joinRef: string | null, ref: string | null, topic: string, event: string, payload: Record<string, unknown>];

/** The live-updates server's side of one connection. */
class Server {
  static current: Server;
  /** Who is listening. A name can be asked for again after it is given up. */
  private live = new Map<string, { joinRef: string | null; ids: number[] }>();

  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;

  constructor(public url: string) {
    Server.current = this;
    this.later(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  private later(what: () => void) {
    setTimeout(what, 0);
  }
  private say(...frame: Frame) {
    this.later(() => this.readyState === 1 && this.onmessage?.({ data: JSON.stringify(frame) }));
  }
  send(data: string) {
    const [joinRef, ref, topic, event, payload] = JSON.parse(data) as Frame;
    const reply = (response: unknown) => this.say(joinRef, ref, topic, "phx_reply", { status: "ok", response });
    if (event === "phx_join") {
      const { config } = payload as { config: { postgres_changes: object[] } };
      // Every listener asking for the same thing gets the same id.
      const listeners = config.postgres_changes.map((listener) => ({ id: 9073144, ...listener }));
      this.live.set(topic, { joinRef, ids: listeners.map((l) => l.id) });
      reply({ postgres_changes: listeners });
      this.say(joinRef, null, topic, "system", {
        message: "Subscribed to PostgreSQL",
        status: "ok",
        extension: "postgres_changes",
        channel: topic.replace("realtime:", ""),
      });
    } else if (event === "phx_leave") {
      if (this.live.get(topic)?.joinRef === joinRef) this.live.delete(topic);
      reply({});
      this.say(joinRef, joinRef, topic, "phx_close", {});
    } else if (event === "heartbeat") {
      reply({});
    }
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  inserted(record: object) {
    for (const [topic, { ids }] of this.live) {
      this.say(null, null, topic, "postgres_changes", {
        data: { table: "notifications", type: "INSERT", record, columns: [], errors: null, schema: "public", commit_timestamp: "2027-01-02T15:19:59.102Z" },
        ids,
      });
    }
  }
}

type Row = { id: string; user_id: string; created_at: string } & Record<string, unknown>;
let rows: Row[];
let agents: { id: string; name: string }[];
let realtime: RealtimeClient;

const fake = fakeSupabase({
  tables: {
    bot_profiles: () => ({ data: agents, error: null }),
    notifications: ({ filters }) => {
      const only = filters.find(([filter]) => filter === "in")?.[1] as [string, string[]] | undefined;
      return { data: rows.filter((row) => !only || only[1].includes(row.user_id)).reverse(), error: null };
    },
  },
});
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: fake.client.from,
    auth: { getUser: async () => ({ data: { user: { id: "me" } } }) },
    channel: (name: string) => realtime.channel(name),
  }),
}));

/** A notification is saved, and the server tells everyone who is listening. */
async function arrives(title: string, userId = "me") {
  const row = {
    id: `n${rows.length + 1}`,
    user_id: userId,
    actor_id: "u2",
    type: "comment_mention",
    idea_id: "idea-1",
    task_id: `t${rows.length + 1}`,
    read: false,
    created_at: new Date(Date.UTC(2027, 0, 2, 9, 0, rows.length)).toISOString(),
  };
  rows.push({ ...row, actor: { id: "u2", full_name: "Robin" }, idea: { id: "idea-1", title }, task: { task_number: 1 } });
  await act(async () => {
    Server.current.inserted(row);
    await quiet();
  });
}
/** Long enough for every answer on the way to land. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 50));

const topBar = (
  <TooltipProvider>
    <Navbar />
  </TooltipProvider>
);
async function openPage(layout = topBar) {
  const page = renderAt("/", () => null, layout);
  await act(quiet);
  return page;
}
/** What each of the two bells says: only one of them shows at a time. */
const numbers = () => screen.getAllByTestId("notification-bell").map((bell) => bell.textContent!.replace("Notifications", ""));

async function listIn(bell: number, tab?: RegExp) {
  fireEvent.keyDown(screen.getAllByTestId("notification-bell")[bell], { key: "Enter" });
  const menu = await screen.findByRole("menu");
  if (tab) fireEvent.mouseDown(await screen.findByRole("tab", { name: tab }));
  const titles = [...menu.querySelectorAll("a")].map((a) => a.querySelector(".truncate")!.textContent);
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  return titles;
}

beforeEach(() => {
  rows = [];
  agents = [];
  realtime = new RealtimeClient("ws://localhost/realtime/v1", { params: { apikey: "anon" }, transport: Server as never });
});
afterEach(async () => {
  cleanup();
  realtime.disconnect();
  await quiet();
});

it("both bells go up by one for each notification, and list it, without a reload", async () => {
  await openPage();
  expect(numbers()).toEqual(["", ""]);

  await arrives("First");
  expect(numbers()).toEqual(["1", "1"]);
  await arrives("Second");
  expect(numbers()).toEqual(["2", "2"]);
  expect(await listIn(0)).toEqual(["Second", "First"]);
  expect(await listIn(1)).toEqual(["Second", "First"]);
});

it("still go up after moving to a page with its own top bar", async () => {
  const first = await openPage();
  await arrives("First");
  first.unmount();
  await openPage();
  await arrives("Second");
  expect(numbers()).toEqual(["2", "2"]);
});

it("still go up when development mode mounts every bell twice", async () => {
  await openPage(<StrictMode>{topBar}</StrictMode>);
  await arrives("First");
  expect(numbers()).toEqual(["1", "1"]);
});

it("an agent's notification reaches both of its owner's bells, with the number a reload gives", async () => {
  agents = [{ id: "agent-1", name: "Scout" }];
  const page = await openPage();
  await arrives("For my agent", "agent-1");
  const live = numbers();
  expect(await listIn(0, /Agents/)).toEqual(["For my agent"]);
  expect(await listIn(1, /Agents/)).toEqual(["For my agent"]);

  page.unmount();
  await openPage();
  expect(live).toEqual(numbers());
});
