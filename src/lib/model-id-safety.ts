// The shell-safety rules for a model id that ends up on a command line, shared
// by the Codex and Antigravity validators. Imports nothing, so either model
// list can use it without the two of them depending on each other.

/** Generous headroom over any realistic model id. */
export const MAX_MODEL_ID_LENGTH = 100;

export const SHELL_METACHARACTERS = /[\]`$(){}<>\\'"*?~#!;&|[]/;

/** Non-empty, length-capped, no whitespace, no shell characters. */
export function isShellSafeModelId(value: string): boolean {
  return (
    value.trim().length > 0 &&
    value.trim().length <= MAX_MODEL_ID_LENGTH &&
    !/\s/.test(value) &&
    !SHELL_METACHARACTERS.test(value)
  );
}
