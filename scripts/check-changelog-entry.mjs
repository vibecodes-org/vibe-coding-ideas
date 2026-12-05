// CLI for the "Changelog entry" pull request check. Reads BASE_SHA, HEAD_SHA and PR_BODY from env.
import { execFileSync } from "node:child_process";
import { evaluateChangelogCheck, parseNameStatus, staleEntryDates } from "./lib/changelog-check.mjs";

const { BASE_SHA, HEAD_SHA, PR_BODY } = process.env;
if (!BASE_SHA || !HEAD_SHA) {
  console.error("BASE_SHA and HEAD_SHA are required.");
  process.exit(1);
}

const diff = execFileSync("git", ["diff", "--name-status", `${BASE_SHA}...${HEAD_SHA}`], { encoding: "utf8" });
const changedFiles = parseNameStatus(diff);
const result = evaluateChangelogCheck({ changedFiles, prBody: PR_BODY ?? "" });

for (const s of staleEntryDates(changedFiles, new Date().toISOString().slice(0, 10))) {
  console.log(`::warning::${s.path} is dated ${s.days} days from today. Entry dates should be the day the change goes live.`);
}

if (result.ok) {
  console.log(result.reason);
} else {
  console.log(`::error title=Changelog entry::${result.reason}`);
  process.exit(1);
}
