// Search across my boards, ideas and cards (the search box in the top bar).
// Takes a Supabase client, so it runs in the browser and in unit tests.

import type { SupabaseClient } from "@supabase/supabase-js";
import { isExplicitCardNumber, parseCardNumber } from "@/lib/card-number";
import { chunkIds, fetchAllRows } from "@/lib/db-helpers";
import type { Database } from "@/types/database";

type Client = SupabaseClient<Database>;

const MAX_QUERY_CHARS = 100;
const MAX_WORDS = 8;
const MAX_BOARDS = 5;
const MAX_IDEAS = 5;
export const MAX_CARDS = 20;

export type SearchQuery =
  | { kind: "number"; text: string; number: number }
  | { kind: "text"; text: string; words: string[]; number: number | null };

export type ParsedQuery = { kind: "idle"; text: string } | SearchQuery;

/** "#42" means that card number only; "42" means the number or the text. */
export function parseGlobalQuery(raw: string): ParsedQuery {
  const text = raw.trim().slice(0, MAX_QUERY_CHARS).trim();
  const number = parseCardNumber(text);
  if (number !== null && isExplicitCardNumber(text)) return { kind: "number", text, number };
  // One letter is not worth a search; one digit is a card number.
  if (text.length < 2 && number === null) return { kind: "idle", text };

  const seen = new Set<string>();
  const words: string[] = [];
  for (const word of text.split(/\s+/)) {
    const key = word.toLowerCase();
    if (!word || seen.has(key)) continue;
    seen.add(key);
    words.push(word);
    if (words.length === MAX_WORDS) break;
  }
  return { kind: "text", text, words, number };
}

/**
 * A "contains this" pattern that reads the word as plain text. The database
 * treats `*` as "anything" whatever we do, so it becomes "any one character".
 */
export function likePattern(word: string): string {
  return `%${word.replace(/[\\%_]/g, (m) => `\\${m}`).replace(/\*/g, "_")}%`;
}

/** Filter for `.or()`: the word is in the title or the description. */
export function orTitleDescription(word: string): string {
  // Quoted, so commas and brackets in the word stay part of the word.
  const value = `"${likePattern(word).replace(/[\\"]/g, (m) => `\\${m}`)}"`;
  return `title.ilike.${value},description.ilike.${value}`;
}

/** Same matching as the database, to tell a title match from a description one. */
export function titleHasEvery(title: string, words: string[]): boolean {
  return words.every((word) => {
    const pattern = word.replace(/[.*+?^${}()|[\]\\]/g, (m) => (m === "*" ? "[\\s\\S]" : `\\${m}`));
    return new RegExp(pattern, "i").test(title);
  });
}

export interface MyProject {
  id: string;
  title: string;
  status: string;
  updated_at: string;
  hasBoard: boolean;
}

const PROJECT_COLUMNS = "id, title, status, updated_at, board_columns(id)";

function fail(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

/** The projects I own or was added to. Everything else is left out of search. */
export async function loadMyProjects(
  client: Client,
  userId: string,
  signal?: AbortSignal
): Promise<MyProject[]> {
  const ideas = () => {
    const query = client
      .from("ideas")
      .select(PROJECT_COLUMNS)
      // One column is enough to know the board exists.
      .limit(1, { referencedTable: "board_columns" })
      .order("id");
    return signal ? query.abortSignal(signal) : query;
  };

  const [owned, memberships] = await Promise.all([
    fetchAllRows((from, to) => ideas().eq("author_id", userId).range(from, to)),
    fetchAllRows((from, to) => {
      const query = client
        .from("collaborators")
        .select("idea_id")
        .eq("user_id", userId)
        .order("idea_id")
        .range(from, to);
      return signal ? query.abortSignal(signal) : query;
    }),
  ]);
  fail(owned.error);
  fail(memberships.error);

  const rows = [...owned.data!];
  const have = new Set(rows.map((r) => r.id));
  const sharedIds = memberships.data!.map((m) => m.idea_id).filter((id) => !have.has(id));
  const shared = await Promise.all(chunkIds(sharedIds).map((ids) => ideas().in("id", ids)));
  for (const { data, error } of shared) {
    fail(error);
    rows.push(...(data ?? []));
  }

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    updated_at: r.updated_at,
    hasBoard: ((r as { board_columns?: unknown[] | null }).board_columns?.length ?? 0) > 0,
  }));
}

export interface BoardResult {
  ideaId: string;
  title: string;
}

export interface IdeaResult {
  ideaId: string;
  title: string;
  inDescription: boolean;
}

export interface CardResult {
  id: string;
  ideaId: string;
  title: string;
  number: number;
  boardTitle: string;
  archived: boolean;
  inDescription: boolean;
}

export interface SearchResults {
  boards: BoardResult[];
  ideas: IdeaResult[];
  cards: CardResult[];
  moreCards: boolean;
}

const CARD_COLUMNS = "id, idea_id, title, task_number, archived, updated_at";

interface CardRow {
  id: string;
  idea_id: string;
  title: string;
  task_number: number;
  archived: boolean;
  updated_at: string | null;
}

const time = (value: string | null) => (value ? Date.parse(value) : 0);

/** Live before archived, then most recently changed. */
function compareRecency(
  a: { archived: boolean; updated_at: string | null; id: string },
  b: { archived: boolean; updated_at: string | null; id: string }
): number {
  return (
    Number(a.archived) - Number(b.archived) ||
    time(b.updated_at) - time(a.updated_at) ||
    a.id.localeCompare(b.id)
  );
}

/** Title matches first, then live before archived, then most recently changed. */
function byTitleThenRecency<T extends { id: string; title: string; status: string; updated_at: string }>(
  rows: T[],
  words: string[]
): { row: T; inTitle: boolean }[] {
  return rows
    .map((row) => ({ row, inTitle: titleHasEvery(row.title, words) }))
    .sort(
      (a, b) =>
        Number(b.inTitle) - Number(a.inTitle) ||
        compareRecency(
          { ...a.row, archived: a.row.status === "archived" },
          { ...b.row, archived: b.row.status === "archived" }
        )
    );
}

async function searchIdeas(
  client: Client,
  ids: string[],
  words: string[],
  signal?: AbortSignal
): Promise<IdeaResult[]> {
  const responses = await Promise.all(
    chunkIds(ids).map((chunk) => {
      let query = client.from("ideas").select("id, title, status, updated_at").in("id", chunk);
      for (const word of words) query = query.or(orTitleDescription(word));
      return signal ? query.abortSignal(signal) : query;
    })
  );
  const rows = responses.flatMap(({ data, error }) => {
    fail(error);
    return data ?? [];
  });
  return byTitleThenRecency(rows, words)
    .slice(0, MAX_IDEAS)
    .map(({ row, inTitle }) => ({ ideaId: row.id, title: row.title, inDescription: !inTitle }));
}

/** Cards matching the query, at most one more than we show per id chunk. */
async function fetchCards(client: Client, ids: string[], query: SearchQuery, signal?: AbortSignal) {
  const cards = (chunk: string[]) => client.from("board_tasks").select(CARD_COLUMNS).in("idea_id", chunk);
  type Builder = ReturnType<typeof cards>;

  const run = async (build: (q: Builder) => Builder, limit: number | null): Promise<CardRow[]> => {
    const responses = await Promise.all(
      chunkIds(ids).map((chunk) => {
        let q = build(cards(chunk))
          .order("archived")
          .order("updated_at", { ascending: false, nullsFirst: false })
          .order("id");
        if (limit !== null) q = q.limit(limit);
        return signal ? q.abortSignal(signal) : q;
      })
    );
    return responses.flatMap(({ data, error }) => {
      fail(error);
      return data ?? [];
    });
  };

  const [numbered, inTitle, anywhere] = await Promise.all([
    // A card number is unique on its board, so this is at most one per project.
    query.number === null ? [] : run((q) => q.eq("task_number", query.number!), null),
    query.kind === "number"
      ? []
      : run((q) => query.words.reduce((acc, w) => acc.ilike("title", likePattern(w)), q), MAX_CARDS + 1),
    query.kind === "number"
      ? []
      : run((q) => query.words.reduce((acc, w) => acc.or(orTitleDescription(w)), q), MAX_CARDS + 1),
  ]);
  return { numbered, matched: [...inTitle, ...anywhere] };
}

function rankCards(
  { numbered, matched }: { numbered: CardRow[]; matched: CardRow[] },
  words: string[],
  currentIdeaId: string | null | undefined
): { row: CardRow; inDescription: boolean }[] {
  const here = (row: CardRow) => Number(row.idea_id === currentIdeaId);
  const first = [...numbered].sort((a, b) => here(b) - here(a) || compareRecency(a, b));

  const seen = new Set(first.map((r) => r.id));
  const rest = matched
    .filter((r) => !seen.has(r.id) && !!seen.add(r.id))
    .map((row) => ({ row, inDescription: !titleHasEvery(row.title, words) }))
    .sort(
      (a, b) => Number(a.inDescription) - Number(b.inDescription) || compareRecency(a.row, b.row)
    );

  return [...first.map((row) => ({ row, inDescription: false })), ...rest];
}

/** Any failed query throws: a part-answer would look like "nothing there". */
export async function searchEverything(
  client: Client,
  {
    projects,
    query,
    currentIdeaId,
  }: { projects: MyProject[]; query: SearchQuery; currentIdeaId?: string | null },
  signal?: AbortSignal
): Promise<SearchResults> {
  if (projects.length === 0) return { boards: [], ideas: [], cards: [], moreCards: false };
  const ids = projects.map((p) => p.id);
  const words = query.kind === "text" ? query.words : [];

  const boards =
    query.kind === "number"
      ? []
      : byTitleThenRecency(
          projects.filter((p) => p.hasBoard && titleHasEvery(p.title, words)),
          words
        )
          .slice(0, MAX_BOARDS)
          .map(({ row }) => ({ ideaId: row.id, title: row.title }));

  const [ideas, rows] = await Promise.all([
    query.kind === "number" ? [] : searchIdeas(client, ids, words, signal),
    fetchCards(client, ids, query, signal),
  ]);

  const titles = new Map(projects.map((p) => [p.id, p.title]));
  const ranked = rankCards(rows, words, currentIdeaId);
  return {
    boards,
    ideas,
    cards: ranked.slice(0, MAX_CARDS).map(({ row, inDescription }) => ({
      id: row.id,
      ideaId: row.idea_id,
      title: row.title,
      number: row.task_number,
      boardTitle: titles.get(row.idea_id) ?? "",
      archived: row.archived,
      inDescription,
    })),
    moreCards: ranked.length > MAX_CARDS,
  };
}
