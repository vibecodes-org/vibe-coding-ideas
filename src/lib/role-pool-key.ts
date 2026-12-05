import type { IdeaAgentWithDetails } from "@/types";

/**
 * A stable text key for "who is on the team": the sorted list of
 * bot id, role and name. Order does not matter; a change of membership,
 * role or name changes the key. Mirrors what roleMatchSignature treats as
 * the team, without the hashing.
 */
export function rolePoolKey(agents: IdeaAgentWithDetails[]): string {
  return agents
    .map((a) => `${a.bot_id}:${a.bot?.role ?? ""}:${a.bot?.name ?? ""}`)
    .sort()
    .join("|");
}
