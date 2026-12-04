// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildBoardViewSource, OUTPUT } from "../../../../scripts/build-board-view.mjs";
import { BOARD_VIEW_HTML } from "./board-view-html.generated";
import { BOARD_VIEW_MIME_TYPE, BOARD_VIEW_URI, registerBoardViewResource } from "./resource";

describe("generated board view page", () => {
  it("is up to date with view.html and view.ts (run `npm run build:board-view` if this fails)", async () => {
    const fresh: string = await buildBoardViewSource();
    const committed = await readFile(OUTPUT as string, "utf8");
    expect(path.basename(OUTPUT as string)).toBe("board-view-html.generated.ts");
    expect(committed).toBe(fresh);
  }, 60000);

  it("loads nothing from outside the page", () => {
    expect(BOARD_VIEW_HTML).not.toMatch(/<script[^>]*\ssrc=/i);
    expect(BOARD_VIEW_HTML).not.toMatch(/<link[^>]*\shref=/i);
    const css = BOARD_VIEW_HTML.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
    expect(css.length).toBeGreaterThan(0);
    expect(css).not.toMatch(/@import|url\(/i);
    expect(BOARD_VIEW_HTML.match(/<script/gi)).toHaveLength(1);
  });
});

describe("registerBoardViewResource", () => {
  it("serves the page with the app mime type and an empty content policy", async () => {
    const calls: unknown[][] = [];
    registerBoardViewResource({ registerResource: (...args: unknown[]) => void calls.push(args) });
    expect(calls).toHaveLength(1);
    const [, uri, config, read] = calls[0] as [string, string, Record<string, unknown>, (u: URL) => Promise<{ contents: Record<string, unknown>[] }>];
    expect(uri).toBe(BOARD_VIEW_URI);
    expect(config.mimeType).toBe(BOARD_VIEW_MIME_TYPE);
    expect(config._meta).toMatchObject({ ui: { csp: { connectDomains: [], resourceDomains: [] } } });
    const out = await read(new URL(BOARD_VIEW_URI));
    expect(out.contents[0]).toMatchObject({ uri: BOARD_VIEW_URI, mimeType: "text/html;profile=mcp-app", text: BOARD_VIEW_HTML });
  });
});
