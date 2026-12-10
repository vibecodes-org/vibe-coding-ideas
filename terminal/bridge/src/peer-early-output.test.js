// Card 1139: the pty output handler calls peerBridge.noteOutput(). A promptless
// launch spawns the pty before the message helper is built, so `peerBridge`
// must be declared above every place that can run that early. A `let` declared
// later throws "Cannot access 'peerBridge' before initialization" and loses the
// first output (this broke four terminal integration tests on CI). The real
// launch tests in terminal/test cover it end to end; this guards the order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("./index.js", import.meta.url), "utf8");

test("peerBridge is declared once, before spawnPty and before its first use", () => {
  const decls = [...src.matchAll(/^\s*let peerBridge\b/gm)];
  assert.equal(decls.length, 1);
  const declAt = decls[0].index;
  assert.ok(declAt < src.indexOf("function spawnPty("), "declared after spawnPty");
  const firstUse = src.search(/peerBridge\??\./);
  assert.ok(declAt < firstUse, "used before it is declared");
});
