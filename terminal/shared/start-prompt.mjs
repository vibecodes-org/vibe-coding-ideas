// The short pointer that replaces a starting prompt on an agent's command
// line (card e19e0788). `ps` shows every account the full command line and
// `pkill -f "<phrase>"` matches it, so the full prompt goes into a private
// file and only this pointer rides on the command line. Shared by the bridge
// (in-app sessions) and the helper's desktop-Codex launch script.

export const START_PROMPT_POINTER_BEFORE = "Your starting task is in the file ";
export const START_PROMPT_POINTER_AFTER = ". Read that file in full now, then do exactly what it says.";

/** @param {string} filePath */
export function startPromptPointer(filePath) {
  return `${START_PROMPT_POINTER_BEFORE}${filePath}${START_PROMPT_POINTER_AFTER}`;
}
