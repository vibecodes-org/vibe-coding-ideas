// @vitest-environment node
//
// Card 739db945: the MCP route must serve BOTH protocol eras on one endpoint.
// mcp-handler 2.x speaks the 2026-07-28 protocol and hard-codes legacy:"stateless"
// for older clients (claude.ai connectors, Claude Desktop, Codex, Claude Code's
// older modes). This test imports the REAL route module (only Supabase is faked)
// and drives it in-process with a real @modelcontextprotocol/client for the new
// era and raw JSON-RPC for the old one.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MCP_TOOL_COUNT } from "@/lib/site-facts";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";

function makeToken(): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64({
    sub: USER_ID,
    session_id: SESSION_ID,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.sig`;
}
const TOKEN = makeToken();

const logInserts: Record<string, unknown>[] = [];

vi.mock("@supabase/supabase-js", () => {
  // A chain that resolves to an empty successful result however it is awaited.
  const chain = (): unknown =>
    new Proxy(() => undefined, {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
        }
        return () => chain();
      },
    });
  const makeClient = () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }),
    },
    from: (table: string) => {
      if (table === "mcp_tool_log") {
        return {
          insert: (entry: Record<string, unknown>) => {
            logInserts.push(entry);
            return Promise.resolve({ error: null });
          },
        };
      }
      return chain();
    },
  });
  return { createClient: () => makeClient() };
});

type RouteModule = {
  GET: (req: Request) => Promise<Response>;
  POST: (req: Request) => Promise<Response>;
};
let route: RouteModule;

beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  route = (await import("./[[...transport]]/route")) as unknown as RouteModule;
});

beforeEach(() => {
  logInserts.length = 0;
});

const URL_ = "http://localhost/api/mcp";
const baseHeaders = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

async function rawPost(body: unknown, token: string | null = TOKEN) {
  const headers: Record<string, string> = { ...baseHeaders };
  if (token) headers.authorization = `Bearer ${token}`;
  return route.POST(new Request(URL_, { method: "POST", headers, body: JSON.stringify(body) }));
}

async function parseRpc(res: Response) {
  const text = await res.text();
  const m = text.match(/^data: (.*)$/m);
  return JSON.parse(m ? m[1] : text);
}

// fetch that goes straight into the route handler
const inProcessFetch = (async (input: unknown, init?: RequestInit) => {
  const req = input instanceof Request ? input : new Request(String(input), init);
  return req.method === "GET" ? route.GET(req) : route.POST(req);
}) as typeof fetch;

async function connectNewEra() {
  const client = new Client(
    { name: "two-eras-test", version: "0.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } }
  );
  const transport = new StreamableHTTPClientTransport(new URL(URL_), {
    fetch: inProcessFetch,
    requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
  });
  await client.connect(transport);
  return client;
}

describe("MCP route serves both protocol eras on one endpoint (card 739db945)", () => {
  it("old era: raw initialize returns the server name and instructions", async () => {
    const res = await rawPost({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "old-client", version: "0" },
      },
    });
    expect(res.status).toBe(200);
    const body = await parseRpc(res);
    expect(body.result.serverInfo.name).toBe("vibecodes");
    expect(typeof body.result.instructions).toBe("string");
    expect(body.result.instructions.length).toBeGreaterThan(0);
  });

  it("old era: tools/list returns all MCP_TOOL_COUNT tools", async () => {
    const res = await rawPost({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(res.status).toBe(200);
    const body = await parseRpc(res);
    expect(body.result.tools).toHaveLength(MCP_TOOL_COUNT);
    for (const t of body.result.tools) {
      expect(t.description.length).toBeGreaterThan(0);
      expect(t.inputSchema.type).toBe("object");
    }
  });

  // Phase B of the agent-voice retirement (card ec2bde45, design AC-9): the
  // retired tool is gone from the list and a call gets a clean unknown-tool error.
  it("old era: set_agent_identity is not listed anywhere in tools/list", async () => {
    const res = await rawPost({ jsonrpc: "2.0", id: 20, method: "tools/list", params: {} });
    const text = await res.text();
    expect(text).not.toContain("set_agent_identity");
  });

  it("old era: calling set_agent_identity gets a clean unknown-tool error", async () => {
    const res = await rawPost({
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: { name: "set_agent_identity", arguments: {} },
    });
    const body = await parseRpc(res);
    const message = body.error?.message ?? body.result?.content?.[0]?.text ?? "";
    expect(body.error !== undefined || body.result?.isError === true).toBe(true);
    expect(message).toContain("set_agent_identity");
    expect(message.toLowerCase()).toContain("not found");
  });

  it("new era: calling set_agent_identity gets the same clean unknown-tool error", async () => {
    const client = await connectNewEra();
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).not.toContain("set_agent_identity");
      let message = "";
      try {
        const result = await client.callTool({ name: "set_agent_identity", arguments: {} });
        expect(result.isError).toBe(true);
        message = JSON.stringify(result.content);
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toContain("set_agent_identity");
      expect(message.toLowerCase()).toContain("not found");
    } finally {
      await client.close();
    }
  });

  it("new era: a 2026-07-28 client connects with no fallback and lists the same tools in the same order", async () => {
    const oldRes = await rawPost({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
    const oldNames = (await parseRpc(oldRes)).result.tools.map((t: { name: string }) => t.name);

    const client = await connectNewEra();
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(oldNames);
      expect(tools).toHaveLength(MCP_TOOL_COUNT);
    } finally {
      await client.close();
    }
  });

  it("board view (card 970ac294): show_board points at the view page, and the page is served as an app resource", async () => {
    const listRes = await rawPost({ jsonrpc: "2.0", id: 20, method: "tools/list", params: {} });
    const tool = (await parseRpc(listRes)).result.tools.find((t: { name: string }) => t.name === "show_board");
    expect(tool._meta.ui.resourceUri).toBe("ui://vibecodes/board-view-v1.html");
    expect(tool._meta["ui/resourceUri"]).toBe("ui://vibecodes/board-view-v1.html");
    expect(tool.annotations.readOnlyHint).toBe(true);

    const resList = await rawPost({ jsonrpc: "2.0", id: 21, method: "resources/list", params: {} });
    const resources = (await parseRpc(resList)).result.resources;
    expect(resources.map((r: { uri: string }) => r.uri)).toContain("ui://vibecodes/board-view-v1.html");

    const readRes = await rawPost({
      jsonrpc: "2.0",
      id: 22,
      method: "resources/read",
      params: { uri: "ui://vibecodes/board-view-v1.html" },
    });
    const content = (await parseRpc(readRes)).result.contents[0];
    expect(content.mimeType).toBe("text/html;profile=mcp-app");
    expect(content.text).toContain("<html");
    expect(content.text).not.toMatch(/<script[^>]*\ssrc=/i);
  });

  it("old era tool call is logged with user id and a session id taken from the token", async () => {
    const res = await rawPost({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "get_my_tasks", arguments: {} },
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(logInserts.length).toBe(1));
    expect(logInserts[0]).toMatchObject({
      tool_name: "get_my_tasks",
      user_id: USER_ID,
      mode: "remote",
      session_id: SESSION_ID,
    });
  });

  it("new era tool call is logged with user id and a session id taken from the token", async () => {
    const client = await connectNewEra();
    try {
      await client.callTool({ name: "get_my_tasks", arguments: {} });
    } finally {
      await client.close();
    }
    await vi.waitFor(() => expect(logInserts.length).toBeGreaterThanOrEqual(1));
    expect(logInserts[0]).toMatchObject({
      tool_name: "get_my_tasks",
      user_id: USER_ID,
      mode: "remote",
      session_id: SESSION_ID,
    });
  });

  it("no token: 401 JSON invalid_token with a resource_metadata challenge", async () => {
    const res = await rawPost({ jsonrpc: "2.0", id: 5, method: "tools/list", params: {} }, null);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("invalid_token");
    expect(res.headers.get("www-authenticate") ?? "").toContain("resource_metadata");
  });

  it("authenticated GET is answered 405 (old clients' stream probe), not an error page", async () => {
    const res = await route.GET(
      new Request(URL_, {
        method: "GET",
        headers: { accept: "text/event-stream", authorization: `Bearer ${TOKEN}` },
      })
    );
    expect(res.status).toBe(405);
  });
});
