import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  SOURCES,
  AGENT_CATEGORIES,
  buildImportFromDirectory,
  categoryForVoltAgentFolder,
  clearAgentDirectoryCache,
  displayNameFor,
  fetchAgentDirectory,
  inferAgentCategory,
  isValidDirectoryKey,
  mergeBySource,
  selectAgentPaths,
  toIndexEntry,
} from "./agent-directory";
import type { AgentDirectoryEntry } from "./agent-directory";
import { parseSkillMd } from "./skill-md";

const volt = SOURCES[0];
const wsh = SOURCES[1];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
function textResponse(body: string, status = 200): Response {
  return new Response(body, { status });
}
function treeResponse(paths: string[]) {
  return jsonResponse({ tree: paths.map((path) => ({ path, type: "blob" })) });
}
function agentMd(name: string, description: string, tools = "Read, Grep"): string {
  return `---\nname: ${name}\ndescription: ${description}\ntools: ${tools}\n---\n\nYou are ${name}.`;
}

function entry(over: Partial<AgentDirectoryEntry> & { name: string; provider: string }): AgentDirectoryEntry {
  const skill = parseSkillMd(agentMd(over.name, "Use this agent when you need " + over.name));
  return {
    key: `${over.provider}:${over.name}`,
    displayName: displayNameFor(over.name),
    description: skill.description,
    category: null,
    sourceUrl: `https://github.com/x/y/blob/main/${over.name}.md`,
    skill,
    licenseHolder: "2025 Someone",
    repoPath: "x/y",
    ...over,
  };
}

describe("selectAgentPaths", () => {
  it("keeps agent files and skips README.md and other files", () => {
    const paths = selectAgentPaths(volt, [
      "categories/01-core-development/backend-developer.md",
      "categories/01-core-development/README.md",
      "categories/01-core-development/.claude-plugin/plugin.json",
      "README.md",
      "categories/02-language-specialists/python-pro.md",
    ]);
    expect(paths).toEqual([
      "categories/01-core-development/backend-developer.md",
      "categories/02-language-specialists/python-pro.md",
    ]);
  });

  it("de-duplicates the same file name across plugins", () => {
    const paths = selectAgentPaths(wsh, [
      "plugins/a/agents/team-lead.md",
      "plugins/b/agents/team-lead.md",
      "plugins/b/agents/other.md",
      "plugins/b/commands/not-an-agent.md",
    ]);
    expect(paths).toEqual(["plugins/a/agents/team-lead.md", "plugins/b/agents/other.md"]);
  });
});

describe("categories", () => {
  it("maps VoltAgent folders to the ten labels and unknown folders to null", () => {
    expect(categoryForVoltAgentFolder("04-quality-security")).toBe("Quality & Security");
    expect(categoryForVoltAgentFolder("02-language-specialists")).toBe("Languages");
    expect(categoryForVoltAgentFolder("99-new-thing")).toBeNull();
    expect(AGENT_CATEGORIES).toHaveLength(10);
  });

  it("infers a wshobson category from keywords, or null", () => {
    expect(inferAgentCategory("security-scanning", "threat-modeler", "")).toBe("Quality & Security");
    expect(inferAgentCategory("python-development", "python-pro", "")).toBe("Languages");
    expect(inferAgentCategory("kubernetes-operations", "k8s-architect", "")).toBe("Infrastructure");
    expect(inferAgentCategory("misc", "zzz", "Does things")).toBeNull();
  });
});

describe("mergeBySource", () => {
  it("keeps the first source's version when two sources share an agent name", () => {
    const merged = mergeBySource([
      [entry({ name: "code-reviewer", provider: "VoltAgent" })],
      [
        entry({ name: "Code-Reviewer", provider: "wshobson" }),
        entry({ name: "team-lead", provider: "wshobson" }),
      ],
    ]);
    expect(merged.map((e) => e.key)).toEqual(["VoltAgent:code-reviewer", "wshobson:team-lead"]);
  });
});

describe("buildImportFromDirectory", () => {
  it("sets role from the name, bio cut to 500 chars, keeps tools, appends the credit line", () => {
    const long = "x".repeat(800);
    const e = entry({
      name: "backend-developer",
      provider: "VoltAgent",
      description: long,
      licenseHolder: "2025 VoltAgent",
      repoPath: "VoltAgent/awesome-claude-code-subagents",
      sourceUrl: "https://github.com/VoltAgent/awesome-claude-code-subagents/blob/main/categories/01/backend-developer.md",
    });
    const out = buildImportFromDirectory(e);
    expect(out.metadata.role).toBe("Backend Developer");
    expect(out.metadata.bio).toHaveLength(500);
    expect(out.tools).toBe("Read, Grep");
    expect(out.body.startsWith("You are backend-developer.")).toBe(true);
    expect(out.body).toContain("Source: backend-developer.md from VoltAgent/awesome-claude-code-subagents");
    expect(out.body).toContain("Copyright (c) 2025 VoltAgent");
    expect(out.body.trim().endsWith("https://github.com/VoltAgent/awesome-claude-code-subagents/blob/main/LICENSE")).toBe(true);
  });

  it("keeps a role or bio the file states itself", () => {
    const e = entry({ name: "x-agent", provider: "wshobson" });
    e.skill = { ...e.skill, metadata: { role: "Custom Role", bio: "Own tagline" } };
    const out = buildImportFromDirectory(e);
    expect(out.metadata.role).toBe("Custom Role");
    expect(out.metadata.bio).toBe("Own tagline");
  });
});

describe("isValidDirectoryKey", () => {
  it("accepts provider:name keys and rejects URLs and odd input", () => {
    expect(isValidDirectoryKey("VoltAgent:code-reviewer")).toBe(true);
    expect(isValidDirectoryKey("https://evil.example/x.md")).toBe(false);
    expect(isValidDirectoryKey("a:../b")).toBe(false);
    expect(isValidDirectoryKey("")).toBe(false);
  });
});

describe("fetchAgentDirectory", () => {
  beforeEach(() => clearAgentDirectoryCache());
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAgentDirectoryCache();
  });

  const VOLT_TREE = "https://api.github.com/repos/VoltAgent/awesome-claude-code-subagents/git/trees/main?recursive=1";
  const WSH_TREE = "https://api.github.com/repos/wshobson/agents/git/trees/main?recursive=1";

  function install(responder: (url: string) => Response | Promise<Response>) {
    const spy = vi.fn(async (input: RequestInfo | URL) => responder(typeof input === "string" ? input : input.toString()));
    vi.stubGlobal("fetch", spy);
    return spy;
  }

  function healthy(url: string): Response {
    if (url === VOLT_TREE) {
      return treeResponse([
        "categories/04-quality-security/code-reviewer.md",
        "categories/04-quality-security/README.md",
      ]);
    }
    if (url === WSH_TREE) {
      return treeResponse(["plugins/p/agents/code-reviewer.md", "plugins/p/agents/team-lead.md"]);
    }
    if (url.endsWith("categories/04-quality-security/code-reviewer.md")) {
      return textResponse(agentMd("code-reviewer", "Use this agent when reviewing code"));
    }
    if (url.endsWith("plugins/p/agents/code-reviewer.md")) {
      return textResponse(agentMd("code-reviewer", "wshobson version"));
    }
    if (url.endsWith("plugins/p/agents/team-lead.md")) {
      return textResponse(agentMd("team-lead", "Leads a team"));
    }
    return textResponse("nope", 404);
  }

  it("loads both collections, VoltAgent wins a shared name, README is skipped", async () => {
    install(healthy);
    const { entries, unavailable } = await fetchAgentDirectory();
    expect(unavailable).toBe(false);
    expect(entries.map((e) => e.key).sort()).toEqual(["VoltAgent:code-reviewer", "wshobson:team-lead"]);
    const reviewer = entries.find((e) => e.name === "code-reviewer")!;
    expect(reviewer.category).toBe("Quality & Security");
    expect(reviewer.description).toBe("Use this agent when reviewing code");
    // The index sent to the browser carries no instructions text.
    expect(JSON.stringify(toIndexEntry(reviewer))).not.toContain("You are");
  });

  it("serves the second call from the cache", async () => {
    const spy = install(healthy);
    await fetchAgentDirectory();
    const calls = spy.mock.calls.length;
    await fetchAgentDirectory();
    expect(spy.mock.calls.length).toBe(calls);
  });

  it("shares one load between concurrent callers", async () => {
    const spy = install(healthy);
    await Promise.all([fetchAgentDirectory(), fetchAgentDirectory()]);
    const treeCalls = spy.mock.calls.filter((c) => String(c[0]).includes("/git/trees/")).length;
    expect(treeCalls).toBe(2);
  });

  it("reports unavailable, with no stand-in agents, when every fetch fails and nothing is saved", async () => {
    install(() => textResponse("down", 503));
    const result = await fetchAgentDirectory();
    expect(result).toEqual({ entries: [], unavailable: true });
  });

  it("falls back to the saved copy when a later load fails", async () => {
    vi.useFakeTimers();
    try {
      install(healthy);
      const first = await fetchAgentDirectory();
      expect(first.entries.length).toBe(2);
      vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
      install(() => textResponse("down", 503));
      const second = await fetchAgentDirectory();
      expect(second.unavailable).toBe(false);
      expect(second.entries.length).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still shows one collection when the other can't be reached", async () => {
    install((url) => (url === WSH_TREE ? textResponse("down", 503) : healthy(url)));
    const { entries, unavailable } = await fetchAgentDirectory();
    expect(unavailable).toBe(false);
    expect(entries.map((e) => e.key)).toEqual(["VoltAgent:code-reviewer"]);
  });
});
