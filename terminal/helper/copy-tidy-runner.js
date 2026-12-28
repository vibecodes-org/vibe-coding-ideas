// When the helper runs the copy tidy (card 1187, bridge/src/copy-tidy-run.js):
// at start-up, after each session ends and every few hours. It runs as its own
// low-priority process, one at a time; asked again while one is running, it runs
// once more afterwards. Quitting stops it: the next start finishes any removal
// that was cut off.

const TIDY_EVERY_MS = 6 * 60 * 60 * 1000;
const TIDY_LIMIT_MS = 15 * 60 * 1000;

/**
 * @param {{ spawn: Function, execPath: string, entry: string, env: object,
 *           output: (text: string) => void, log: (level: string, msg: string, data?: object) => void,
 *           onIdle: () => void }} how
 */
function createCopyTidyRunner({ spawn, execPath, entry, env, output, log, onIdle }) {
  let child = null;
  let again = null; // null = nothing asked for; else whether that ask followed a session's end
  let stopped = false;

  function run(afterEnd) {
    const failed = (err) => {
      log("warn", "couldn't tidy the session copies", { err: String(err?.message || err) });
    };
    try {
      child = spawn(execPath, [entry], {
        env: { ...env, ELECTRON_RUN_AS_NODE: "1", COPY_TIDY_AFTER_END: afterEnd ? "1" : "" },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: TIDY_LIMIT_MS,
        windowsHide: true,
      });
    } catch (e) {
      failed(e);
      onIdle();
      return;
    }
    const mine = child;
    for (const stream of [mine.stdout, mine.stderr]) {
      stream?.setEncoding("utf8");
      stream?.on("data", output);
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      child = null;
      if (again !== null && !stopped) {
        const next = again;
        again = null;
        run(next);
      } else {
        onIdle();
      }
    };
    mine.on("error", (e) => {
      failed(e);
      done();
    });
    mine.on("exit", (code, signal) => {
      if (code !== 0 && !stopped) log("warn", "the copy tidy ended early", { code, signal });
      done();
    });
  }

  return {
    /** @param {boolean} [afterEnd] a session has just ended */
    request(afterEnd = false) {
      if (stopped) return;
      if (child) again = again === true || afterEnd;
      else run(afterEnd);
    },
    busy: () => child !== null,
    stop() {
      stopped = true;
      try {
        child?.kill();
      } catch {
        /* already gone */
      }
    },
  };
}

module.exports = { createCopyTidyRunner, TIDY_EVERY_MS, TIDY_LIMIT_MS };
