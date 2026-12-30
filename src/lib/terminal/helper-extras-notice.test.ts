import { describe, expect, it } from "vitest";
import { copyIsElsewhere, olderHelperNotices, type LaunchAsks } from "./helper-extras-notice";

const asks = (over: Partial<LaunchAsks> = {}): LaunchAsks => ({
  sid: "s1",
  agent: "codex",
  copy: false,
  auto: false,
  remoteControl: false,
  model: false,
  ...over,
});

const TIERS =
  "Your VibeCodes Mac app is too old to use Antigravity's workflow tiers, so its steps run on this session's own model.";
const OWN_DEFAULT =
  "Your VibeCodes Mac app is too old to start Antigravity on the chosen model and effort, so this session is using Antigravity's own default.";
const CODEX_COPY =
  "Your VibeCodes Mac app is too old to give Codex its own copy, so this session is sharing the project folder.";

describe("olderHelperNotices", () => {
  it("says nothing to a new enough app, or before the app says its version", () => {
    const all = { copy: true, auto: true, remoteControl: true, model: true };
    for (const agent of ["codex", "antigravity"] as const) {
      expect(olderHelperNotices(asks({ agent, ...all }), "0.4.20")).toEqual([]);
      expect(olderHelperNotices(asks({ agent, ...all }), "0.5.0")).toEqual([]);
      expect(olderHelperNotices(asks({ agent, ...all }), null)).toEqual([]);
      expect(olderHelperNotices(asks({ agent, ...all }), "garbage")).toEqual([]);
    }
  });

  it("uses the approved words for Codex's copy", () => {
    expect(olderHelperNotices(asks({ copy: true }), "0.4.19")).toEqual([CODEX_COPY]);
  });

  it("always tells an Antigravity session its tiers can't be used", () => {
    expect(olderHelperNotices(asks({ agent: "antigravity" }), "0.4.19")).toEqual([TIERS]);
  });

  it("says so when the chosen Antigravity model and effort were left out", () => {
    expect(olderHelperNotices(asks({ agent: "antigravity", model: true }), "0.4.19")).toEqual([TIERS, OWN_DEFAULT]);
  });

  // "My machine's default" and a resume send no model, so there is nothing to lose.
  it("says nothing about the model when none was sent", () => {
    expect(olderHelperNotices(asks({ agent: "antigravity", model: false }), "0.4.19")).not.toContain(OWN_DEFAULT);
  });

  it("keeps the model line to Antigravity, since older apps pass the other two on", () => {
    expect(olderHelperNotices(asks({ agent: "codex", model: true }), "0.4.19")).toEqual([]);
    expect(olderHelperNotices(asks({ agent: "claude", model: true }), "0.4.19")).toEqual([]);
  });

  it("says PC on Windows for the model line too", () => {
    expect(olderHelperNotices(asks({ agent: "antigravity", model: true }), "0.4.19", { os: "windows" })[1]).toBe(
      OWN_DEFAULT.replace("Mac app", "PC app"),
    );
  });

  it("names each thing that was left out", () => {
    const notices = olderHelperNotices(asks({ agent: "antigravity", copy: true, auto: true, remoteControl: true }), "0.4.19");
    expect(notices).toHaveLength(4);
    expect(notices[0]).toBe(TIERS);
    expect(notices[1]).toContain("give Antigravity its own copy");
    expect(notices[2]).toContain("auto mode with Antigravity");
    expect(notices[3]).toContain("Remote Control for Antigravity");
  });

  it("leaves Claude Code alone and says nothing when nothing was asked of Codex", () => {
    expect(olderHelperNotices(asks({ agent: "claude", copy: true, auto: true, remoteControl: true }), "0.4.19")).toEqual([]);
    expect(olderHelperNotices(asks(), "0.4.19")).toEqual([]);
  });

  it("drops only the copy notice when the other session is on another Mac", () => {
    const got = olderHelperNotices(asks({ copy: true, auto: true }), "0.4.19", { copyElsewhere: true });
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("auto mode");
  });

  it("says PC on Windows", () => {
    expect(olderHelperNotices(asks({ copy: true }), "0.4.19", { os: "windows" })[0]).toContain("VibeCodes PC app");
  });
});

describe("copyIsElsewhere", () => {
  const row = (sid: string, machineLabel: string | null, over: { status?: string; ideaId?: string } = {}) => ({
    sid,
    machineLabel,
    status: over.status ?? "active",
    ideaId: over.ideaId ?? "idea",
  });
  const where = { sid: "me", ideaId: "idea", myMachines: ["this-mac.local"] };

  it("is true only when every other live session on this board is known to be on another Mac", () => {
    expect(copyIsElsewhere([row("me", "this-mac.local"), row("a", "other-mac.local")], where)).toBe(true);
    expect(copyIsElsewhere([row("a", "other-mac.local"), row("b", "this-mac.local")], where)).toBe(false);
  });

  it("is false when that can't be known", () => {
    expect(copyIsElsewhere([row("a", null)], where)).toBe(false);
    expect(copyIsElsewhere([], where)).toBe(false);
    expect(copyIsElsewhere([row("a", "other-mac.local")], { ...where, myMachines: [] })).toBe(false);
    expect(
      copyIsElsewhere([row("a", "other-mac.local", { status: "ended" }), row("b", "other-mac.local", { ideaId: "x" })], where),
    ).toBe(false);
  });
});
