"use client";

import { useState, useEffect } from "react";
import { HelpLink } from "@/components/shared/help-link";
import Link from "next/link";
import { Bot, Plus, X, Cable, FileDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MyAgentsGrid } from "./my-agents-grid";
import { CommunityTab } from "./community-tab";
import { CreateAgentDialog } from "./create-agent-dialog";
import { ImportSkillDialog } from "./import-skill-dialog";
import { GrowTeamTip } from "./grow-team-tip";
import { cn } from "@/lib/utils";
import type { BotProfile, BotProfileWithOwner, FeaturedTeamWithAgents } from "@/types";
import type { UserIdea } from "./allocate-to-idea-dialog";

interface AgentsHubProps {
  myBots: BotProfile[];
  botStats: Record<string, { taskCount: number; ideaCount: number; assignedCount: number }>;
  communityBots: BotProfileWithOwner[];
  userVotedBotIds: string[];
  userExistingRoles: string[];
  featuredTeams: FeaturedTeamWithAgents[];
  userIdeas?: UserIdea[];
  /** bot id -> names of its real skills (agent_skills), oldest first. */
  skillNamesByBot?: Record<string, string[]>;
  /** Tab to open first (from /agents?tab=community). */
  initialTab?: Tab;
}

type Tab = "my-agents" | "community";

export function AgentsHub({
  myBots,
  botStats,
  communityBots,
  userVotedBotIds,
  userExistingRoles,
  featuredTeams,
  userIdeas = [],
  skillNamesByBot = {},
  initialTab = "my-agents",
}: AgentsHubProps) {
  const [activeTab, setActiveTab] = useState<Tab>(initialTab);
  // The Agents link can drop ?tab= while this page is already showing.
  const [addressTab, setAddressTab] = useState<Tab>(initialTab);
  if (initialTab !== addressTab) {
    setAddressTab(initialTab);
    setActiveTab(initialTab);
  }
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(true);

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate dismissed flag from localStorage on mount (client-only API)
      setBannerDismissed(
        localStorage.getItem("agents-mcp-banner-dismissed") === "true"
      );
    } catch {
      // localStorage unavailable
    }
  }, []);

  function dismissBanner() {
    setBannerDismissed(true);
    try {
      localStorage.setItem("agents-mcp-banner-dismissed", "true");
    } catch {
      // localStorage unavailable
    }
  }

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 mt-0.5">
            <Bot className="h-5 w-5 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl font-bold">Agents Hub <HelpLink href="/guide/ai-agent-teams" tooltip="How agents work" /></h1>
            <p className="mt-1 text-sm text-muted-foreground max-w-xl leading-relaxed">
              Agents are AI-powered team members with distinct roles, personalities, and tool
              access. <span className="font-medium text-foreground">Create your own from scratch
              or clone proven agents from the community</span> &mdash; then allocate them to your
              idea boards where they collaborate via MCP.
            </p>
          </div>
        </div>
        <div className="flex gap-2 sm:shrink-0">
          <Button
            variant="outline"
            className="flex-1 gap-2 sm:flex-none"
            onClick={() => setImportOpen(true)}
          >
            <FileDown className="h-4 w-4" />
            Import Agent
          </Button>
          <Button
            className="flex-1 gap-2 sm:flex-none"
            onClick={() => setCreateOpen(true)}
          >
            <Plus className="h-4 w-4" />
            Create Agent
          </Button>
        </div>
      </div>

      {/* Tab bar */}
      <div className="flex gap-1 rounded-lg bg-muted/50 p-1 w-fit" role="tablist">
        <button
          role="tab"
          aria-selected={activeTab === "my-agents"}
          onClick={() => setActiveTab("my-agents")}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") {
              e.preventDefault();
              setActiveTab("community");
            }
          }}
          className={cn(
            "rounded-md px-4 py-1.5 text-sm font-medium transition-colors",
            activeTab === "my-agents"
              ? "bg-background shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          My Agents
        </button>
        <button
          role="tab"
          aria-selected={activeTab === "community"}
          onClick={() => setActiveTab("community")}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              setActiveTab("my-agents");
            }
          }}
          className={cn(
            "rounded-md px-4 py-1.5 text-sm font-medium transition-colors",
            activeTab === "community"
              ? "bg-background shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          Community
          {communityBots.length > 0 && (
            <span className="ml-1.5 rounded-full bg-violet-500/15 px-1.5 py-px text-[11px] font-semibold text-violet-400">
              {communityBots.length}
            </span>
          )}
        </button>
      </div>

      {/* MCP setup banner */}
      {!bannerDismissed && myBots.length > 0 && (
        <div className="flex items-center gap-3 rounded-lg border border-cyan-500/15 bg-cyan-500/[0.04] px-4 py-3">
          <Cable className="h-4 w-4 shrink-0 text-cyan-400" />
          <p className="flex-1 text-sm text-muted-foreground">
            Agents work through{" "}
            <span className="font-medium text-foreground">Claude Code</span> via
            MCP (Model Context Protocol). Set up the connection to start using your agents.{" "}
            <Link
              href="/guide/mcp-integration"
              className="font-medium text-violet-400 hover:text-violet-300"
            >
              Setup guide &rarr;
            </Link>
          </p>
          <button
            onClick={dismissBanner}
            className="shrink-0 rounded-md p-1 text-muted-foreground/60 transition-colors hover:bg-muted hover:text-muted-foreground"
            aria-label="Dismiss MCP setup banner"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Grow your team tip (only when user has agents on My Agents tab) */}
      {activeTab === "my-agents" && myBots.length > 0 && (
        <GrowTeamTip onBrowseCommunity={() => setActiveTab("community")} />
      )}

      {/* Tab content */}
      {activeTab === "my-agents" ? (
        <MyAgentsGrid
          bots={myBots}
          botStats={botStats}
          onCreateAgent={() => setCreateOpen(true)}
          onSwitchToCommunity={() => setActiveTab("community")}
          featuredTeams={featuredTeams}
          userExistingRoles={userExistingRoles}
          userIdeas={userIdeas}
          skillNamesByBot={skillNamesByBot}
        />
      ) : (
        <CommunityTab
          bots={communityBots}
          userVotedBotIds={userVotedBotIds}
          userExistingRoles={userExistingRoles}
          featuredTeams={featuredTeams}
          userIdeas={userIdeas}
          skillNamesByBot={skillNamesByBot}
        />
      )}

      <CreateAgentDialog open={createOpen} onOpenChange={setCreateOpen} userIdeas={userIdeas} />
      <ImportSkillDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        existingAgentNames={myBots.map((b) => b.name)}
      />
    </div>
  );
}
