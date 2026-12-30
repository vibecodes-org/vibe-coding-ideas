// The Mac app's copy tidy (card 1187): one low-priority process at a time, run
// again if asked while busy, stopped on quit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createCopyTidyRunner } = require("../helper/copy-tidy-runner.js");

function harness() {
  const started = [];
  let idle = 0;
  const runner = createCopyTidyRunner({
    spawn: (file, args, opts) => {
      const child = new EventEmitter();
      child.killed = false;
      child.kill = () => { child.killed = true; };
      started.push({ file, args, opts, child });
      return child;
    },
    execPath: "/app/VibeCodes",
    entry: "/app/bridge/src/copy-tidy-run.js",
    env: { HOME: "/h" },
    output: () => {},
    log: () => {},
    onIdle: () => { idle += 1; },
  });
  return { runner, started, idle: () => idle };
}

test("runs the tidy as plain Node, saying whether a session has just ended", () => {
  const h = harness();
  h.runner.request(false);
  assert.equal(h.started.length, 1);
  const { file, args, opts } = h.started[0];
  assert.equal(file, "/app/VibeCodes");
  assert.deepEqual(args, ["/app/bridge/src/copy-tidy-run.js"]);
  assert.equal(opts.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(opts.env.HOME, "/h");
  assert.equal(opts.env.COPY_TIDY_AFTER_END, "");
  assert.ok(opts.timeout > 0, "a stuck run can't block the next one for ever");
  assert.equal(h.runner.busy(), true);
});

test("asked while running: one more run afterwards, then idle once", () => {
  const h = harness();
  h.runner.request(false);
  h.runner.request(true);
  h.runner.request(false);
  assert.equal(h.started.length, 1, "never two at once");
  h.started[0].child.emit("exit", 0, null);
  assert.equal(h.started.length, 2);
  assert.equal(h.started[1].opts.env.COPY_TIDY_AFTER_END, "1", "the session that ended is remembered");
  assert.equal(h.idle(), 0);
  h.started[1].child.emit("exit", 0, null);
  assert.equal(h.started.length, 2);
  assert.equal(h.runner.busy(), false);
  assert.equal(h.idle(), 1);
});

test("a run that can't start still leaves the app free to quit", () => {
  const h = harness();
  h.runner.request();
  h.started[0].child.emit("error", new Error("ENOENT"));
  h.started[0].child.emit("exit", 1, null);
  assert.equal(h.runner.busy(), false);
  assert.equal(h.idle(), 1);
});

test("quitting stops the run and starts no more", () => {
  const h = harness();
  h.runner.request();
  h.runner.request(true);
  h.runner.stop();
  assert.equal(h.started[0].child.killed, true);
  h.started[0].child.emit("exit", null, "SIGTERM");
  h.runner.request();
  assert.equal(h.started.length, 1);
});

test("a start that throws is told to the app too, so it isn't left waiting", () => {
  let idle = 0;
  const warned = [];
  const runner = createCopyTidyRunner({
    spawn: () => { throw new Error("EACCES"); },
    execPath: "/app/VibeCodes",
    entry: "/app/bridge/src/copy-tidy-run.js",
    env: {},
    output: () => {},
    log: (level) => warned.push(level),
    onIdle: () => { idle += 1; },
  });
  runner.request();
  assert.equal(runner.busy(), false);
  assert.equal(idle, 1);
  assert.deepEqual(warned, ["warn"]);
});
