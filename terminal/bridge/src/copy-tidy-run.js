// Run by the helper as its own low-priority process: at start-up, after each
// session ends and every few hours. It outlives no session and holds nothing:
// stop what killed sessions left on the shared Codex server, then remove the
// copies that are safe to remove (copy-tidy.js). Prints one line per thing done or kept, by
// session id only (never a file name).

import os from "node:os";

import { createSharedCodexServer } from "./codex-server.js";
import { tidyCopies } from "./copy-tidy.js";
import { createCopyStore, createGitRunner } from "./session-copy.js";

try {
  os.setPriority(10);
} catch {
  /* not allowed: run at the usual priority */
}

// The helper is often started with a very short PATH; git may live elsewhere.
const env = {
  ...process.env,
  PATH: [...new Set([...(process.env.PATH || "").split(":"), "/opt/homebrew/bin", "/usr/local/bin"])].filter(Boolean).join(":"),
};
const log = (msg, data) => console.log(JSON.stringify({ msg, ...data }));
const run = () => tidyCopies({ store: createCopyStore(), git: createGitRunner({ env }), log });

try {
  await createSharedCodexServer({ env, log: (level, msg, data) => log(msg, data) }).sweep();
} catch (e) {
  // The copies are still tidied.
  log("couldn't tidy the Codex server", { error: String(e?.message || e) });
}
const results = await run();
// Just after a session ends, something it started may still be closing: look once more.
if (process.env.COPY_TIDY_AFTER_END === "1" && results.some((r) => r.reason === "program-running")) {
  await new Promise((r) => setTimeout(r, 30_000));
  await run();
}
