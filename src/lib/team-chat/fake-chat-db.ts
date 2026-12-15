import { tsKey } from "@/lib/team-chat/read-state";

/**
 * A small in-memory stand-in for the two chat tables, for tests. It applies the filters,
 * ordering, limits and the forward-only update the way the database does, so a test of the read
 * rules runs the real recordChatPresence against it instead of a client that answers yes to
 * everything. Only what recordChatPresence and the chat list use is supported.
 */
export interface FakeMessage {
  id: string;
  idea_id: string;
  created_at: string;
  [k: string]: unknown;
}

export function fakeChatDb(init: { messages?: FakeMessage[]; lastRead?: string | null; now?: string } = {}) {
  const state = {
    messages: [...(init.messages ?? [])],
    read: init.lastRead === undefined ? null : ({ last_read_at: init.lastRead } as { last_read_at: string | null } | null),
    now: init.now ?? "2026-12-15T00:00:00+00:00",
    reads: [] as { idea_id: string; user_id: string; last_read_at: string | null; last_seen_at?: string }[],
    log: [] as { table: string; op: string; payload?: unknown; filters: string[]; returned: number }[],
  };
  if (init.lastRead !== undefined && init.lastRead !== null) {
    state.reads.push({ idea_id: "idea", user_id: "me", last_read_at: init.lastRead });
  }
  type Row = Record<string, unknown>;
  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    const orders: [string, boolean][] = [];
    const described: string[] = [];
    let limit = Infinity;
    let mode: "select" | "upsert" | "update" = "select";
    let payload: Row = {};
    const cmp = (c: string, v: unknown, test: (a: number, b: number) => boolean) =>
      filters.push((r) => (r[c] == null ? false : test(tsKey(String(r[c])), tsKey(String(v)))));
    const b = {
      select() {
        return b;
      },
      eq(c: string, v: unknown) {
        described.push(`eq:${c}`);
        filters.push((r) => r[c] === v);
        return b;
      },
      gt: (c: string, v: unknown) => (described.push("gt:" + c), cmp(c, v, (x, y) => x > y), b),
      gte: (c: string, v: unknown) => (described.push("gte:" + c), cmp(c, v, (x, y) => x >= y), b),
      lt: (c: string, v: unknown) => (described.push("lt:" + c), cmp(c, v, (x, y) => x < y), b),
      lte: (c: string, v: unknown) => (described.push("lte:" + c), cmp(c, v, (x, y) => x <= y), b),
      order(c: string, o?: { ascending?: boolean }) {
        orders.push([c, o?.ascending !== false]);
        return b;
      },
      limit(n: number) {
        limit = n;
        return b;
      },
      upsert(p: Row) {
        mode = "upsert";
        payload = p;
        return b;
      },
      update(p: Row) {
        mode = "update";
        payload = p;
        return b;
      },
      maybeSingle() {
        return Promise.resolve(run()).then((r) => ({ data: (r.data as Row[])[0] ?? null, error: null }));
      },
      then(res: (v: { data: unknown; error: null }) => unknown, rej?: (e: unknown) => unknown) {
        return Promise.resolve(run()).then(res, rej);
      },
    };
    function run(): { data: Row[]; error: null } {
      const entry = { table, op: mode, payload: mode === "select" ? undefined : payload, filters: [...described], returned: 0 };
      state.log.push(entry);
      if (table === "team_chat_reads") {
        if (mode === "upsert") {
          const existing = state.reads.find((r) => r.idea_id === payload.idea_id && r.user_id === payload.user_id);
          if (existing) existing.last_seen_at = payload.last_seen_at as string;
          else state.reads.push({ idea_id: payload.idea_id as string, user_id: payload.user_id as string, last_seen_at: payload.last_seen_at as string, last_read_at: state.now });
          return { data: [], error: null };
        }
        const rows = state.reads.filter((r) => filters.every((f) => f(r as Row)));
        if (mode === "update") {
          for (const r of rows) Object.assign(r, payload);
          return { data: rows as Row[], error: null };
        }
        entry.returned = rows.length;
        return { data: rows as Row[], error: null };
      }
      const rows = state.messages.filter((m) => filters.every((f) => f(m as Row))) as Row[];
      rows.sort((a, c) => {
        for (const [col, asc] of orders) {
          const x = col === "created_at" ? tsKey(String(a[col])) : String(a[col]);
          const y = col === "created_at" ? tsKey(String(c[col])) : String(c[col]);
          if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1);
        }
        return 0;
      });
      entry.returned = Math.min(rows.length, limit);
      return { data: rows.slice(0, limit), error: null };
    }
    return b;
  }
  return { state, client: { from } as never };
}
