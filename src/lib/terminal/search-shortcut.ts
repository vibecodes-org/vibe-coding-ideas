/**
 * Cmd+K inside the in-app terminal (card 4adddb9c, stage 4): it opens the
 * search instead of being ignored like in every other text box. Ctrl+K belongs
 * to the terminal ("delete to the end of the line"), so only Cmd on its own
 * counts; any other modifier with it leaves the key to the terminal.
 */
export function isTerminalSearchShortcut(e: {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}): boolean {
  return e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k";
}

/** The hidden textarea xterm takes its typing through. */
export function isTerminalInput(target: EventTarget | null): target is HTMLTextAreaElement {
  return target instanceof HTMLTextAreaElement && target.classList.contains("xterm-helper-textarea");
}
