import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

// `toast` is callable (the neutral nudge) AND has .error/.success.
const toastFn = vi.fn();
const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: Object.assign((...a: unknown[]) => toastFn(...a), {
    error: (...a: unknown[]) => toastError(...a),
    success: (...a: unknown[]) => toastSuccess(...a),
  }),
}));

// Capture router.push so we can assert the post-launch board navigation.
const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// Partial mock: buildBoundedDeepLink is a spy that calls the real one by default.
vi.mock("./launch-claude-code", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./launch-claude-code")>();
  return { ...actual, buildBoundedDeepLink: vi.fn(actual.buildBoundedDeepLink) };
});

// Memory-limit sources: viewer's personal value and the site default.
let viewerAutoCompact: { claude: number | null; codex: number | null } | undefined;
let platformAutoCompact: number | null | undefined;
vi.mock("@/hooks/use-viewer-terminal-auto-compact", () => ({
  useViewerTerminalAutoCompact: () => viewerAutoCompact,
}));
vi.mock("@/hooks/use-platform-terminal-auto-compact-default", () => ({
  usePlatformTerminalAutoCompactDefault: () => platformAutoCompact,
}));

import { useLaunchClaudeCode } from "./use-launch-claude-code";
import {
  mcpEndpoint,
  buildBoundedDeepLink,
  buildClaudeDeepLink,
  buildCompactPromptEssentials,
  MAX_DEEP_LINK_URL_LENGTH,
} from "./launch-claude-code";

const APP_URL =
  process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, "") || "https://vibecodes.co.uk";

// The deep link is fired via a hidden <a>.click() (NOT window.location.assign,
// which would cancel the router.push). Spy on the anchor click + capture the
// raw href it was given (getAttribute, not .href, to avoid jsdom URL mangling).
let clickSpy: ReturnType<typeof vi.spyOn>;
let lastHref: string;
beforeEach(() => {
  viewerAutoCompact = { claude: null, codex: null };
  platformAutoCompact = 300000;
  vi.useFakeTimers();
  lastHref = "";
  clickSpy = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      lastHref = this.getAttribute("href") ?? "";
    });
});
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  clickSpy.mockRestore();
  vi.clearAllMocks();
});

describe("useLaunchClaudeCode — launch deep link", () => {
  it("fires a compact claude-cli:// deep link carrying the MCP setup + this idea's board", () => {
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-123", ideaTitle: "Recipe App" })
    );

    act(() => result.current.launch());

    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(lastHref.startsWith("claude-cli://open?")).toBe(true);

    const q = decodeURIComponent(lastHref.split("q=")[1].split("&")[0]);
    // MCP auto-setup is always present (this is what connects the user).
    expect(q).toContain(`claude mcp add -s local --transport http vibecodes ${mcpEndpoint(APP_URL)}`);
    // And it picks up THIS idea's board via get_board (not get_my_tasks).
    expect(q).toContain("idea_id idea-123");
    expect(q).toContain("get_board");
    expect(q).toContain("Recipe App");
  });

  it("navigates to this idea's board after firing the deep link", () => {
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-123", ideaTitle: "Recipe App" })
    );

    act(() => result.current.launch());

    expect(clickSpy).toHaveBeenCalledTimes(1); // deep link fired (via anchor, not location.assign)
    expect(pushMock).toHaveBeenCalledWith("/ideas/idea-123/board"); // then routed to the board
  });

  it("does NOT navigate when the browser blocks the scheme (click throws)", () => {
    clickSpy.mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-1", ideaTitle: "T" })
    );

    act(() => result.current.launch());

    expect(pushMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(
      "Your browser blocked the launch",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Copy command" }),
      })
    );
  });

  it("includes the repo slug when the idea has a github_url", () => {
    const { result } = renderHook(() =>
      useLaunchClaudeCode({
        ideaId: "idea-9",
        ideaTitle: "Repo idea",
        ideaGithubUrl: "https://github.com/acme/widgets",
      })
    );

    act(() => result.current.launch());
    expect(lastHref).toContain("repo=acme%2Fwidgets");
  });

  it("shows the neutral fallback nudge when the scheme race times out (no blur, still focused)", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-1", ideaTitle: "T" })
    );

    act(() => result.current.launch());
    act(() => {
      vi.advanceTimersByTime(1300);
    });
    expect(toastFn).toHaveBeenCalledWith(
      "Opening Claude Code…",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Copy command" }),
      })
    );
  });

  it("does NOT show the fallback nudge when the page hides (handler took over)", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-1", ideaTitle: "T" })
    );

    act(() => result.current.launch());
    act(() => {
      window.dispatchEvent(new Event("blur"));
      vi.advanceTimersByTime(1300);
    });
    expect(toastFn).not.toHaveBeenCalled();
  });

  it("guards against double-launch within the race window", () => {
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-1", ideaTitle: "T" })
    );

    act(() => {
      result.current.launch();
      result.current.launch();
    });
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});

const MAX_REPO = `https://github.com/${"o".repeat(39)}/${"r".repeat(100)}`;

describe("useLaunchClaudeCode — shared bounded link builder", () => {
  it("builds the link only through buildBoundedDeepLink: once, cap 1900, no cwd, default policy", () => {
    const spy = vi.mocked(buildBoundedDeepLink);
    spy.mockClear();
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-1", ideaTitle: "T", ideaGithubUrl: "https://github.com/acme/widgets" })
    );
    act(() => result.current.launch());
    expect(spy).toHaveBeenCalledTimes(1);
    const arg = spy.mock.calls[0][0];
    expect(arg.cap).toBe(1900);
    expect(arg.cwd).toBeUndefined();
    expect(arg.cwdPolicy).toBeUndefined();
  });

  it.each([
    ["300-char title", "x".repeat(300)],
    ["long unicode and ampersand title", "Café & Ünïcode ✓ ".repeat(30)],
  ])("keeps the fired link within the cap for a maximum-length repo and a %s", (_n, title) => {
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-1", ideaTitle: title, ideaGithubUrl: MAX_REPO })
    );
    act(() => result.current.launch());
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(lastHref.length).toBeLessThanOrEqual(MAX_DEEP_LINK_URL_LENGTH);
    expect(lastHref).toContain("repo=");
    expect(lastHref).not.toContain("cwd=");
  });

  it.each([
    ["no repo", undefined],
    ["normal repo", "https://github.com/acme/widgets"],
    ["maximum repo", MAX_REPO],
  ])("fires exactly the helper's url (%s)", (_n, repoUrl) => {
    const title = "Recipe & App ".repeat(20);
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-1", ideaTitle: title, ideaGithubUrl: repoUrl })
    );
    act(() => result.current.launch());
    const essentials = buildCompactPromptEssentials({
      appUrl: APP_URL,
      ideaId: "idea-1",
      ideaTitle: title,
      mode: repoUrl ? "existing" : "new",
      repoUrl,
    });
    const expected = buildBoundedDeepLink({
      essentials,
      cap: MAX_DEEP_LINK_URL_LENGTH,
      buildLink: ({ prompt, cwd }) => buildClaudeDeepLink({ prompt, cwd, repo: repoUrl }),
    });
    expect(expected.ok).toBe(true);
    if (expected.ok) expect(lastHref).toBe(expected.url);
  });

  it("fires nothing and offers Copy command when the helper refuses, then lets Launch run again", () => {
    const spy = vi.mocked(buildBoundedDeepLink);
    spy.mockReturnValueOnce({ ok: false });
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-1", ideaTitle: "T" })
    );
    act(() => result.current.launch());
    expect(clickSpy).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith("Couldn't open Claude Code", {
      description: "Copy the command and run it in your terminal instead.",
      action: expect.objectContaining({ label: "Copy command" }),
    });
    spy.mockClear();
    act(() => result.current.launch());
    expect(spy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});

describe("useLaunchClaudeCode — copy command", () => {
  it("copies a `claude` launch command containing the (verbose) bootstrap prompt", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      writable: true,
      configurable: true,
    });

    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-77", ideaTitle: "Copy me" })
    );

    await act(async () => {
      await result.current.copyCommand();
    });

    expect(writeText).toHaveBeenCalledTimes(1);
    const cmd = writeText.mock.calls[0][0] as string;
    expect(cmd).toContain("claude ");
    expect(cmd).toContain("idea_id: idea-77");
    expect(toastSuccess).toHaveBeenCalledWith(
      "Launch command copied — paste it in your terminal"
    );
  });
});

describe("useLaunchClaudeCode — copy command memory limit", () => {
  async function copied(): Promise<string> {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      writable: true,
      configurable: true,
    });
    const { result } = renderHook(() =>
      useLaunchClaudeCode({ ideaId: "idea-77", ideaTitle: "Copy me" })
    );
    await act(async () => {
      await result.current.copyCommand();
    });
    return writeText.mock.calls[0][0] as string;
  }

  it("adds the site default memory limit", async () => {
    expect(await copied()).toMatch(/(^|&& )claude --autocompact 300000 '/);
  });

  it("a personal value wins over the site default", async () => {
    viewerAutoCompact = { claude: 150000, codex: null };
    const cmd = await copied();
    expect(cmd).toMatch(/(^|&& )claude --autocompact 150000 '/);
    expect(cmd).not.toContain("300000");
  });

  it("adds no flag when both are empty", async () => {
    platformAutoCompact = null;
    expect(await copied()).not.toContain("--autocompact");
  });
});
