import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bridgeEventName } from "../../../terminal/bridge/src/session-events.js";
import { GIVEN_WORK_EVENTS, PERSON_GAVE_WORK, showsGivenWork, type SessionLine } from "./session-given-work";

// Card 1202: the site recognises these lines by name. If the Mac app rewords one, real work would
// quietly stop counting and cards would turn stale while being worked on.
const APP_LINES: [string, string, string][] = [
  ["index.js", "info", "bridge started"],
  ["index.js", "info", "peer message hooks reporting"],
  ["peer-bridge.js", "info", "no hook has ever arrived: counting the person's typed line as them speaking"],
  ["index.js", "info", "project folder ready"],
  ["peer-bridge.js", "info", "carry-on typed in"],
  ["peer-bridge.js", "info", "peer message typed in"],
  ["peer-bridge.js", "", "held peer messages typed in"],
  ["peer-bridge.js", "", "held peer messages typed in after a quiet spell"],
  ["peer-bridge.js", "warn", "peer message pasted but not submitted (state changed)"],
  ["peer-bridge.js", "warn", "chat message pasted but not submitted (state changed)"],
  ["chat-handover.js", "", "chat message handled"],
  ["chat-handover.js", "", "chat message confirmed late"],
];
it.each(APP_LINES)("the Mac app (%s) still writes '%s %s', and the site knows it", (file, level, message) => {
  expect(readFileSync(`terminal/bridge/src/${file}`, "utf8")).toContain(level ? `log("${level}", "${message}"` : `"${message}"`);
  expect(GIVEN_WORK_EVENTS).toContain(bridgeEventName(message));
});

it("knows no other lines, apart from the one the site writes itself", () => {
  expect(new Set(GIVEN_WORK_EVENTS)).toEqual(new Set([...APP_LINES.map(([, , m]) => bridgeEventName(m)), PERSON_GAVE_WORK]));
});

it("the results it looks for are the ones the Mac app writes", () => {
  const peer = readFileSync("terminal/bridge/src/peer-bridge.js", "utf8");
  expect(peer).toContain('return ok ? "delivered" : "unconfirmed"');
  const chat = readFileSync("terminal/bridge/src/chat-handover.js", "utf8");
  expect(chat).toContain('"typed" ? "passed" : outcome.outcome === "unsure" ? "unsure"');
  expect(chat).toContain('log(rep.ok ? "info" : "warn", "chat message handled", { result,');
});

// The lines below are the ones live sessions really wrote (17 Dec 2026 to 2 Jan 2027).
const line = (event: string, detail: Record<string, unknown> = {}): SessionLine => ({ event, detail: { level: "info", ...detail } });
const STARTED = line("bridge.bridge-started", { pid: 94138, helper: "0.4.16" });
const firstHook = (event: string) => line("bridge.peer-message-hooks-reporting", { event });
const NOTICE = firstHook("Notification");
const carryOn = (outcome: string) => line("bridge.carry-on-typed-in", { kind: "carry-on", outcome });
const peer = (outcome: string) => line("bridge.peer-message-typed-in", { id: "x", outcome });
const chat = (result: string) => line("bridge.chat-message-handled", { result, status: 200 });
const CHAT_NOT_SENT = line("bridge.chat-message-pasted-but-not-submitted-state-change", { level: "warn", phase: "busy" });

describe("showsGivenWork", () => {
  it.each<[string, SessionLine[]]>([
    ["an untouched reopened tab", [STARTED]],
    ["a tab whose first report is a notice that it is idle or asking", [STARTED, NOTICE]],
    ["work given before the same session was opened again", [STARTED, firstHook("UserPromptSubmit"), STARTED]],
    ["work given before, and only a notice since it was opened again", [STARTED, firstHook("UserPromptSubmit"), STARTED, NOTICE]],
    ["a team chat message that had to go back to waiting", [STARTED, chat("not_typed")]],
    ["a team chat message that could never be typed", [STARTED, chat("refused")]],
    ["a team chat message left unsent in the typing box", [STARTED, CHAT_NOT_SENT, chat("unsure")]],
    ["an unproven team chat message, where the agent can report prompts and didn't", [STARTED, NOTICE, chat("unsure")]],
    ["an unproven message from another session, where the agent can report prompts and didn't", [STARTED, NOTICE, peer("unconfirmed")]],
  ])("%s is not work given", (_what, lines) => expect(showsGivenWork(lines)).toBe(false));

  it.each<[string, SessionLine[]]>([
    ["a prompt to Claude", [STARTED, firstHook("UserPromptSubmit")]],
    ["a first prompt to Codex", [STARTED, firstHook("SessionStart")]],
    ["a first prompt to Antigravity", [STARTED, firstHook("PreInvocation")]],
    ["a prompt, then the same session opened again and given another", [STARTED, firstHook("UserPromptSubmit"), STARTED, firstHook("UserPromptSubmit")]],
    ["a new session, which starts on its opening message", [line("bridge.project-folder-ready")]],
    ["a typed line where the agent can't report prompts", [STARTED, line("bridge.no-hook-has-ever-arrived-counting-the-person-s-typ")]],
    ["a notice, then a carry-on that went in", [STARTED, NOTICE, carryOn("delivered")]],
    ["a notice, then a message from another session", [STARTED, NOTICE, peer("delivered")]],
    ["a notice, then held messages", [STARTED, NOTICE, line("bridge.held-peer-messages-typed-in", { count: 2, outcome: "delivered" })]],
    ["a notice, then a team chat message", [STARTED, NOTICE, chat("passed")]],
    ["a notice, then a team chat message proved late", [STARTED, NOTICE, chat("unsure"), line("bridge.chat-message-confirmed-late", { status: 200 })]],
    ["a notice, then a prompt the person typed", [STARTED, NOTICE, line(PERSON_GAVE_WORK)]],
    // With reporting off nothing can prove a team chat message went in, so the app always says "unsure".
    ["a team chat message where the agent can't report prompts", [STARTED, chat("unsure")]],
    ["the same after an earlier one was left unsent", [STARTED, CHAT_NOT_SENT, chat("unsure"), chat("unsure")]],
    ["a carry-on where the agent can't report prompts", [STARTED, carryOn("unconfirmed")]],
    ["a session whose opening line is gone from the record", [firstHook("UserPromptSubmit")]],
  ])("%s is work given", (_what, lines) => expect(showsGivenWork(lines)).toBe(true));
});
