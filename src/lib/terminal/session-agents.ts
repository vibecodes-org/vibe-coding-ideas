// In-app terminal — the board's agents as real Claude Code and Codex
// subagents (tasks 59889027, e16d69e8).
//
// Until now a workflow step's persona only ever reached the worker as text:
// claim_next_step told the orchestrator to "spawn a subagent whose system
// prompt IS the persona", but Claude Code's Agent tool has no system-prompt
// field, so the worker was a general-purpose subagent with the persona pasted
// into its message (and edited along the way in ~29% of runs). Claude Code's
// `--agents '<json>'` flag defines session-only subagents — nothing is saved
// to disk — whose `prompt` IS their system prompt and whose `model`/`effort`
// are part of the definition. The bridge fetches this payload from
// POST /api/terminal/session/agents and passes it at launch; claim_next_step
// then names the matching subagent (see sessionAgentClaimHint). Codex has no
// such flag, so for a Codex launch the bridge writes the same definitions out
// as temporary agent-role files (terminal/bridge/src/session-agents.js) —
// `prompt` becomes the role's developer instructions.
//
// Both sides derive the subagent's name and tag from the same inputs with the
// functions below, so a session whose definitions have gone stale (persona
// edited, tier remapped) simply doesn't match and falls back to the old path.

import { createHash } from "node:crypto";
import { logger } from "../logger";
import { buildSkillsSection, personaWithSkills } from "../skills-section";
import { SYNC_MARKER } from "./session-agent-files";
import { agentPersonaBody, disallowedToolsFor, type HelperAgents, type ToolAccess } from "../agent-tool-access";
import { antigravityEffortWithin, antigravityHandOffName, type AntigravityEffort } from "../antigravity-models";
import { OWN_AGENT_HOOK_VERSION, buildOwnAgentHooks, type OwnAgentHooks } from "../workflow/own-agent";

export type SessionAgentTier = "frontier" | "standard" | "cheap";

/**
 * Upper bound on the serialized payload. It travels as a single argv element
 * (macOS allows ~1 MB of argv + env); the busiest board measured ~96 KB. The
 * bridge drops the WHOLE list past this, so buildSessionAgents packs to it
 * itself: waiting agents first (skill content is dropped before any agent is,
 * see namesOnlyTag), then template-only agents into the room left.
 */
export const SESSION_AGENTS_MAX_BYTES = 200_000;

/** First 8 hex chars of the persona's sha256 — enough to spot an edit. */
export function personaHash(systemPrompt: string): string {
  return createHash("sha256").update(systemPrompt, "utf8").digest("hex").slice(0, 8);
}

/**
 * `vc-<name>-<bot id prefix>[-<tier>]`. The bot id prefix keeps two agents
 * with the same name (e.g. the two "Sentinel" seeds) apart; Auto steps (no
 * tier) get the untiered variant. A step with its own effort level (card
 * 5e654dd1, stage 5) is a separate definition, `…-<tier>-<level>`; steps
 * without one keep the name above, unchanged.
 */
export function sessionAgentName(
  bot: { id: string; name: string },
  tier: SessionAgentTier | null,
  stepEffort?: string | null,
): string {
  const slug =
    bot.name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "agent";
  const idPart = bot.id.replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
  const level = tier && stepEffort && /^[a-z]+$/.test(stepEffort) ? `-${stepEffort}` : "";
  return `vc-${slug}-${idPart}${tier ? `-${tier}` : ""}${level}`;
}

/**
 * The helper's name for one of the three agents. Antigravity takes the model
 * and effort when it hands work over (card ea6519ad), so it has one helper per
 * board agent: no level and no effort in the name.
 */
export function sessionAgentNameFor(
  agent: "claude" | "codex" | "antigravity",
  bot: { id: string; name: string },
  tier: SessionAgentTier | null,
  stepEffort?: string | null,
): string {
  return agent === "antigravity" ? sessionAgentName(bot, null) : sessionAgentName(bot, tier, stepEffort);
}

/**
 * The tag that ends the subagent's description. The orchestrator matches it
 * against the claim, so any change to the persona, to the skills text the step
 * is sent, or to the tier's resolved model/effort since launch reads as "not
 * this agent". `skillsText` is the exact Skills section buildSkillsSection
 * produces ("" for an agent without skills, which leaves the hash as it was
 * before skills were fingerprinted).
 */
export function sessionAgentTag(
  systemPrompt: string,
  model: string | null,
  effort: string | null,
  skillsText: string = "",
): string {
  // The hook version is part of what the hash covers, so bumping it makes every
  // saved agent copy read as stale once and re-sync with the new hook (card 24936814).
  const hashed = `${personaWithSkills(systemPrompt, skillsText)}\n#own-agent-hook:${OWN_AGENT_HOOK_VERSION}`;
  return `[vc ${personaHash(hashed)} ${model ?? "auto"} ${effort ?? "auto"}]`;
}

/**
 * Tag for a definition that couldn't carry the full skill text (payload over
 * budget). The hash slot isn't hex, so it can never equal a claim's tag, and
 * the claim text also refuses it as a same-persona alternative.
 *
 * This is a VibeCodes fault, never normal (card db4c7f7b, Nick 28 Oct): the
 * largest live agent prompt is about 5k characters and the largest skills
 * total about 1.3k, far under the budgets. It is logged at warn level, and
 * the session is told to stop and report it rather than run a stand-in. It no
 * longer means "run the step on the general path".
 */
function namesOnlyTag(model: string | null, effort: string | null): string {
  return `[vc skills-names-only ${model ?? "auto"} ${effort ?? "auto"}]`;
}

export type SessionAgentInput = {
  bot: { id: string; name: string; role: string | null; system_prompt: string; tool_access?: ToolAccess | null; helper_agents?: HelperAgents | null };
  tier: SessionAgentTier | null;
  /** Resolved model for this tier, Claude's or Codex's (null on Auto steps — the subagent inherits). */
  model: string | null;
  effort: string | null;
  /** The step's own effort level, when it has one (only changes the definition's name; `effort` above is what it runs at). */
  stepEffort?: string | null;
  skills: { name: string; content: string }[];
};

/** One entry of Claude Code's `--agents` JSON. */
export type ClaudeCodeAgentDefinition = {
  description: string;
  prompt: string;
  model?: string;
  effort?: string;
  /** Claude Code tools switched off for this agent (a Read-only agent can't edit files). */
  disallowedTools?: string[];
  /**
   * The subagent's own memory limit (task 5e654dd1). Board agents get their own
   * limit (BOARD_AGENT_AUTO_COMPACT_WINDOW, 400k); it can only make them tidy
   * up sooner than the session's own limit, never later. Claude only (the launch flag and synced agent files); not part of
   * the `[vc …]` tag, so it never triggers a re-sync.
   */
  autoCompactWindow?: number;
  /**
   * Claude only (card 24936814): one http hook that reports this agent's board
   * calls to the app, so the step can show it ran in its own agent. The bridge
   * keeps it only when it is exactly this shape for the app's own origin.
   */
  hooks?: OwnAgentHooks;
};

/** "You are Atlas, the Full Stack Engineer on this VibeCodes board." */
export function agentNameLine(bot: { name: string; role: string | null }): string {
  const name = bot.name.trim();
  const role = bot.role?.trim();
  return role
    ? `You are ${name}, the ${role} on this VibeCodes board.`
    : `You are ${name}, an agent on this VibeCodes board.`;
}

function definitionFor(
  input: SessionAgentInput,
  withSkillContent: boolean,
  autoCompactWindow?: number,
  agent: "claude" | "codex" | "antigravity" = "claude",
): ClaudeCodeAgentDefinition {
  const { bot, skills } = input;
  // An Antigravity helper pins no model or effort (see sessionAgentNameFor).
  const pinsModel = agent !== "antigravity";
  const tier = pinsModel ? input.tier : null;
  const model = pinsModel ? input.model : null;
  const effort = pinsModel ? input.effort : null;
  const role = bot.role ? ` (${bot.role})` : "";
  const scope = !pinsModel ? "" : tier ? `${tier}-tier ` : "untiered ";
  const skillsSection = buildSkillsSection(bot.id, skills);
  // The persona as delivered, exactly as claim_next_step sends it: the stored
  // prompt, the Tools note for a Read-only agent, and (Claude only) the Waiting
  // note. The claim side builds the tag from the same function.
  const persona = agentPersonaBody(bot.system_prompt, bot.tool_access, agent, bot.helper_agents);

  // Personas describe the job but rarely the agent's own name, so in a live
  // test Atlas and Sentinel couldn't introduce themselves. The tag below
  // hashes the persona and skills text without this line, so it never desyncs
  // the claim's tag.
  let prompt = `${agentNameLine(bot)}\n\n${persona}`;
  let tag: string;
  if (skills.length === 0) {
    tag = sessionAgentTag(persona, model, effort);
  } else if (withSkillContent) {
    prompt = personaWithSkills(prompt, skillsSection.text);
    tag = sessionAgentTag(persona, model, effort, skillsSection.text);
  } else {
    prompt +=
      `\n\n## Skills\nLoad these with get_agent_skill_content (agent_id "${bot.id}") when one is relevant: ` +
      `${skills.map((s) => s.name).join(", ")}.`;
    tag = namesOnlyTag(model, effort);
    logger.warn("session agent skills trimmed to names only (VibeCodes fault: far under the size budgets)", {
      botId: bot.id,
      skills: skills.length,
    });
  }

  const description =
    `VibeCodes agent ${bot.name}${role} for ${scope}workflow steps. ` +
    `Use only when a VibeCodes claim_next_step response names this subagent. ${tag}`;

  const disallowedTools = disallowedToolsFor(bot.tool_access, bot.helper_agents, agent);
  return {
    description,
    prompt,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(disallowedTools ? { disallowedTools } : {}),
    ...(autoCompactWindow ? { autoCompactWindow } : {}),
    ...(agent === "claude" ? { hooks: buildOwnAgentHooks() } : {}),
  };
}

function build(
  inputs: SessionAgentInput[],
  withSkillContent: boolean,
  autoCompactWindow?: number,
  agent: "claude" | "codex" | "antigravity" = "claude",
): Record<string, ClaudeCodeAgentDefinition> {
  const agents: Record<string, ClaudeCodeAgentDefinition> = {};
  for (const input of inputs) {
    if (!input.bot.system_prompt.trim()) continue;
    agents[sessionAgentNameFor(agent, input.bot, input.tier, input.stepEffort)] = definitionFor(input, withSkillContent, autoCompactWindow, agent);
  }
  return agents;
}

function sizeOf(agents: Record<string, ClaudeCodeAgentDefinition>): number {
  return Buffer.byteLength(JSON.stringify(agents), "utf8");
}

/**
 * Build the `--agents` payload. Returns null only when there's nothing to
 * define. `inputs` are the agents with a step waiting and always win; the
 * `optional` ones (agents the board's templates would use, task 3a579815) only
 * fill whatever room is left, in the order given, with their full skills: one
 * that doesn't fit is skipped, never shrunk. The result never exceeds
 * `maxBytes`, so the bridge's all-or-nothing size check can't trip.
 */
export function buildSessionAgents(
  inputs: SessionAgentInput[],
  maxBytes: number = SESSION_AGENTS_MAX_BYTES,
  options: { optional?: SessionAgentInput[]; autoCompactWindow?: number; agent?: "claude" | "codex" | "antigravity" } = {},
): Record<string, ClaudeCodeAgentDefinition> | null {
  type Agents = Record<string, ClaudeCodeAgentDefinition>;
  const window = options.autoCompactWindow;
  const agentKind = options.agent ?? "claude";
  let fitted: Agents | null = null;
  for (const withSkillContent of [true, false]) {
    const candidate = build(inputs, withSkillContent, window, agentKind);
    if (Object.keys(candidate).length === 0) break;
    if (sizeOf(candidate) <= maxBytes) {
      fitted = candidate;
      break;
    }
  }

  let agents: Agents = fitted ?? {};
  if (!fitted && Object.keys(build(inputs, false, window, agentKind)).length > 0) {
    // Even names-only is over: keep as many waiting agents as fit, in order.
    for (const input of inputs) {
      const next: Agents = { ...agents, ...build([input], true, window, agentKind) };
      if (sizeOf(next) <= maxBytes) agents = next;
    }
  }

  for (const input of options.optional ?? []) {
    const one = build([input], true, window, agentKind);
    const [name] = Object.keys(one);
    if (!name || name in agents) continue;
    const next: Agents = { ...agents, ...one };
    if (sizeOf(next) <= maxBytes) agents = next;
  }
  return Object.keys(agents).length > 0 ? agents : null;
}

/**
 * The claim-side hint: which subagent to look for, and what to report when it
 * was used. Only for a claim of a step whose assigned bot has a persona; the
 * model and effort are the claiming agent's own resolution of the tier.
 */
export function sessionAgentClaimHint(input: {
  bot: { id: string; name: string; system_prompt: string; tool_access?: ToolAccess | null; helper_agents?: HelperAgents | null };
  tier: SessionAgentTier | null;
  model: string | null;
  effort: string | null;
  /** The step's own effort level, when it has one: names the `-<level>` definition. */
  stepEffort?: string | null;
  /** The Skills section the claim sends (buildSkillsSection(...).text); "" for an agent without skills. */
  skillsText?: string;
  agent?: "claude" | "codex" | "antigravity";
  /**
   * The board's idea id and the claimed step's id. When both are given, a
   * Claude claim also says how to fetch the agent if the session wasn't
   * launched by VibeCodes (sync_board_agents).
   */
  ideaId?: string;
  stepId?: string;
}): { name: string; tag: string; instruction: string; spawnModel: string | null; spawnEffort: string | null } {
  const agent = input.agent ?? "claude";
  const pinsModel = agent !== "antigravity";
  const name = sessionAgentNameFor(agent, input.bot, input.tier, input.stepEffort);
  const tag = sessionAgentTag(
    agentPersonaBody(input.bot.system_prompt, input.bot.tool_access, input.agent, input.bot.helper_agents),
    pinsModel ? input.model : null,
    pinsModel ? input.effort : null,
    input.skillsText ?? "",
  );
  const reportTier = input.model
    ? ` and model_used "${input.model}"${input.effort ? `, reasoning_effort_used "${input.effort}"` : ""}`
    : "";
  if (input.agent === "antigravity") {
    // Antigravity (`agy`) loads the board agents from a private folder as agent
    // files. The files fix no model: the hand-off names it (card ea6519ad).
    // Without a matching agent the persona goes in the hand-off message, as for Codex.
    const used =
      input.model && input.effort ? antigravityEffortWithin(input.model, input.effort as AntigravityEffort) : null;
    const handOff = input.model && used ? antigravityHandOffName(input.model, used) : "inherit";
    const report =
      input.model && used
        ? `model_used "${input.model}", reasoning_effort_used "${used}"`
        : `as model_used the model it actually ran on`;
    const instruction =
      `NATIVE SUBAGENT: If your subagent tool offers an agent named "${name}" whose description ends with ` +
      `${tag}, hand this step to that agent with "Model" set to exactly "${handOff}". Its instructions already ` +
      `are this step's persona: don't put persona_prompt in its message. Give it everything else listed above ` +
      `(task requirements, step details, the earlier-steps pointer, expected_deliverables, work_token, working ` +
      `directory, and where to find its board tools), wait for it to finish, then complete the step. When ` +
      `completing, report agent "antigravity", persona_used "verbatim" and ${report}. If no agent with that ` +
      `exact name and tag is available, ignore this note and follow the steps above.`;
    return { name, tag, instruction, spawnModel: null, spawnEffort: null };
  }
  if (input.agent === "codex") {
    // EXEMPT from the never-swap rule (card db4c7f7b, Nick 28 Oct): Codex has
    // no board-native agents of its own, so its persona path (the persona in
    // the child's message, or an optional role file) is not a swap and is
    // deliberately unchanged. subagent_type is neither asked for nor checked.
    // Codex's spawn tool has no instructions field; a custom agent type's
    // role file is the only way the persona becomes the child's own
    // instructions. A role's model/effort override the spawn call's.
    const instruction =
      `NATIVE SUBAGENT: If your spawn_agent tool offers an agent_type named "${name}" whose description ends with ` +
      `${tag}, spawn this step's child with agent_type "${name}". Its developer instructions already are this ` +
      `step's persona and its definition already sets this step's model and reasoning effort, which meets the ` +
      `capability check above: don't put persona_prompt in its message. Give it everything else listed above ` +
      `(task requirements, step details, the earlier-steps pointer, expected_deliverables, work_token, working directory, and where ` +
      `to find its board tools). Do not end your turn while it runs: call wait_agent until it ` +
      `reports, then complete the step and, unless it is now awaiting approval, claim the next one. When ` +
      `completing, report agent "codex", persona_used "verbatim"${reportTier}. If no agent type with that exact ` +
      `name and tag is available, ignore this note and follow the steps above.`;
    return { name, tag, instruction, spawnModel: input.model, spawnEffort: input.effort };
  }
  // The sync's own reply (sync_board_agents, mcp-server/src/tools/agent-sync.ts)
  // spells out the command, NEW_FOLDER, MISMATCH, NOT_LOADED and the two-sync
  // limit, so this note keeps only what decides whether to sync at all.
  // The board-named agent is never optional (card db4c7f7b). There is no
  // silent general-purpose stand-in: the only way down is an explicit yes from
  // the user. (Codex is exempt, see above: it has no board-native agents.)
  // Card 1064: one compact paragraph. The not-loaded steps live in the sync
  // reply, and the model and effort reporting is said once, in the hand-off.
  const base = sessionAgentName(input.bot, null);
  const hash = /^\[vc (\S+) /.exec(tag)?.[1] ?? "";
  // Card 1553d11e: a session keeps the helper copies it was launched with, so
  // their model can be older than the user's settings. Always passing the
  // claim's model and effort makes that stale copy irrelevant. An Auto step
  // has no model to pass, so its definition (which sets none) stays as is.
  const modelPassing = input.model
    ? ` Always pass model "${input.model}"${input.effort ? ` and effort "${input.effort}"` : ""} on the Agent tool.`
    : ` Its definition sets this step's model and effort: pass no model parameter.`;
  const sameAgentStep =
    ` If that exact tag isn't offered but the same agent is (a type starting "${base}", this exact name included) ` +
    `and its description ends with a tag starting "[vc ${hash} " (an out-of-date copy ` +
    `or "[vc skills-names-only" does not count), spawn that one; it counts as the named agent (subagent_type its name).`;
  const syncStep =
    input.ideaId && input.stepId
      ? ` If none is offered with that tag (a listed copy with an older tag counts as not offered): when the ` +
        `listing has this name without "${SYNC_MARKER}" at the start of its description, VibeCodes launched this ` +
        `session with its own copy, which a sync can't replace: stop and tell the user "Agent ${input.bot.name} ` +
        `was changed after this session started. Restart or Resume the session to load the current version." ` +
        `Otherwise call sync_board_agents (idea_id "${input.ideaId}", step_id "${input.stepId}") and follow its ` +
        `reply; once a sync this session has ended READY with that tag, spawn it by name even if the listing ` +
        `looks stale.`
      : ``;
  const instruction =
    `Named helper: the board-named agent is never optional. Spawn Agent type "${name}" (description ` +
    `ends with ${tag}), no persona text: its system prompt is the persona.` +
    `${modelPassing}${sameAgentStep}${syncStep} Never use any other helper without the user's explicit yes ` +
    `(then: get_agent_prompt agent_id "${input.bot.id}", as_persona true; report persona_used "adapted", ` +
    `subagent_type "general-purpose"). Report persona_used "verbatim" and subagent_type "${name}".`;
  return { name, tag, instruction, spawnModel: input.model, spawnEffort: input.effort };
}
