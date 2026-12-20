// Card 1158: is the agent's typing box empty? Read from a real copy of the screen, not guessed from
// the stream of partial redraws (Claude and Codex draw only what changed, so the stream cannot say).
//
// Empty means: the cursor sits right after the box's arrow (Claude ❯, Codex ›), everything after it is
// blank or the dim grey suggestion, and the row is framed by the box's lines. Codex draws those lines
// only on some terminals; on others the box is a shaded or plain strip with a blank row each side. Then
// the grey suggestion itself must be showing, which Codex only does when nothing is typed. Seen live on 17 Dec 2026
// (Claude Code 2.1.351, Codex 0.175.0): half-typed words, a recalled message, a / command, menus,
// history search, the rewind screen, the agents panel and the ! shell prompt all read as not empty.
// Anything it does not recognise is "not empty", and the caller falls back to its stricter rules.
import xterm from "@xterm/headless";

const ARROW = { claude: "❯", codex: "›" };

/** @param {{ agent: string, cols?: number, rows?: number }} opts */
export function createScreenBox({ agent, cols = 80, rows = 24 }) {
  const arrow = ARROW[agent];
  const term = arrow ? new xterm.Terminal({ cols, rows, scrollback: 0, allowProposedApi: true }) : null;
  const rowText = (y) => (y < 0 || y >= term.rows ? "" : term.buffer.active.getLine(term.buffer.active.baseY + y)?.translateToString(true) ?? "");
  const isFrame = (y) => /^\s*─{3}/.test(rowText(y));

  return {
    /** Terminal output, as printed. @param {string} data */
    write(data) {
      term?.write(data);
    },
    /** Keep the copy the same size as the real terminal. @param {number} c @param {number} r */
    resize(c, r) {
      if (term && c > 0 && r > 0 && (c !== term.cols || r !== term.rows)) term.resize(c, r);
    },
    /** @returns {boolean} true only when the empty box is plainly there with the cursor in it */
    isEmpty() {
      if (!term) return false;
      const b = term.buffer.active;
      const line = b.getLine(b.baseY + b.cursorY);
      if (!line || b.cursorX !== 2 || line.getCell(0)?.getChars() !== arrow) return false;
      const framed = isFrame(b.cursorY - 1) && isFrame(b.cursorY + 1);
      const strip = agent === "codex" && rowText(b.cursorY - 1).trim() === "" && rowText(b.cursorY + 1).trim() === "";
      if (!framed && !strip) return false;
      let suggestion = "";
      for (let x = 1; x < term.cols; x++) {
        const cell = line.getCell(x);
        const ch = cell?.getChars() ?? "";
        if (ch.trim() !== "" && !cell.isDim()) return false;
        suggestion += ch || " ";
      }
      suggestion = suggestion.trim();
      // Claude's own box says nothing, 'Try "…"', or (newer versions) a dim suggested next reply such as
      // "Yes it's on", with the cursor before it. All of that is dim, and typed text never is, so dim text
      // is an empty box. Its agents screen (Left arrow) has a look-alike box, "describe a task for a new
      // session", and a message typed there would start another session.
      if (agent === "claude") return !/^describe a task/i.test(suggestion);
      return framed || suggestion !== "";
    },
    /** A turn is visibly running. */
    isWorking() {
      if (!term) return false;
      for (let y = 0; y < term.rows; y++) if (/esc to interrupt/i.test(rowText(y))) return true;
      return false;
    },
  };
}
