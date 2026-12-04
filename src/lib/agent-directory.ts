/**
 * Community agent directory for the Import Agent dialog.
 *
 * Reads Claude Code style agent files (markdown + YAML frontmatter) from two
 * public MIT-licensed GitHub collections, using the git trees API (one call per
 * collection) plus raw file downloads. Same approach as skills-directory.ts.
 *
 * - VoltAgent/awesome-claude-code-subagents: categories/NN-name/<agent>.md
 * - wshobson/agents: plugins/<plugin>/agents/<agent>.md
 *
 * The full text of every agent stays on the server (about 3 MB in total); the
 * browser only gets a small index and asks for one agent by key. A key is
 * looked up in the server-side index, so the browser never supplies a URL.
 */

import { parseSkillMd, slugifyName } from "./skill-md";
import type { ParsedSkill } from "./skill-md";

export const AGENT_CATEGORIES = [
  "Core Development",
  "Languages",
  "Infrastructure",
  "Quality & Security",
  "Data & AI",
  "Developer Experience",
  "Specialised",
  "Business & Product",
  "Orchestration",
  "Research",
] as const;

export type AgentCategory = (typeof AGENT_CATEGORIES)[number];

/** What the browser receives: no instructions text, just enough to list and filter. */
export interface AgentDirectoryIndexEntry {
  /** "<provider>:<name>" */
  key: string;
  /** File name without .md, e.g. "backend-developer" */
  name: string;
  /** "Backend Developer" */
  displayName: string;
  description: string;
  category: AgentCategory | null;
  provider: string;
  sourceUrl: string;
}

/** Full entry, kept on the server. */
export interface AgentDirectoryEntry extends AgentDirectoryIndexEntry {
  skill: ParsedSkill;
  licenseHolder: string;
  repoPath: string; // "owner/repo"
}

interface AgentSource {
  provider: string;
  owner: string;
  repo: string;
  branch: string;
  /** Matches an agent file path; group 1 is the folder/plugin, group 2 the file name. */
  pathPattern: RegExp;
  licenseHolder: string;
}

export const SOURCES: AgentSource[] = [
  {
    provider: "VoltAgent",
    owner: "VoltAgent",
    repo: "awesome-claude-code-subagents",
    branch: "main",
    pathPattern: /^categories\/(\d\d-[^/]+)\/([^/]+)\.md$/,
    licenseHolder: "2025 VoltAgent",
  },
  {
    provider: "wshobson",
    owner: "wshobson",
    repo: "agents",
    branch: "main",
    pathPattern: /^plugins\/([^/]+)\/agents\/([^/]+)\.md$/,
    licenseHolder: "2024 Seth Hobson",
  },
];

const VOLTAGENT_FOLDERS: Record<string, AgentCategory> = {
  "01-core-development": "Core Development",
  "02-language-specialists": "Languages",
  "03-infrastructure": "Infrastructure",
  "04-quality-security": "Quality & Security",
  "05-data-ai": "Data & AI",
  "06-developer-experience": "Developer Experience",
  "07-specialized-domains": "Specialised",
  "08-business-product": "Business & Product",
  "09-meta-orchestration": "Orchestration",
  "10-research-analysis": "Research",
};

/** Category for one of VoltAgent's numbered folders; null for an unknown folder. */
export function categoryForVoltAgentFolder(folder: string): AgentCategory | null {
  return VOLTAGENT_FOLDERS[folder] ?? null;
}

const CATEGORY_RULES: { category: AgentCategory; pattern: RegExp }[] = [
  { category: "Quality & Security", pattern: /secur|audit|vulnerab|penetration|complian|review|\btest|\bqa\b|quality|debug|incident/ },
  { category: "Orchestration", pattern: /orchestrat|team-lead|team lead|multi-agent|coordinat|workflow/ },
  { category: "Data & AI", pattern: /\bdata\b|machine-learning|\bml\b|\bai\b|\bllm|prompt|database|\bsql|analytics|vector|\brag\b/ },
  { category: "Infrastructure", pattern: /kubernetes|k8s|cloud|devops|deploy|terraform|infrastructure|ci-cd|docker|network|observab|\bsre\b|hybrid/ },
  { category: "Languages", pattern: /python|javascript|typescript|\brust\b|golang|\bgo\b|\bjava\b|\bc\b|\bc\+\+|cpp|ruby|\bphp\b|scala|elixir|swift|kotlin|csharp|c-sharp|haskell|julia|cortex|embedded|\bshell\b|bash/ },
  { category: "Research", pattern: /research/ },
  { category: "Business & Product", pattern: /business|product|marketing|sales|content|customer|legal|\bhr\b|payment|financ|\bseo\b|project-manage/ },
  { category: "Developer Experience", pattern: /document|tutorial|\bdx\b|tooling|refactor|\bcli\b|\bgit\b|onboarding|code-explain/ },
  { category: "Specialised", pattern: /blockchain|\bgame|quant|\biot\b|fintech|mobile-security/ },
  { category: "Core Development", pattern: /backend|frontend|fullstack|full-stack|\bapi\b|mobile|\bui\b|\bux\b|architect|\bweb\b|developer/ },
];

/**
 * Category for a wshobson agent, from keyword rules over the plugin and agent
 * name first, then the description. null when nothing fits.
 */
export function inferAgentCategory(
  pluginName: string,
  name: string,
  description: string
): AgentCategory | null {
  for (const text of [`${pluginName} ${name}`.toLowerCase(), description.toLowerCase()]) {
    for (const rule of CATEGORY_RULES) {
      if (rule.pattern.test(text)) return rule.category;
    }
  }
  return null;
}

/** "code-reviewer" -> "Code Reviewer" */
export function displayNameFor(name: string): string {
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Pick the agent files out of a repo's file list. Returns file paths that
 * match the source's pattern (README.md and the like never match), with one
 * path per file name: wshobson repeats the same agent in several plugins.
 */
export function selectAgentPaths(source: AgentSource, paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const path of [...paths].sort()) {
    const m = source.pathPattern.exec(path);
    if (!m) continue;
    const fileName = m[2];
    if (fileName.toLowerCase() === "readme") continue;
    if (seen.has(fileName)) continue;
    seen.add(fileName);
    out.push(path);
  }
  return out;
}

/** Merge entries from several sources by name; the first source in the list wins. */
export function mergeBySource(perSource: AgentDirectoryEntry[][]): AgentDirectoryEntry[] {
  const seen = new Set<string>();
  const out: AgentDirectoryEntry[] = [];
  for (const entries of perSource) {
    for (const entry of entries) {
      const id = entry.name.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(entry);
    }
  }
  return out;
}

export function toIndexEntry(entry: AgentDirectoryEntry): AgentDirectoryIndexEntry {
  return {
    key: entry.key,
    name: entry.name,
    displayName: entry.displayName,
    description: entry.description,
    category: entry.category,
    provider: entry.provider,
    sourceUrl: entry.sourceUrl,
  };
}

const BIO_MAX = 500;

/**
 * Turn a directory entry into the shape the import check screen and
 * importAgentFromSkill already use. Role is the agent's name in words, the
 * tagline is the description cut to 500 characters, and a credit line for the
 * authors goes at the end of the instructions (the licence asks for it).
 */
export function buildImportFromDirectory(entry: AgentDirectoryEntry): ParsedSkill {
  const { skill } = entry;
  const credit =
    `\n\n---\nSource: ${entry.name}.md from ${entry.repoPath} (${entry.sourceUrl}). ` +
    `Copyright (c) ${entry.licenseHolder}. ` +
    `MIT licence: https://github.com/${entry.repoPath}/blob/main/LICENSE`;
  return {
    ...skill,
    name: entry.name,
    metadata: {
      ...skill.metadata,
      role: skill.metadata.role || entry.displayName,
      bio: skill.metadata.bio || (entry.description ? entry.description.slice(0, BIO_MAX) : undefined),
    },
    body: `${skill.body}${credit}`,
  };
}

// --- Fetching and caching ---

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PARTIAL_CACHE_TTL_MS = 10 * 60 * 1000; // one source failed: look again soon
const MAX_FILE_CHARS = 50_000;
const BATCH_SIZE = 25;

let cached: AgentDirectoryEntry[] | null = null;
let cacheTimestamp = 0;
let cacheTtl = CACHE_TTL_MS;
let inflight: Promise<AgentDirectoryResult> | null = null;

export interface AgentDirectoryResult {
  entries: AgentDirectoryEntry[];
  /** True when nothing could be loaded and nothing was saved earlier. */
  unavailable: boolean;
}

export function clearAgentDirectoryCache(): void {
  cached = null;
  cacheTimestamp = 0;
  cacheTtl = CACHE_TTL_MS;
  inflight = null;
}

/** Load the directory (cached for 24 hours, concurrent callers share one load). */
export async function fetchAgentDirectory(): Promise<AgentDirectoryResult> {
  if (cached && Date.now() - cacheTimestamp < cacheTtl) {
    return { entries: cached, unavailable: false };
  }
  if (inflight) return inflight;
  inflight = loadAll().finally(() => {
    inflight = null;
  });
  return inflight;
}

async function loadAll(): Promise<AgentDirectoryResult> {
  const results = await Promise.allSettled(SOURCES.map((s) => loadSource(s)));
  const perSource: AgentDirectoryEntry[][] = [];
  let failed = 0;
  for (const r of results) {
    if (r.status === "fulfilled") perSource.push(r.value);
    else {
      failed++;
      perSource.push([]);
    }
  }
  const merged = mergeBySource(perSource);
  if (merged.length > 0) {
    cached = merged;
    cacheTimestamp = Date.now();
    cacheTtl = failed > 0 ? PARTIAL_CACHE_TTL_MS : CACHE_TTL_MS;
    return { entries: merged, unavailable: false };
  }
  // Nothing loaded: fall back to anything saved earlier, however old.
  if (cached) return { entries: cached, unavailable: false };
  return { entries: [], unavailable: true };
}

async function loadSource(source: AgentSource): Promise<AgentDirectoryEntry[]> {
  const treeUrl = `https://api.github.com/repos/${source.owner}/${source.repo}/git/trees/${source.branch}?recursive=1`;
  const res = await fetch(treeUrl, {
    headers: { Accept: "application/vnd.github.v3+json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`${source.provider}: GitHub returned ${res.status}`);
  const json = (await res.json()) as { tree: { path: string; type: string }[] };
  const paths = selectAgentPaths(
    source,
    json.tree.filter((e) => e.type === "blob").map((e) => e.path)
  );

  const entries: AgentDirectoryEntry[] = [];
  for (let i = 0; i < paths.length; i += BATCH_SIZE) {
    const batch = paths.slice(i, i + BATCH_SIZE);
    const settled = await Promise.allSettled(batch.map((p) => loadFile(source, p)));
    for (const s of settled) {
      if (s.status === "fulfilled" && s.value) entries.push(s.value);
    }
  }
  return entries;
}

async function loadFile(source: AgentSource, path: string): Promise<AgentDirectoryEntry | null> {
  const m = source.pathPattern.exec(path);
  if (!m) return null;
  const folder = m[1];
  const fileName = m[2];

  const rawUrl = `https://raw.githubusercontent.com/${source.owner}/${source.repo}/${source.branch}/${path}`;
  const res = await fetch(rawUrl, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  const text = await res.text();
  if (text.length > MAX_FILE_CHARS) return null;

  let skill: ParsedSkill;
  try {
    skill = parseSkillMd(text);
  } catch {
    return null;
  }
  const name = (skill.name !== "imported-skill" && slugifyName(skill.name)) || fileName;
  const description = skill.description.trim();
  const category =
    source.provider === "VoltAgent"
      ? categoryForVoltAgentFolder(folder)
      : inferAgentCategory(folder, name, description);

  return {
    key: `${source.provider}:${name}`,
    name,
    displayName: displayNameFor(name),
    description,
    category,
    provider: source.provider,
    sourceUrl: `https://github.com/${source.owner}/${source.repo}/blob/${source.branch}/${path}`,
    skill,
    licenseHolder: source.licenseHolder,
    repoPath: `${source.owner}/${source.repo}`,
  };
}

/** A key must look like "<provider>:<name>" before we look it up. */
export function isValidDirectoryKey(key: string): boolean {
  return /^[A-Za-z0-9]{1,40}:[a-z0-9][a-z0-9._-]{0,100}$/.test(key);
}
