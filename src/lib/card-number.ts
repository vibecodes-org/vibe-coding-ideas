// Short per-board card numbers (#42). Pure helpers shared by the web app and
// the board tools (mcp-server imports this file too).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBER_RE = /^#?(\d{1,9})$/;

/** Parse "#42" or "42" into 42. Returns null for anything else (ids, 0, text). */
export function parseCardNumber(input: string | null | undefined): number | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || UUID_RE.test(trimmed)) return null;
  const m = NUMBER_RE.exec(trimmed);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

/** True only for the "#42" form (the explicit one). */
export function isExplicitCardNumber(input: string | null | undefined): boolean {
  if (typeof input !== "string") return false;
  const trimmed = input.trim();
  return trimmed.startsWith("#") && parseCardNumber(trimmed) !== null;
}

export function formatCardNumber(n: number): string {
  return `#${n}`;
}

interface SearchableTask {
  title: string;
  description?: string | null;
  task_number?: number | null;
}

/**
 * Board search. "#N" matches the card numbered N only (archived too).
 * Plain digits match the number OR the text. Anything else matches text only.
 */
export function matchesBoardSearch(
  task: SearchableTask,
  query: string
): { match: boolean; forceShowArchived: boolean } {
  const q = query.trim();
  if (!q) return { match: true, forceShowArchived: false };
  const n = parseCardNumber(q);
  if (n !== null && isExplicitCardNumber(q)) {
    const match = task.task_number === n;
    return { match, forceShowArchived: match };
  }
  const lower = q.toLowerCase();
  const textMatch =
    task.title.toLowerCase().includes(lower) ||
    (task.description?.toLowerCase().includes(lower) ?? false);
  if (n !== null && task.task_number === n) {
    return { match: true, forceShowArchived: false };
  }
  return { match: textMatch, forceShowArchived: false };
}

/** The "#42" a stored title starts with ("#42 Fix it"), or undefined. */
export function leadingCardNumber(title: string | null | undefined): number | undefined {
  const m = /^#(\d{1,9})\s/.exec(title ?? "");
  return m && Number(m[1]) > 0 ? Number(m[1]) : undefined;
}

// --- "#42" in text becomes a link ------------------------------------------

// A word directly before "#N" that marks it as a GitHub reference ("PR #509").
const GITHUB_WORD_BEFORE =
  /\b(?:PRs?|pull requests?|issues?|MR|merge requests?|commit|GH)\s*$/i;

export interface CardRefMatch {
  index: number;
  length: number;
  number: number;
}

/**
 * Find "#N" card references in plain text. Skips GitHub-style references
 * ("PR #509"), and anything attached to a word (abc#12, &#39;).
 */
export function findCardRefs(text: string): CardRefMatch[] {
  const out: CardRefMatch[] = [];
  const re = /#(\d{1,9})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const prev = start > 0 ? text[start - 1] : "";
    if (prev && /[\w&/#]/.test(prev)) continue;
    if (GITHUB_WORD_BEFORE.test(text.slice(Math.max(0, start - 20), start))) continue;
    const n = Number(m[1]);
    if (n <= 0) continue;
    out.push({ index: start, length: m[0].length, number: n });
  }
  return out;
}
