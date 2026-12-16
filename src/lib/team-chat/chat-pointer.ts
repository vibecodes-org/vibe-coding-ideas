/**
 * The one-time "New: message your AI sessions here" pointer by the Chat button.
 *
 * "Seen" is kept in this browser's local storage (one key for every project), so it carries
 * across projects but NOT across a person's other browsers or devices. A browser that blocks
 * storage must not break the page, and must not nag on every visit either: when the store cannot
 * be read the pointer counts as already seen and is not shown.
 */
export const CHAT_POINTER_KEY = "vc-chat-pointer-seen";

/** True when the pointer has been dealt with, or when this browser will not say. */
export function chatPointerSeen(): boolean {
  try {
    return window.localStorage.getItem(CHAT_POINTER_KEY) === "1";
  } catch {
    return true;
  }
}

/** Remember for good that the pointer is done. A blocked store is ignored (the page still hides it). */
export function markChatPointerSeen(): void {
  try {
    window.localStorage.setItem(CHAT_POINTER_KEY, "1");
  } catch {
    // Blocked or full storage: nothing to do.
  }
}
