import { oauthIssuer } from "@/lib/oauth-redirect";

/**
 * OAuth protected resource metadata (RFC 9728) for the MCP endpoint.
 *
 * `resource` must be the MCP endpoint itself (<site>/api/mcp), not the site
 * root: Antigravity's CLI requires it to equal the MCP URL it was given, and
 * otherwise never offers sign-in (card 1108). Claude Code and Codex accept
 * the exact URL too.
 */
export const MCP_RESOURCE_PATH = "/api/mcp";

export const RESOURCE_METADATA_CORS: HeadersInit = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

export function protectedResourceResponse(request: Request): Response {
  const base = oauthIssuer(new URL(request.url).origin);
  return new Response(
    JSON.stringify({
      resource: `${base}${MCP_RESOURCE_PATH}`,
      authorization_servers: [base],
      scopes_supported: ["mcp:tools"],
      bearer_methods_supported: ["header"],
    }),
    {
      status: 200,
      headers: { ...RESOURCE_METADATA_CORS, "Content-Type": "application/json" },
    }
  );
}

export function resourceMetadataOptions(): Response {
  return new Response(null, { status: 204, headers: RESOURCE_METADATA_CORS });
}
