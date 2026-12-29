import { useEffect } from "react";
import { isTerminalInput, isTerminalSearchShortcut } from "@/lib/terminal/search-shortcut";

export type Shortcut = "mod+b" | "mod+k";

/**
 * Bind a global keyboard shortcut. `mod` matches Cmd on Mac and Ctrl elsewhere.
 *
 * Suppressed when the focused element is an input/textarea/contenteditable
 * to avoid stealing focus while the user is typing. `inTerminal` makes one
 * exception: Cmd+K (never Ctrl+K) also works in the in-app terminal.
 */
export function useKeyboardShortcut(
  combo: Shortcut,
  handler: (event: KeyboardEvent) => void,
  { inTerminal = false }: { inTerminal?: boolean } = {}
) {
  useEffect(() => {
    const letter = combo.slice("mod+".length);

    function listener(event: KeyboardEvent) {
      const isMod = event.metaKey || event.ctrlKey;
      if (!isMod) return;
      if (event.key.toLowerCase() !== letter) return;

      const target = event.target as HTMLElement | null;
      const allowed = inTerminal && isTerminalInput(target) && isTerminalSearchShortcut(event);
      if (target && !allowed) {
        const tag = target.tagName;
        const editable =
          target.isContentEditable ||
          target.getAttribute?.("contenteditable") === "true";
        if (tag === "INPUT" || tag === "TEXTAREA" || editable) {
          return;
        }
      }

      event.preventDefault();
      handler(event);
    }

    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [combo, handler, inTerminal]);
}
