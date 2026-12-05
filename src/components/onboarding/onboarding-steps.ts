/**
 * Counted onboarding sequence (3 steps). The "creating" loading view is a
 * sub-state of the Project step and is NOT counted. After it, the person goes
 * straight to their board; the starter tasks are written in the background.
 *
 *   0 Welcome · 1 Profile · 2 Project
 *
 * Internal `step` state values used by the dialog are the same: 0 Welcome ·
 * 1 Profile · 2 Project (form / creating).
 */
export const TOTAL_STEPS = 3;

/** Map the internal `step` state to the counted indicator index (0-based). */
export function indicatorIndex(step: number): number {
  switch (step) {
    case 0:
      return 0; // Welcome
    case 1:
      return 1; // Profile
    case 2:
      return 2; // Project (form / creating)
    default:
      return 0;
  }
}

/**
 * The kit id to apply when creating the first project. "Custom" means "no kit":
 * applying it would record a Custom kit on the idea, which hides the board's
 * "Apply a Kit" shortcut later. Matches the New Idea form.
 */
export function kitIdToApply(
  kit: { id: string; name: string } | null | undefined
): string | undefined {
  if (!kit || kit.name === "Custom") return undefined;
  return kit.id;
}
