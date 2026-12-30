// Started beside the shared Codex server, in a process of its own (card 1187).
// A bridge that is killed, or goes down with the Mac app, can't archive its
// conversations itself, and a phone could still open them. This does it within
// seconds, then stops the server once nobody uses it, and ends.

import fs from "node:fs";
import path from "node:path";

import { createSharedCodexServer } from "./codex-server.js";

const BUSY_MS = 2_000;
const IDLE_MAX_MS = 60_000;

const [dir, command = "codex"] = process.argv.slice(2);
if (!dir) process.exit(2);
const record = path.join(dir, "codex.json");
const shared = createSharedCodexServer({ dir, command, env: process.env, watch: null });

const users = () => {
  try {
    return JSON.parse(fs.readFileSync(record, "utf8")).users?.length ?? 0;
  } catch {
    return 0;
  }
};

let wait = BUSY_MS;
while (fs.existsSync(record)) {
  await new Promise((r) => setTimeout(r, wait));
  try {
    await shared.sweep();
  } catch {
    /* the record is busy: next time */
  }
  // With no session left there is only an archive that keeps failing: ease off.
  wait = users() > 0 ? BUSY_MS : Math.min(wait * 2, IDLE_MAX_MS);
}
