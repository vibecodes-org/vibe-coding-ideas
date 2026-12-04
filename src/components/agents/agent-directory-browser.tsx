"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Loader2,
  Search,
  Check,
  AlertTriangle,
  ExternalLink,
  ArrowLeft,
  ChevronDown,
  FileCode,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Markdown } from "@/components/ui/markdown";
import { fetchAgentDirectory, getDirectoryAgent } from "@/actions/bots";
import { AGENT_CATEGORIES } from "@/lib/agent-directory";
import type { AgentDirectoryIndexEntry } from "@/lib/agent-directory";
import type { ParsedSkill } from "@/lib/skill-md";
import { cn } from "@/lib/utils";

interface AgentDirectoryBrowserProps {
  /** Names of agents the user already has (any case). */
  existingAgentNames: string[];
  /** Called with the agent's parsed file when the user presses Import. */
  onPick: (parsed: ParsedSkill, provider: string) => void;
}

export function getAgentCategoryBadgeClass(category: string | null): string {
  switch (category) {
    case "Core Development": return "bg-violet-500/12 text-violet-400 border-violet-500/25";
    case "Languages": return "bg-sky-500/12 text-sky-400 border-sky-500/25";
    case "Infrastructure": return "bg-blue-500/12 text-blue-400 border-blue-500/25";
    case "Quality & Security": return "bg-rose-500/12 text-rose-400 border-rose-500/25";
    case "Data & AI": return "bg-cyan-500/12 text-cyan-400 border-cyan-500/25";
    case "Developer Experience": return "bg-amber-500/12 text-amber-400 border-amber-500/25";
    case "Specialised": return "bg-orange-500/12 text-orange-400 border-orange-500/25";
    case "Business & Product": return "bg-pink-500/12 text-pink-400 border-pink-500/25";
    case "Orchestration": return "bg-indigo-500/12 text-indigo-400 border-indigo-500/25";
    case "Research": return "bg-teal-500/12 text-teal-400 border-teal-500/25";
    default: return "bg-muted text-muted-foreground";
  }
}

const GITHUB_ICON = (
  <svg viewBox="0 0 16 16" className="h-2.5 w-2.5 fill-current"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>
);

const IMPORT_BUTTON_CLASS =
  "bg-emerald-500/12 text-emerald-400 border border-emerald-500/25 hover:bg-emerald-500/20";

export function AgentDirectoryBrowser({ existingAgentNames, onPick }: AgentDirectoryBrowserProps) {
  const [entries, setEntries] = useState<AgentDirectoryIndexEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [provider, setProvider] = useState("All");
  const [selected, setSelected] = useState<AgentDirectoryIndexEntry | null>(null);
  const [showInstructions, setShowInstructions] = useState(false);
  const [detail, setDetail] = useState<ParsedSkill | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAgentDirectory()
      .then((res) => {
        if (cancelled) return;
        setEntries(res.entries);
        setUnavailable(res.unavailable);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadFailed(true);
        toast.error(err instanceof Error ? err.message : "Failed to load the agent directory");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const existing = new Set(existingAgentNames.map((n) => n.trim().toLowerCase()));
  const isOnTeam = (e: AgentDirectoryIndexEntry) => existing.has(e.displayName.toLowerCase());

  const providers = ["All", ...Array.from(new Set(entries.map((e) => e.provider))).sort()];
  const q = search.trim().toLowerCase();
  const filtered = entries.filter((e) => {
    if (provider !== "All" && e.provider !== provider) return false;
    if (category !== "All" && e.category !== category) return false;
    if (q && !`${e.displayName} ${e.name} ${e.description}`.toLowerCase().includes(q)) return false;
    return true;
  });

  async function openDetail(entry: AgentDirectoryIndexEntry) {
    setSelected(entry);
    setShowInstructions(false);
    setDetail(null);
    setBusyKey(entry.key);
    try {
      setDetail(await getDirectoryAgent(entry.key));
    } catch (err) {
      setSelected(null);
      toast.error(err instanceof Error ? err.message : "Failed to load the agent");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleImport(entry: AgentDirectoryIndexEntry) {
    if (selected?.key === entry.key && detail) {
      onPick(detail, entry.provider);
      return;
    }
    setBusyKey(entry.key);
    try {
      onPick(await getDirectoryAgent(entry.key), entry.provider);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load the agent");
    } finally {
      setBusyKey(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12" role="status" aria-label="Loading agents">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (unavailable || loadFailed) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        {loadFailed
          ? "Couldn’t load the agent directory. Try again in a few minutes, or use Upload File or From URL."
          : "Couldn’t reach the agent collections on GitHub. Try again in a few minutes, or use Upload File or From URL."}
      </div>
    );
  }

  if (selected) {
    const onTeam = isOnTeam(selected);
    return (
      <div className="flex flex-col">
        <button
          onClick={() => {
            setSelected(null);
            setDetail(null);
            setShowInstructions(false);
          }}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors mb-3 self-start"
        >
          <ArrowLeft className="h-3 w-3" />
          Back to directory
        </button>

        <div className="flex items-center gap-2.5 mb-2 flex-wrap">
          <span className="text-sm font-semibold">{selected.displayName}</span>
          {selected.category && (
            <Badge
              variant="outline"
              className={cn("text-[10px] shrink-0 border", getAgentCategoryBadgeClass(selected.category))}
            >
              {selected.category}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2 text-[10px] text-muted-foreground/60 mb-3">
          <span className="inline-flex items-center gap-1">
            {GITHUB_ICON}
            {selected.provider}
          </span>
          <span className="text-border">&#x2022;</span>
          <a
            href={selected.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-violet-400 hover:underline inline-flex items-center gap-0.5"
          >
            View on GitHub <ExternalLink className="h-2 w-2" />
          </a>
        </div>

        <div className="mb-3">
          <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide mb-1">
            What this agent does
          </p>
          <p className="text-xs text-muted-foreground leading-relaxed">{selected.description}</p>
        </div>

        <div className="mb-3">
          <button
            onClick={() => setShowInstructions(!showInstructions)}
            disabled={!detail}
            className={cn(
              "flex items-center justify-between w-full px-3 py-2.5 text-xs font-medium rounded-lg border border-border bg-background/50 hover:border-border/80 transition-colors",
              showInstructions && "rounded-b-none border-b-0"
            )}
          >
            <span className="flex items-center gap-2 text-muted-foreground">
              <FileCode className="h-3.5 w-3.5" />
              Agent Instructions
            </span>
            <span className="flex items-center gap-1 text-[10px] text-violet-400">
              {!detail ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <>
                  {showInstructions ? "Hide" : "Show"}
                  <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showInstructions && "rotate-180")} />
                </>
              )}
            </span>
          </button>
          {showInstructions && detail && (
            <div className="max-h-[220px] overflow-y-auto rounded-b-lg border border-t-0 border-border bg-background/50 p-3">
              <div className="text-xs [&_h1]:text-sm [&_h1]:font-bold [&_h1]:mt-3 [&_h1]:mb-1.5 [&_h2]:text-xs [&_h2]:font-semibold [&_h2]:mt-3 [&_h2]:mb-1 [&_h3]:text-xs [&_h3]:font-medium [&_h3]:mt-2 [&_h3]:mb-1 [&_p]:text-muted-foreground [&_p]:leading-relaxed [&_p]:mb-2 [&_li]:text-muted-foreground [&_ul]:pl-4 [&_ol]:pl-4 [&_code]:text-[10px] [&_code]:bg-muted/50 [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_pre]:text-[10px] [&_pre]:bg-muted/30 [&_pre]:p-2.5 [&_pre]:rounded [&_pre]:my-2 [&_pre]:overflow-x-auto">
                <Markdown>{detail.body}</Markdown>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 pt-1">
          {onTeam && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-500">
              <Check className="h-3 w-3" /> On your team
            </span>
          )}
          <Button
            size="sm"
            className={IMPORT_BUTTON_CLASS}
            onClick={() => handleImport(selected)}
            disabled={!detail || busyKey === selected.key}
          >
            {busyKey === selected.key && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
            Import
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search agents..."
          aria-label="Search agents"
          className="pl-8 h-8 text-xs"
        />
      </div>

      {providers.length > 2 && (
        <div className="flex gap-1.5 flex-wrap">
          {providers.map((p) => (
            <button
              key={p}
              onClick={() => setProvider(p)}
              className={cn(
                "rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors border",
                provider === p
                  ? "bg-emerald-500/12 text-emerald-400 border-emerald-500/30"
                  : "text-muted-foreground border-border hover:text-foreground hover:border-border/80"
              )}
            >
              {p}
            </button>
          ))}
        </div>
      )}

      <div className="flex gap-1.5 flex-wrap">
        {["All", ...AGENT_CATEGORIES].map((cat) => (
          <button
            key={cat}
            onClick={() => setCategory(cat)}
            className={cn(
              "rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors border",
              category === cat
                ? "bg-violet-500/12 text-violet-400 border-violet-500/30"
                : "text-muted-foreground border-border hover:text-foreground hover:border-border/80"
            )}
          >
            {cat}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {filtered.map((entry) => {
          const onTeam = isOnTeam(entry);
          const busy = busyKey === entry.key;
          return (
            <div
              key={entry.key}
              className="rounded-lg border border-border bg-muted/20 p-3 space-y-1.5 cursor-pointer hover:border-violet-500/30 transition-colors"
              onClick={() => openDetail(entry)}
            >
              <div className="flex items-start justify-between gap-1">
                <span className="text-xs font-semibold truncate">{entry.displayName}</span>
                {entry.category && (
                  <Badge
                    variant="outline"
                    className={cn("text-[9px] shrink-0 border", getAgentCategoryBadgeClass(entry.category))}
                  >
                    {entry.category}
                  </Badge>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground leading-snug line-clamp-2">{entry.description}</p>
              <div className="flex items-center justify-between pt-0.5">
                <span className="text-[10px] text-muted-foreground/60 flex items-center gap-1">
                  {GITHUB_ICON}
                  {entry.provider}
                </span>
                {onTeam ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-500">
                    <Check className="h-3 w-3" /> On your team
                  </span>
                ) : (
                  <Button
                    size="sm"
                    className={cn("h-6 px-2 text-[10px]", IMPORT_BUTTON_CLASS)}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleImport(entry);
                    }}
                    disabled={busy}
                  >
                    {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Import"}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {filtered.length === 0 && (
        <p className="text-center text-xs text-muted-foreground py-6">No agents match your search.</p>
      )}

      <div className="flex items-center justify-center gap-1 pt-2 text-center text-xs text-muted-foreground flex-wrap">
        Agents from{" "}
        <a
          href="https://github.com/VoltAgent/awesome-claude-code-subagents"
          target="_blank"
          rel="noopener noreferrer"
          className="text-violet-400 hover:underline"
        >
          VoltAgent
        </a>{" "}
        and{" "}
        <a
          href="https://github.com/wshobson/agents"
          target="_blank"
          rel="noopener noreferrer"
          className="text-violet-400 hover:underline"
        >
          wshobson
        </a>{" "}
        on GitHub, free under the MIT licence
        <ExternalLink className="h-2.5 w-2.5" />
      </div>
    </div>
  );
}
