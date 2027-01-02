// @vitest-environment jsdom
// Card 677c6ddf: marking a notification read no longer reloads the page's data, so
// the Dashboard's Recent Activity, drawn from the server, kept its unread dots.
// Real bell, real list, real "mark read" actions; only the database is made up.
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { ActivityFeed } from "@/components/dashboard/activity-feed";
import type { NotificationWithDetails } from "@/types";
import { NotificationBell } from "./notification-bell";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ children, ...rest }: { children: ReactNode; href: string }) => (
    <a {...rest} onClickCapture={(e) => e.preventDefault()}>
      {children}
    </a>
  ),
}));
vi.mock("@/actions/collaborators", () => ({ respondToRequest: vi.fn(async () => {}) }));

let rows: NotificationWithDetails[];
let me: string;
let saving: { message: string } | null;
let agents: { id: string; name: string }[];

/** The notifications table: applies the filters the bell and the actions use. */
function notificationsTable({ op, filters }: FakeCall) {
  const matching = rows.filter((row) =>
    filters.every(([filter, args]) => {
      if (filter !== "eq" && filter !== "in") return true;
      const [column, value] = args as [keyof NotificationWithDetails, unknown];
      return filter === "eq" ? row[column] === value : (value as unknown[]).includes(row[column]);
    })
  );
  if (op === "update") {
    if (saving) return { error: saving };
    matching.forEach((row) => (row.read = true));
    return { error: null };
  }
  matching.sort((a, b) => b.created_at.localeCompare(a.created_at));
  const newestOnly = filters.some(([filter, n]) => filter === "limit" && n === 1);
  return { data: newestOnly ? { ...matching[0] } : matching.map((row) => ({ ...row })), error: null };
}
const fake = fakeSupabase({
  tables: { notifications: notificationsTable, bot_profiles: () => ({ data: agents, error: null }) },
});
const client = () => ({
  from: fake.client.from,
  auth: { getUser: async () => ({ data: { user: { id: me } } }) },
  channel: () => {
    const channel = { on: () => channel, subscribe: () => channel, unsubscribe: () => {} };
    return channel;
  },
});
vi.mock("@/lib/supabase/client", () => ({ createClient: () => client() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));

let made = 0;
/** A row as the Dashboard and the bell read it. Each is a second newer than the last. */
function notification(over: Partial<NotificationWithDetails> = {}) {
  made += 1;
  const row = {
    id: `n${made}`,
    user_id: me,
    actor_id: "u2",
    type: "comment_mention",
    idea_id: "idea-1",
    comment_id: null,
    task_comment_id: null,
    team_chat_message_id: null,
    task_id: `t${made}`,
    collaboration_request_id: null,
    discussion_id: null,
    reply_id: null,
    read: false,
    created_at: new Date(Date.UTC(2027, 0, 2, 9, 0, made)).toISOString().replace("Z", "456+00:00"),
    actor: { id: "u2", full_name: "Robin" },
    idea: { id: "idea-1", title: "Recipe planner" },
    task: { task_number: made },
    ...over,
  } as unknown as NotificationWithDetails;
  rows.push(row);
  return row;
}

/** What the server sends the Dashboard now. Going Back shows the same copy again. */
const fromServer = () => structuredClone(rows).filter((row) => row.user_id === me).reverse();
const dashboard = (notifications: NotificationWithDetails[]) =>
  render(
    <main>
      <ActivityFeed notifications={notifications} />
    </main>
  );
const dots = () => document.querySelectorAll("main span.rounded-full.bg-primary").length;
const highlighted = () => document.querySelectorAll("main .bg-primary\\/5").length;

async function openBell() {
  const bell = await screen.findByTestId("notification-bell");
  await waitFor(() => expect(bell.textContent).toMatch(/\d/)); // its list has loaded
  fireEvent.keyDown(bell, { key: "Enter" });
  return screen.findByRole("menu");
}
const inBell = async (text: string) => {
  const menu = await openBell();
  return [...menu.querySelectorAll("a")].find((a) => a.textContent!.includes(text))!;
};
const markAll = async () => {
  await openBell();
  fireEvent.click(await screen.findByRole("button", { name: "Mark all read" }));
};

const markAllOfTheAgents = async () => {
  await openBell();
  fireEvent.mouseDown(await screen.findByRole("tab", { name: /Agents/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Mark all read" }));
};

beforeEach(() => {
  rows = [];
  me = `user-${made}`;
  saving = null;
  agents = [];
  toastError.mockClear();
});
afterEach(cleanup);

it("'Mark all read' clears the Dashboard's dots, but not for one that arrives later", async () => {
  notification();
  notification();
  const page = dashboard(fromServer());
  render(<NotificationBell />);
  expect([dots(), highlighted()]).toEqual([2, 2]);

  await markAll();
  await waitFor(() => expect([dots(), highlighted()]).toEqual([0, 0]));

  const old = fromServer().map((n) => ({ ...n, read: false }));
  notification();
  page.unmount();
  dashboard([fromServer()[0], ...old]);
  expect([dots(), highlighted()]).toEqual([1, 1]);
});

it("Back to the Dashboard shows a notification opened from the bell as read", async () => {
  const first = notification();
  notification();
  const copy = fromServer();
  render(<NotificationBell />);
  const page = dashboard(copy);
  const link = await inBell(`#${first.task!.task_number}`);
  page.unmount();
  fireEvent.click(link);
  await waitFor(() => expect(rows.map((r) => r.read)).toEqual([true, false]));

  dashboard(copy);
  await waitFor(() => expect([dots(), highlighted()]).toEqual([1, 1]));
  expect(document.querySelector("main .bg-primary\\/5")!.textContent).toContain(`#${rows[1].task!.task_number}`);
});

it("accepting a request in the bell clears its dot on the Dashboard", async () => {
  notification({ type: "collaboration_request", collaboration_request_id: "r1", task_id: null, task: null });
  dashboard(fromServer());
  render(<NotificationBell />);
  await openBell();
  fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
  await waitFor(() => expect([dots(), highlighted()]).toEqual([0, 0]));
});

it("one person's 'Mark all read' doesn't touch the next person to sign in on the same tab", async () => {
  notification();
  render(<NotificationBell />);
  await markAll();
  await waitFor(() => expect(rows[0].read).toBe(true));

  rows = [];
  me = "someone-else";
  dashboard([notification({ created_at: "2027-01-01T09:00:00.123456+00:00" })]);
  expect(dots()).toBe(1);
});

it("'Mark all read' for the agents leaves the person's own dots", async () => {
  agents = [{ id: "bot-1", name: "Atlas" }];
  notification();
  notification({ user_id: "bot-1" });
  dashboard(fromServer());
  render(<NotificationBell />);
  await markAllOfTheAgents();
  await waitFor(() => expect(rows.map((r) => r.read)).toEqual([false, true]));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Mark all read" })).toBeNull());
  expect(dots()).toBe(1);

  rows[1].read = false;
  saving = { message: "connection lost" };
  cleanup();
  render(<NotificationBell />);
  await markAllOfTheAgents();
  await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("button", { name: "Mark all read" })).not.toBeNull();
});

it.each([
  ["Mark all read", markAll],
  ["opening one", async () => void fireEvent.click(await inBell(`#${rows[0].task!.task_number}`))],
])("%s that isn't saved says so and leaves everything unread", async (_, mark) => {
  notification();
  saving = { message: "connection lost" };
  dashboard(fromServer());
  render(<NotificationBell />);
  await mark();
  await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
  expect([dots(), highlighted()]).toEqual([1, 1]);
  await waitFor(() => expect(screen.getByTestId("notification-bell").textContent).toContain("1"));
});
