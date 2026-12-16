import { describe, it, expect } from "vitest";
import {
  INITIAL_UPDATE_FLOW_STATE,
  UPDATE_HELPER_UNREACHABLE_COPY,
  UPDATE_QUIESCE_TIMEOUT_COPY,
  UPDATE_READY_COPY,
  isUpdateFlowSettled,
  settledNoticeCopy,
  updateFlowReducer,
  updateConfirmBody,
  type UpdateFlowState,
} from "./helper-update-flow";

describe("updateFlowReducer", () => {
  it("no live sessions -> update-clicked skips the confirm, straight to quiescing", () => {
    const next = updateFlowReducer(INITIAL_UPDATE_FLOW_STATE, { type: "update-clicked", sessionCount: 0 });
    expect(next).toEqual({ phase: "quiescing" });
  });

  it("live sessions -> update-clicked goes to confirming with the count carried", () => {
    const next = updateFlowReducer(INITIAL_UPDATE_FLOW_STATE, { type: "update-clicked", sessionCount: 2 });
    expect(next).toEqual({ phase: "confirming", sessionCount: 2 });
  });

  it("confirming -> confirmed -> quiescing", () => {
    const confirming: UpdateFlowState = { phase: "confirming", sessionCount: 2 };
    expect(updateFlowReducer(confirming, { type: "confirmed" })).toEqual({ phase: "quiescing" });
  });

  it("confirming -> cancelled -> idle (cancel is free, nothing happened yet)", () => {
    const confirming: UpdateFlowState = { phase: "confirming", sessionCount: 2 };
    expect(updateFlowReducer(confirming, { type: "cancelled" })).toEqual({ phase: "idle" });
  });

  it("quiescing -> quiesce-settled -> ready", () => {
    const quiescing: UpdateFlowState = { phase: "quiescing" };
    expect(updateFlowReducer(quiescing, { type: "quiesce-settled" })).toEqual({ phase: "ready" });
  });

  it("quiescing -> quiesce-timed-out -> quiesce-timeout", () => {
    const quiescing: UpdateFlowState = { phase: "quiescing" };
    expect(updateFlowReducer(quiescing, { type: "quiesce-timed-out" })).toEqual({ phase: "quiesce-timeout" });
  });

  it("quiescing -> quiesce-undelivered -> helper-unreachable (relay had no live helper connection — NOT 'ready')", () => {
    // Nick, 6 Sep 2026 (card 3280f13c): the relay answered delivered:false,
    // the old flow reported "the helper has closed", Finder said "in use".
    const quiescing: UpdateFlowState = { phase: "quiescing" };
    expect(updateFlowReducer(quiescing, { type: "quiesce-undelivered" })).toEqual({ phase: "helper-unreachable" });
  });

  it("reset returns to idle from any phase", () => {
    expect(updateFlowReducer({ phase: "ready" }, { type: "reset" })).toEqual(INITIAL_UPDATE_FLOW_STATE);
    expect(updateFlowReducer({ phase: "quiesce-timeout" }, { type: "reset" })).toEqual(INITIAL_UPDATE_FLOW_STATE);
    expect(updateFlowReducer({ phase: "helper-unreachable" }, { type: "reset" })).toEqual(INITIAL_UPDATE_FLOW_STATE);
  });

  it("out-of-phase events are no-ops (never transition from an unrelated phase)", () => {
    expect(updateFlowReducer(INITIAL_UPDATE_FLOW_STATE, { type: "confirmed" })).toEqual(INITIAL_UPDATE_FLOW_STATE);
    expect(updateFlowReducer(INITIAL_UPDATE_FLOW_STATE, { type: "quiesce-settled" })).toEqual(
      INITIAL_UPDATE_FLOW_STATE,
    );
    const ready: UpdateFlowState = { phase: "ready" };
    expect(updateFlowReducer(ready, { type: "cancelled" })).toEqual(ready);
  });
});

describe("settled-phase helpers", () => {
  it("isUpdateFlowSettled is true for exactly the three end phases", () => {
    expect(isUpdateFlowSettled("ready")).toBe(true);
    expect(isUpdateFlowSettled("quiesce-timeout")).toBe(true);
    expect(isUpdateFlowSettled("helper-unreachable")).toBe(true);
    expect(isUpdateFlowSettled("idle")).toBe(false);
    expect(isUpdateFlowSettled("confirming")).toBe(false);
    expect(isUpdateFlowSettled("quiescing")).toBe(false);
  });

  it("settledNoticeCopy: only 'ready' claims the helper has closed", () => {
    expect(settledNoticeCopy("ready")).toBe(UPDATE_READY_COPY);
    expect(settledNoticeCopy("quiesce-timeout")).toBe(UPDATE_QUIESCE_TIMEOUT_COPY);
    expect(settledNoticeCopy("helper-unreachable")).toBe(UPDATE_HELPER_UNREACHABLE_COPY);
    expect(UPDATE_HELPER_UNREACHABLE_COPY).not.toContain("has closed");
    expect(UPDATE_HELPER_UNREACHABLE_COPY).toContain("Activity Monitor");
  });
});

describe("updateConfirmBody", () => {
  // Card 6b2cb8ac (decision 9, mock 4d): the update closes only this Mac's
  // helper, so the confirm says "on this Mac".
  it("pluralizes the session count and says 'on this Mac'", () => {
    expect(updateConfirmBody(1)).toBe(
      "Your 1 running session on this Mac will end first — the AI tools stop on your machine, and your files stay where they are. You can start fresh sessions as soon as the update finishes.",
    );
    expect(updateConfirmBody(2)).toBe(
      "Your 2 running sessions on this Mac will end first — the AI tools stop on your machine, and your files stay where they are. You can start fresh sessions as soon as the update finishes.",
    );
  });
});
