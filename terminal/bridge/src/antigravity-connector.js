// Sets up the VibeCodes board connector for Antigravity before it starts, so
// a brand-new Mac needs only the one-time sign-in (/mcp, Enter, Authenticate)
// and the agent never has to run `agy mcp add` itself inside its sandbox
// (which showed a red "operation not permitted" error). Pure helpers only;
// index.js does the file read and the run. Card c215bb35.

export const ANTIGRAVITY_MCP_CONFIG_PARTS = [".gemini", "config", "mcp_config.json"];
const URL_KEYS = ["serverUrl", "url", "httpUrl"];

/** The board connector address for an app address (no trailing slash). */
export function antigravityMcpUrl(appUrl) {
  return `${String(appUrl || "").replace(/\/+$/, "")}/api/mcp`;
}

function vibecodesEntry(configText) {
  if (typeof configText !== "string" || !configText.trim()) return null;
  let parsed;
  try {
    parsed = JSON.parse(configText);
  } catch {
    return undefined; // unreadable: treated as missing by the plan
  }
  const entry = parsed && typeof parsed === "object" ? parsed.mcpServers?.vibecodes : null;
  return entry && typeof entry === "object" ? entry : null;
}

/**
 * "add" when the config file is missing, empty, unreadable or malformed, or
 * has no vibecodes entry. "ok" when an entry exists (never overwritten, even
 * with a different address: a dev bridge pointed at localhost must not
 * clobber the live entry). Never throws.
 * @param {string | null | undefined} configText file contents, null if absent
 * @returns {"add" | "ok"}
 */
export function antigravityConnectorPlan(configText, _mcpUrl) {
  return vibecodesEntry(configText) ? "ok" : "add";
}

/** True when an existing vibecodes entry points somewhere other than mcpUrl. */
export function antigravityConnectorDiffers(configText, mcpUrl) {
  const entry = vibecodesEntry(configText);
  if (!entry) return false;
  const have = URL_KEYS.map((k) => entry[k]).find((v) => typeof v === "string");
  return !!have && have.replace(/\/+$/, "") !== mcpUrl;
}

/** argv for `agy`: flags go before the server name. */
export function antigravityConnectorArgs(mcpUrl) {
  return ["mcp", "add", "--type", "http", "vibecodes", mcpUrl];
}
