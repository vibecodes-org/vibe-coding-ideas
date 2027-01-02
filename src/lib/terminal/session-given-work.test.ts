import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { bridgeEventName } from "../../../terminal/bridge/src/session-events.js";
import { GIVEN_WORK_EVENTS } from "./session-given-work";

// Card 1202: the site recognises these lines by name. If the Mac app rewords one, real work would
// quietly stop counting and cards would turn stale while being worked on.
it.each([
  ["index.js", "peer message hooks reporting"],
  ["peer-bridge.js", "no hook has ever arrived: counting the person's typed line as them speaking"],
  ["index.js", "project folder ready"],
])("the Mac app (%s) still writes '%s', and the site knows it", (file, message) => {
  expect(readFileSync(`terminal/bridge/src/${file}`, "utf8")).toContain(`log("info", "${message}"`);
  expect(GIVEN_WORK_EVENTS).toContain(bridgeEventName(message));
});

it("knows no other lines", () => expect(GIVEN_WORK_EVENTS).toHaveLength(3));
