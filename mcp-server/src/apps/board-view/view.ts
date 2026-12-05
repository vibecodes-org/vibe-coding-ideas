import { App, applyDocumentTheme } from "@modelcontextprotocol/ext-apps";
import { renderView, stateFromToolResult, type ViewState } from "./render";

/**
 * Entry point of the board view page. Runs inside the chat app's sandboxed
 * frame: waits for the tool result, draws it, follows the chat's light/dark
 * setting, and can only do two things back to the host: open the board link
 * and report its own height. There is nothing in it that changes the board.
 */

const root = document.getElementById("app");
if (!root) throw new Error("board view: #app missing");
const mount: HTMLElement = root;

const app = new App({ name: "VibeCodes board", version: "1.0.0" });

function show(state: ViewState) {
  renderView(mount, state, {
    onOpenBoard: (url) => {
      app.openLink({ url }).catch((e: unknown) => {
        show({ kind: "error", message: `Couldn't open VibeCodes: ${e instanceof Error ? e.message : String(e)}` });
      });
    },
  });
}

show({ kind: "loading" });

// Handlers go in before connect(): the host may send the result straight away.
app.ontoolresult = (result) => show(stateFromToolResult(result));
app.ontoolcancelled = () => show({ kind: "error", message: "The request was cancelled." });
app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
};

app
  .connect()
  .then(() => {
    const theme = app.getHostContext()?.theme;
    if (theme) applyDocumentTheme(theme);
  })
  .catch((e: unknown) => {
    show({ kind: "error", message: `Couldn't connect to the chat app: ${e instanceof Error ? e.message : String(e)}` });
  });
