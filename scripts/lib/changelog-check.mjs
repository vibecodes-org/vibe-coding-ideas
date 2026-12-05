// Decides whether a pull request needs a changelog entry. Pure: no git, no network.

// Mirror of the allow-list in scripts/vercel-ignore.sh: files that never change
// the shipped site. Keep the two in step.
export const NON_SHIPPING = [
  /\.md$/,
  /^docs\//,
  /^\.github\//,
  /^e2e\//,
  /\.test\.tsx?$/,
  /^LICENSE$/,
];

export const ENTRY_PATH = /^src\/data\/changelog\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.json$/;

// "Changelog: none - <reason>" (dash, en dash, em dash or colon), reason needed.
export const NONE_LINE = /^changelog:\s*none\s*[-–—:]\s*\S.{2,}/im;

export const FAIL_MESSAGE =
  "This change affects the live site but adds no changelog entry. Add a file in src/data/changelog/ (see the README there), or add a line 'Changelog: none - <reason>' to the pull request description.";

export function isShipping(path) {
  return !NON_SHIPPING.some((re) => re.test(path));
}

/**
 * @param {{ changedFiles: { status: string, path: string }[], prBody?: string }} input
 * @returns {{ ok: boolean, reason: string }}
 */
export function evaluateChangelogCheck({ changedFiles, prBody }) {
  const shipping = changedFiles.filter((f) => isShipping(f.path));
  if (shipping.length === 0) {
    return { ok: true, reason: "Only docs, tests, e2e or .github files changed: no entry needed." };
  }
  const entry = changedFiles.find((f) => !f.status.startsWith("D") && ENTRY_PATH.test(f.path));
  if (entry) return { ok: true, reason: `Changelog entry found: ${entry.path}` };
  if (NONE_LINE.test(prBody ?? "")) {
    return { ok: true, reason: "The description says 'Changelog: none' with a reason." };
  }
  return { ok: false, reason: FAIL_MESSAGE };
}

/** Parse `git diff --name-status` output (renames list old and new path). */
export function parseNameStatus(text) {
  const files = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [status, ...paths] = line.split("\t");
    // For a rename the old path counts as a deletion and the new one as an add.
    if (status.startsWith("R") && paths.length === 2) {
      files.push({ status: "D", path: paths[0] });
      files.push({ status: "A", path: paths[1] });
    } else {
      files.push({ status, path: paths[paths.length - 1] });
    }
  }
  return files;
}

/** Entry dates more than `maxDays` from `today` (both YYYY-MM-DD). */
export function staleEntryDates(changedFiles, today, maxDays = 2) {
  const t = Date.parse(`${today}T00:00:00Z`);
  const out = [];
  for (const f of changedFiles) {
    if (f.status.startsWith("D") || !ENTRY_PATH.test(f.path)) continue;
    const d = f.path.split("/").pop().slice(0, 10);
    const days = Math.abs(Date.parse(`${d}T00:00:00Z`) - t) / 86400000;
    if (days > maxDays) out.push({ path: f.path, days: Math.round(days) });
  }
  return out;
}
