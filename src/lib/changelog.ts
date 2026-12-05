import fs from "fs";
import path from "path";
import { z } from "zod";

export type ChangelogEntryType = "feature" | "improvement" | "fix" | "breaking";

export interface ChangelogItem {
  type: ChangelogEntryType;
  description: string;
}

export interface ChangelogEntry {
  /** ISO 8601 date taken from the file name (e.g. "2026-03-05"). */
  isoDate: string;
  /** Human-readable date, built by hand so no timezone can shift it. */
  date: string;
  /** Short name from the file name, e.g. "initial-release". */
  slug: string;
  /** `${isoDate}-${slug}`: the anchor on the page and the id in the feed. */
  id: string;
  title: string;
  items: ChangelogItem[];
}

export interface ChangelogDay {
  isoDate: string;
  date: string;
  entries: ChangelogEntry[];
}

/** Folder holding one JSON file per change. */
export const CHANGELOG_DIR = "src/data/changelog";

const FILE_NAME = /^(\d{4})-(\d{2})-(\d{2})-([a-z0-9-]{3,60})\.json$/;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const entrySchema = z.object({
  title: z.string().trim().min(1).max(100),
  items: z
    .array(
      z.object({
        type: z.enum(["feature", "improvement", "fix", "breaking"]),
        description: z.string().trim().min(1).max(600),
      }),
    )
    .min(1),
});

function isRealDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return d <= days[m - 1];
}

/** "2026-12-04" -> "4 December 2026". Pure string work, no Date. */
export function formatEntryDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) throw new Error(`Not an ISO date: ${isoDate}`);
  const [, y, m, d] = match;
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
}

/** Validate one entry file. Throws `changelog/<file>: <reason>`. */
export function parseEntryFile(fileName: string, jsonText: string): ChangelogEntry {
  const fail = (reason: string): never => {
    throw new Error(`changelog/${fileName}: ${reason}`);
  };

  const match = FILE_NAME.exec(fileName);
  if (!match) {
    return fail("file name must look like YYYY-MM-DD-short-slug.json (slug: a-z, 0-9, hyphens, 3-60 characters)");
  }
  const [, y, m, d, slug] = match;
  if (!isRealDate(Number(y), Number(m), Number(d))) {
    return fail(`${y}-${m}-${d} is not a real calendar date`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    return fail(`not valid JSON (${err instanceof Error ? err.message : "parse error"})`);
  }

  const parsed = entrySchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return fail(`${issue.path.join(".") || "entry"}: ${issue.message}`);
  }

  const isoDate = `${y}-${m}-${d}`;
  return {
    isoDate,
    date: formatEntryDate(isoDate),
    slug,
    id: `${isoDate}-${slug}`,
    title: parsed.data.title,
    items: parsed.data.items,
  };
}

interface WordingRule {
  name: string;
  pattern: RegExp;
}

const WORDING_RULES: WordingRule[] = [
  { name: "a card id (8 hex characters)", pattern: /\b(?=[0-9a-f]*\d)[0-9a-f]{8}\b/i },
  { name: "the word card followed by an id", pattern: /\bcard\s+#?[0-9a-f]{6,}\b/i },
  { name: "an email address", pattern: /[^\s@]+@[^\s@]+\.[a-z]{2,}/i },
  { name: "an absolute path", pattern: /(^|\s)\/(Users|home|var|tmp|private)\// },
  { name: "a source path (src/)", pattern: /\bsrc\// },
  { name: "a file name (.ts .tsx .sql .mjs .json)", pattern: /\b[\w.-]+\.(tsx?|sql|mjs|json)\b/i },
  { name: "a link to another site", pattern: /https?:\/\/(?!(www\.)?vibecodes\.co\.uk\b)/i },
  { name: "a pull request number (PR #)", pattern: /\bPR\s*#\d+/i },
  { name: "stage wording (stage 2)", pattern: /\bstage\s+\d+\b/i },
  { name: "the word worktree", pattern: /\bworktree\b/i },
];

/** Returns a plain-English list of wording problems; empty means fine. */
export function checkEntryWording(entry: Pick<ChangelogEntry, "title" | "items">): string[] {
  const texts = [entry.title, ...entry.items.map((i) => i.description)];
  const problems: string[] = [];
  for (const rule of WORDING_RULES) {
    for (const text of texts) {
      if (rule.pattern.test(text)) {
        problems.push(`contains ${rule.name}: "${text.slice(0, 60)}"`);
        break;
      }
    }
  }
  return problems;
}

/** Newest date first; same day sorted by slug A to Z. */
export function sortEntries(entries: ChangelogEntry[]): ChangelogEntry[] {
  return [...entries].sort((a, b) =>
    a.isoDate === b.isoDate ? a.slug.localeCompare(b.slug) : a.isoDate < b.isoDate ? 1 : -1,
  );
}

/** Group already-sorted entries under one heading per day. */
export function groupByDay(entries: ChangelogEntry[]): ChangelogDay[] {
  const days: ChangelogDay[] = [];
  for (const entry of entries) {
    const last = days[days.length - 1];
    if (last && last.isoDate === entry.isoDate) {
      last.entries.push(entry);
    } else {
      days.push({ isoDate: entry.isoDate, date: entry.date, entries: [entry] });
    }
  }
  return days;
}

/** Reads every *.json file in the changelog folder. Throws on any bad file so the build fails loudly. */
export function loadChangelog(dir: string = path.join(process.cwd(), CHANGELOG_DIR)): ChangelogEntry[] {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  const entries = files.map((f) => parseEntryFile(f, fs.readFileSync(path.join(dir, f), "utf8")));
  return sortEntries(entries);
}
