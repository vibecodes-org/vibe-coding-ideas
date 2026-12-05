import { BOARD_VIEW_HTML } from "./board-view-html.generated";

/**
 * The board view page, served as an MCP "app" resource. Chat apps that can
 * show views fetch this when show_board is called; Claude Code never does.
 *
 * The version is in the address because hosts may cache the page by address:
 * bump it on any breaking change to the view or to the data it reads.
 */
export const BOARD_VIEW_URI = "ui://vibecodes/board-view-v1.html";
export const BOARD_VIEW_MIME_TYPE = "text/html;profile=mcp-app";

/** The page is fully self-contained: it may not load or call anything outside itself. */
const BOARD_VIEW_UI_META = {
  prefersBorder: true,
  csp: { connectDomains: [], resourceDomains: [] },
};

// Duck-typed so the app's and mcp-server's copies of the SDK both fit.
type ResourceServer = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerResource: (...args: any[]) => any;
};

/**
 * Registers the view page. Call on the RAW server object, not the one wrapped by
 * instrumentServer (the wrapper only carries registerTool).
 */
export function registerBoardViewResource(server: ResourceServer): void {
  server.registerResource(
    "board_view",
    BOARD_VIEW_URI,
    {
      title: "VibeCodes board view",
      description: "Read-only board view shown inside the chat by show_board.",
      mimeType: BOARD_VIEW_MIME_TYPE,
      _meta: { ui: BOARD_VIEW_UI_META },
    },
    async (uri: URL) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: BOARD_VIEW_MIME_TYPE,
          text: BOARD_VIEW_HTML,
          _meta: { ui: BOARD_VIEW_UI_META },
        },
      ],
    })
  );
}
