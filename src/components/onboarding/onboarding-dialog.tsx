"use client";

import { TelegramOnboardingLine } from "./telegram-onboarding-line";
import { useState, useCallback, useEffect } from "react";
import { usePostHog } from "posthog-js/react";
import { toast } from "sonner";
import {
  Sparkles,
  ArrowRight,
  ChevronLeft,
  Check,
  Lightbulb,
  LayoutDashboard,
  Bot,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ANSWER_LIMITS, combineProjectAnswers, type ProjectAnswers } from "@/lib/onboarding-answers";
import { StepIndicator } from "./step-indicator";
import { TOTAL_STEPS, indicatorIndex, kitIdToApply } from "./onboarding-steps";
import { ProjectTypeSelector } from "@/components/kits/project-type-selector";
import { KitPreview } from "@/components/kits/kit-preview";
import { CreateEnhanceDialog } from "@/components/ideas/create-enhance-dialog";
import { VisibilitySelector } from "@/components/ideas/visibility-selector";
import { cn } from "@/lib/utils";
import {
  completeOnboarding,
  createIdeaFromOnboarding,
  updateProfileFromOnboarding,
} from "@/actions/onboarding";
import type { KitWithSteps } from "@/actions/kits";

interface SimpleBotProfile {
  id: string;
  full_name: string | null;
  role: string | null;
  system_prompt: string | null;
  is_active: boolean;
}

interface OnboardingDialogProps {
  open: boolean;
  onComplete: () => void;
  userFullName: string | null;
  userAvatarUrl: string | null;
  userGithubUsername: string | null;
  kits: KitWithSteps[];
  canUseAi: boolean;
  hasByokKey: boolean;
  starterCredits: number;
  bots: SimpleBotProfile[];
}

export function OnboardingDialog({
  open,
  onComplete,
  userFullName,
  userAvatarUrl,
  userGithubUsername,
  kits,
  canUseAi,
  hasByokKey,
  starterCredits,
  bots,
}: OnboardingDialogProps) {
  const [step, setStep] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  // Onboarding funnel / drop-off — especially step 4 ("Connect Claude Code"), the
  // suspected terminal wall for non-technical founders (task 3a14dba3).
  const posthog = usePostHog();
  useEffect(() => {
    posthog?.capture("onboarding_step_viewed", { step });
  }, [step, posthog]);

  // Profile fields
  const [displayName, setDisplayName] = useState(userFullName ?? "");
  const [bio, setBio] = useState("");
  const [githubUsername, setGithubUsername] = useState(
    userGithubUsername ?? ""
  );

  // Project fields (Step 2)
  const [ideaTitle, setIdeaTitle] = useState("");
  const [ideaDescription, setIdeaDescription] = useState("");
  const [descriptionMode, setDescriptionMode] = useState<"questions" | "writeup">("questions");
  const [answers, setAnswers] = useState<ProjectAnswers>({ whoFor: "", mainThing: "", extra: "" });
  // Pre-select the Web kit so onboarding matches the New Idea form (commit
  // 000d8e9) — users land with a ready kit instead of nothing. Match by name,
  // fall back to the first non-Custom kit by display order.
  const [selectedKitId, setSelectedKitId] = useState<string | null>(() => {
    if (!kits?.length) return null;
    const web = kits.find((k) => k.name.toLowerCase() === "web application");
    if (web) return web.id;
    return (
      [...kits]
        .filter((k) => k.name !== "Custom")
        .sort((a, b) => a.display_order - b.display_order)[0]?.id ?? null
    );
  });
  const [visibility, setVisibility] = useState<"public" | "private">("public");

  // AI Enhance (preview dialog — shared with the New Idea flow)
  const [enhanceDialogOpen, setEnhanceDialogOpen] = useState(false);
  const [descriptionEnhanced, setDescriptionEnhanced] = useState(false);
  const [creditsRemaining, setCreditsRemaining] = useState(starterCredits);

  // Creation state (Step 2 loading → Step 3)
  const [creating, setCreating] = useState(false);
  const [createProgress, setCreateProgress] = useState(0); // 0=idle, 1=idea, 2=kit, 3=generating

  const avatarInitial = displayName.charAt(0).toUpperCase() || "?";
  const selectedKit = kits.find((k) => k.id === selectedKitId) ?? null;
  const isCustomKit = selectedKit?.name === "Custom";

  const goToStep = useCallback((s: number) => {
    setStep(s);
  }, []);

  const handleSkip = async () => {
    try {
      await completeOnboarding();
    } catch {
      // Non-critical
    }
    onComplete();
  };

  const switchToWriteup = () => {
    // Carry the answers across, but never overwrite text already in the write-up box.
    if (!ideaDescription.trim()) setIdeaDescription(combineProjectAnswers(answers) ?? "");
    setDescriptionMode("writeup");
  };

  const handleOpenEnhance = useCallback(() => {
    if (!ideaTitle.trim()) {
      toast.error("Add a project name first so AI knows what to enhance");
      return;
    }
    setEnhanceDialogOpen(true);
  }, [ideaTitle]);

  const handleApplyEnhanced = useCallback(
    (text: string) => {
      setIdeaDescription(text);
      setDescriptionEnhanced(true);
      if (!hasByokKey) setCreditsRemaining((prev) => Math.max(0, prev - 1));
    },
    [hasByokKey]
  );

  const handleProfileContinue = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await updateProfileFromOnboarding({
        full_name: displayName || undefined,
        bio: bio || undefined,
        github_username: githubUsername || undefined,
      });
      goToStep(2);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to update profile"
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateProject = async () => {
    if (creating) return;
    if (!ideaTitle.trim()) {
      toast.error("Give your project a name");
      return;
    }
    setCreating(true);
    setCreateProgress(1);

    try {
      // Step 1: Create idea + apply kit
      const result = await createIdeaFromOnboarding({
        title: ideaTitle,
        description:
          (descriptionMode === "questions" ? combineProjectAnswers(answers) : ideaDescription) ||
          undefined,
        kitId: kitIdToApply(selectedKit),
        visibility,
      });

      if (result.kitResult && result.kitResult.agentsFailed.length > 0) {
        toast.error(`Couldn't add ${result.kitResult.agentsFailed.map((f) => f.role).join(", ")}`, {
          description: result.kitResult.agentsFailed[0].reason,
        });
      }
      setCreateProgress(2);

      // Step 2: Ask the server to write the starter tasks in the background.
      // It answers straight away; the board shows a strip while the AI writes.
      setCreateProgress(3);
      let started = false;
      try {
        const res = await fetch("/api/onboarding/starter-tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ideaId: result.ideaId }),
        });
        started = res.ok;
      } catch {
        started = false;
      }
      if (!started) {
        toast.error(
          "We couldn't start writing your starter tasks. You can use AI Generate Tasks on your board."
        );
        // The route marks onboarding complete when it starts a run; do it here when it didn't.
        try {
          await completeOnboarding();
        } catch {
          // Non-critical
        }
      }
      setCreateProgress(4);

      // Go straight to the board, whatever happened above.
      window.location.href = `/ideas/${result.ideaId}/board`;
    } catch (err) {
      if (err instanceof Error && "digest" in err) {
        const digest = (err as { digest?: string }).digest;
        if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
          throw err;
        }
      }
      toast.error(
        err instanceof Error ? err.message : "Failed to create project"
      );
      setCreating(false);
      setCreateProgress(0);
    }
  };

  return (
    <>
    <Dialog open={open} onOpenChange={() => {}}>
      <DialogContent
        showCloseButton={false}
        className="max-h-[95vh] gap-0 overflow-x-hidden overflow-y-auto [&::-webkit-scrollbar]:hidden rounded-2xl border-border/50 p-0 sm:max-w-[580px]"
        style={{ scrollbarWidth: "none" }}
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <DialogTitle className="sr-only">Welcome to VibeCodes</DialogTitle>

        {/* Ambient glow */}
        <div className="pointer-events-none absolute top-0 right-0 left-0 z-0">
          <div className="mx-auto h-px w-64 bg-gradient-to-r from-transparent via-primary to-transparent" />
          <div className="mx-auto h-20 w-72 bg-primary/[0.08] blur-3xl" />
        </div>

        <StepIndicator
          totalSteps={TOTAL_STEPS}
          currentStep={indicatorIndex(step)}
        />

        <div
          key={step}
          className="animate-in fade-in-0 duration-300 relative z-[1] min-w-0"
        >
          {/* ── STEP 0: WELCOME ── */}
          {step === 0 && (
            <div className="px-8 pt-6 pb-8 sm:px-10">
              <div className="mb-5 inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/[0.08] px-3.5 py-1 text-xs font-semibold text-primary">
                <Sparkles
                  className="h-3.5 w-3.5 animate-spin"
                  style={{ animationDuration: "4s" }}
                />
                Getting started
              </div>
              <h2 className="-tracking-wide mb-2 text-2xl font-bold text-foreground sm:text-[28px]">
                Welcome to VibeCodes!
              </h2>
              <p className="mb-7 text-[15px] text-muted-foreground">
                Your AI agents become real team members. Describe what you want
                to build, and we&apos;ll set up your board, workflows, and
                agents automatically.
              </p>

              <div className="mb-8 flex flex-col gap-2.5">
                {[
                  {
                    icon: Lightbulb,
                    color: "text-amber-400",
                    bg: "bg-amber-400/10",
                    title: "Answer three quick questions",
                    desc: "So AI builds the right board",
                  },
                  {
                    icon: LayoutDashboard,
                    color: "text-blue-400",
                    bg: "bg-blue-400/10",
                    title: "Get a ready-made board",
                    desc: "Tasks, workflows, agents",
                  },
                  {
                    icon: Bot,
                    color: "text-emerald-400",
                    bg: "bg-emerald-400/10",
                    title: "Agents do the work",
                    desc: "Via Claude Code + MCP (Model Context Protocol)",
                  },
                ].map((item) => (
                  <div
                    key={item.title}
                    className="flex items-center gap-3.5 rounded-xl border border-border/60 bg-card/60 p-3.5 transition-colors hover:border-border hover:bg-card/80"
                  >
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${item.bg}`}
                    >
                      <item.icon
                        className={`h-[18px] w-[18px] ${item.color}`}
                      />
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-foreground">
                        {item.title}
                      </p>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {item.desc}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              <Button
                className="w-full gap-2"
                size="lg"
                onClick={() => goToStep(1)}
              >
                Let&apos;s get started
                <ArrowRight className="h-4 w-4" />
              </Button>
              <button
                onClick={handleSkip}
                className="mt-3 block w-full text-center text-[13px] text-muted-foreground transition-colors hover:text-foreground"
              >
                Skip for now
              </button>
            </div>
          )}

          {/* ── STEP 1: PROFILE ── */}
          {step === 1 && (
            <div className="px-8 pt-4 pb-8 sm:px-10">
              <div className="mb-4 flex items-center justify-between">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => goToStep(0)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-xs text-muted-foreground">
                  Step 2 of {TOTAL_STEPS}
                </span>
              </div>

              <h2 className="-tracking-wide mb-1 text-xl font-bold text-foreground sm:text-[22px]">
                Quick profile setup
              </h2>
              <p className="mb-6 text-sm text-muted-foreground">
                Optional — help others know who you are, or skip and do it later.
              </p>

              <div className="mb-5 flex items-center gap-3.5">
                {userAvatarUrl ? (
                  <img
                    src={userAvatarUrl}
                    alt="Avatar"
                    className="h-[52px] w-[52px] shrink-0 rounded-full"
                  />
                ) : (
                  <div className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary to-violet-400 text-xl font-bold text-white">
                    {avatarInitial}
                  </div>
                )}
                <div className="text-[13px] leading-relaxed text-muted-foreground">
                  {userAvatarUrl ? (
                    <>
                      <span className="font-medium text-foreground">
                        Looking good!
                      </span>
                      <br />
                      Your avatar was imported from your account.
                    </>
                  ) : (
                    <>
                      <span className="font-medium text-foreground">
                        No avatar yet
                      </span>
                      <br />
                      You can add one later in your profile settings.
                    </>
                  )}
                </div>
              </div>

              <div className="mb-4">
                <label className="mb-1.5 block text-[13px] font-medium text-foreground">
                  Display name
                </label>
                <Input
                  placeholder="Your name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  autoFocus
                />
              </div>

              <div className="mb-4">
                <label className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                  Bio
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                    optional
                  </span>
                </label>
                <Input
                  placeholder="e.g., Full-stack dev, AI enthusiast"
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                />
              </div>

              <div className="mb-6">
                <label className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                  GitHub
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                    optional
                  </span>
                </label>
                <Input
                  placeholder="username"
                  value={githubUsername}
                  onChange={(e) => setGithubUsername(e.target.value)}
                />
              </div>

              <TelegramOnboardingLine />

              <Button
                className="w-full gap-2"
                size="lg"
                onClick={handleProfileContinue}
                disabled={submitting}
              >
                {submitting ? "Saving..." : "Continue"}
                {!submitting && <ArrowRight className="h-4 w-4" />}
              </Button>
              <button
                onClick={() => goToStep(2)}
                className="mt-3 block w-full text-center text-[13px] text-muted-foreground transition-colors hover:text-foreground"
              >
                Skip this step
              </button>
            </div>
          )}

          {/* ── STEP 2: YOUR PROJECT ── */}
          {step === 2 && !creating && (
            <div className="px-8 pt-3 pb-6 sm:px-10">
              <div className="mb-3 flex items-center justify-between">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => goToStep(1)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-xs text-muted-foreground">
                  Step 3 of {TOTAL_STEPS}
                </span>
              </div>

              <h2 className="-tracking-wide mb-1 text-lg font-bold text-foreground sm:text-xl">
                What are you building?
              </h2>
              <p className="mb-3 text-sm text-muted-foreground">
                Name it, pick a starting point, and we&apos;ll set up your board,
                agents, and workflows.
              </p>

              {/* 1 · Project name */}
              <div className="mb-3">
                <label className="mb-1.5 block text-[13px] font-medium text-foreground">
                  Project name
                </label>
                <Input
                  placeholder="e.g. Recipe-sharing app with AI meal suggestions"
                  value={ideaTitle}
                  onChange={(e) => setIdeaTitle(e.target.value)}
                  autoFocus
                />
              </div>

              {/* 2 · Project type (kit) — above description so it feeds AI context */}
              {kits.length > 0 && (
                <div className="mb-3">
                  <label className="mb-1.5 block text-[13px] font-medium text-foreground">
                    What kind of project?
                  </label>
                  <ProjectTypeSelector
                    kits={kits}
                    selectedKitId={selectedKitId}
                    onSelect={setSelectedKitId}
                    compact
                    surface="onboarding"
                  />
                  {selectedKit && (
                    <KitPreview kit={selectedKit} />
                  )}
                </div>
              )}

              {/* 3 · Three quick questions (default) or a pasted write-up */}
              {descriptionMode === "questions" ? (
                <div className="mb-3">
                  <div className="mb-3">
                    <label
                      htmlFor="onboarding-who-for"
                      className="mb-1.5 block text-[13px] font-medium text-foreground"
                    >
                      Who is it for?
                    </label>
                    <Input
                      id="onboarding-who-for"
                      placeholder="e.g. Busy parents who cook for the family on weeknights"
                      value={answers.whoFor}
                      maxLength={ANSWER_LIMITS.whoFor}
                      onChange={(e) => setAnswers((a) => ({ ...a, whoFor: e.target.value }))}
                    />
                  </div>
                  <div className="mb-3">
                    <label
                      htmlFor="onboarding-main-thing"
                      className="mb-1.5 block text-[13px] font-medium text-foreground"
                    >
                      What&apos;s the main thing it must do?
                    </label>
                    <Textarea
                      id="onboarding-main-thing"
                      placeholder="e.g. Suggest a week of meals from what's already in the fridge"
                      value={answers.mainThing}
                      maxLength={ANSWER_LIMITS.mainThing}
                      onChange={(e) => setAnswers((a) => ({ ...a, mainThing: e.target.value }))}
                      rows={2}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="onboarding-extra"
                      className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-foreground"
                    >
                      Anything else?
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                        optional
                      </span>
                    </label>
                    <Textarea
                      id="onboarding-extra"
                      placeholder="e.g. Phone-first, works offline, free to use"
                      value={answers.extra}
                      maxLength={ANSWER_LIMITS.extra}
                      onChange={(e) => setAnswers((a) => ({ ...a, extra: e.target.value }))}
                      rows={2}
                    />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Your answers shape your starter tasks. Skip one and the AI will guess, and say
                    what it guessed on your first task.
                  </p>
                  <button
                    type="button"
                    onClick={switchToWriteup}
                    className="mt-1.5 ml-auto block w-fit text-xs text-violet-400 underline"
                  >
                    Already have a write-up? Paste it instead
                  </button>
                </div>
              ) : (
                <div className="mb-3">
                  <label className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                    Description
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                      optional
                    </span>
                    {descriptionEnhanced && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-green-500/20 bg-green-500/10 px-2 py-0.5 text-[10px] font-medium text-green-500">
                        <Check className="h-2.5 w-2.5" />
                        AI enhanced
                      </span>
                    )}
                  </label>
                  <div
                    className={cn(
                      "overflow-hidden rounded-md border transition-colors focus-within:border-violet-500",
                      descriptionEnhanced
                        ? "border-violet-500/25 bg-violet-500/[0.03]"
                        : "border-border"
                    )}
                  >
                    <Textarea
                      placeholder="A few rough notes are plenty — AI can flesh it out for you below."
                      value={ideaDescription}
                      onChange={(e) => {
                        setIdeaDescription(e.target.value);
                        if (descriptionEnhanced) setDescriptionEnhanced(false);
                      }}
                      rows={3}
                      className="max-h-32 overflow-y-auto rounded-none border-0 focus-visible:ring-0 focus-visible:ring-offset-0"
                    />
                    <div className="flex items-center justify-between border-t border-border bg-muted/20 px-3 py-1.5">
                      <span className="text-[11px] text-muted-foreground/60">
                        Supports markdown
                      </span>
                      {canUseAi && (
                        <button
                          type="button"
                          onClick={handleOpenEnhance}
                          title="Preview an AI-polished description before applying it"
                          className="group inline-flex items-center gap-1.5 rounded-md border border-violet-500/30 bg-gradient-to-r from-violet-500/[0.12] to-purple-500/[0.06] px-2.5 py-1 text-[13px] font-semibold text-violet-400 transition-all hover:border-violet-500/50 hover:from-violet-500/[0.2] hover:to-purple-500/[0.12]"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          {descriptionEnhanced
                            ? "Refine"
                            : ideaDescription.trim().length < 80
                              ? "Draft with AI"
                              : "Expand with AI"}
                          {!hasByokKey && creditsRemaining > 0 && (
                            <span className="flex h-[1.1rem] w-[1.1rem] items-center justify-center rounded-full bg-violet-600 text-[0.6rem] font-bold leading-none text-white">
                              {creditsRemaining}
                            </span>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDescriptionMode("questions")}
                    className="mt-1.5 ml-auto block w-fit text-xs text-violet-400 underline"
                  >
                    Answer the quick questions instead
                  </button>
                </div>
              )}

              {/* 4 · Visibility (shared segmented control) */}
              <div className="mb-4">
                <label className="mb-1.5 block text-[13px] font-medium text-foreground">
                  Visibility
                </label>
                <VisibilitySelector
                  value={visibility}
                  onChange={setVisibility}
                  idPrefix="onboarding-visibility"
                />
              </div>

              <Button
                className="w-full gap-2 bg-gradient-to-r from-violet-600 to-purple-600 text-white hover:brightness-110"
                size="lg"
                onClick={handleCreateProject}
                disabled={creating}
              >
                <Sparkles className="h-4 w-4" />
                Create my board
                <ArrowRight className="h-4 w-4" />
              </Button>
              <p className="mt-2 text-center text-[11px] text-muted-foreground">
                Sets up your agents and workflow, opens your board, and the AI
                writes your starter tasks while you look around.
              </p>
              <button
                onClick={handleSkip}
                className="mt-2 block w-full text-center text-[13px] text-muted-foreground transition-colors hover:text-foreground"
              >
                I&apos;ll do this later
              </button>
            </div>
          )}

          {/* ── STEP 2: LOADING STATE ── */}
          {step === 2 && creating && (
            <div className="px-8 pt-8 pb-10 sm:px-10 text-center">
              <div
                className="text-[2rem] mb-3"
                style={{ animation: "pulse 2s ease-in-out infinite" }}
              >
                🚀
              </div>
              <h2 className="-tracking-wide mb-1 text-xl font-bold text-foreground">
                Creating your project...
              </h2>
              <p className="mb-5 text-sm text-muted-foreground max-w-[350px] mx-auto">
                Your board opens in a moment.
              </p>

              <div className="h-1 w-full rounded-full bg-muted overflow-hidden mb-5">
                <div
                  className="h-full rounded-full bg-primary transition-all duration-1000"
                  style={{
                    width:
                      createProgress >= 4
                        ? "100%"
                        : createProgress === 3
                          ? "80%"
                          : createProgress === 2
                            ? "55%"
                            : createProgress === 1
                              ? "20%"
                              : "0%",
                  }}
                />
              </div>

              <div className="flex flex-col gap-2 max-w-[260px] mx-auto text-left">
                <div className="flex items-center gap-2.5 text-[13px]">
                  {createProgress >= 2 ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <span className="h-3.5 w-3.5 shrink-0 flex items-center justify-center">
                      <span className="h-2 w-2 rounded-full bg-primary animate-pulse" />
                    </span>
                  )}
                  <span
                    className={
                      createProgress >= 2
                        ? "text-muted-foreground"
                        : "text-foreground"
                    }
                  >
                    Created idea
                  </span>
                </div>
                <div className="flex items-center gap-2.5 text-[13px]">
                  {createProgress >= 3 ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                  ) : createProgress === 2 ? (
                    <span className="h-3.5 w-3.5 shrink-0 flex items-center justify-center">
                      <span className="h-2 w-2 rounded-full bg-primary animate-pulse" />
                    </span>
                  ) : (
                    <span className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span
                    className={
                      createProgress >= 3
                        ? "text-muted-foreground"
                        : createProgress === 2
                          ? "text-foreground"
                          : "text-muted-foreground/50"
                    }
                  >
                    {selectedKit
                      ? `Applied ${selectedKit.name} kit`
                      : "Setting up board"}
                  </span>
                </div>
                <div className="flex items-center gap-2.5 text-[13px]">
                  {createProgress === 3 ? (
                    <span className="h-3.5 w-3.5 shrink-0 flex items-center justify-center">
                      <span className="h-2 w-2 rounded-full bg-primary animate-pulse" />
                    </span>
                  ) : (
                    <span className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span
                    className={
                      createProgress === 3
                        ? "text-foreground"
                        : "text-muted-foreground/50"
                    }
                  >
                    Opening your board
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Global animations */}
        <style jsx global>{`
          @keyframes checkPop {
            0% {
              transform: scale(0) rotate(-10deg);
            }
            60% {
              transform: scale(1.1) rotate(2deg);
            }
            100% {
              transform: scale(1) rotate(0);
            }
          }
        `}</style>
      </DialogContent>
    </Dialog>

    {canUseAi && (
      <CreateEnhanceDialog
        open={enhanceDialogOpen}
        onOpenChange={setEnhanceDialogOpen}
        title={ideaTitle}
        description={ideaDescription}
        kitType={selectedKit && !isCustomKit ? selectedKit.name : undefined}
        bots={bots}
        onApply={handleApplyEnhanced}
        onCreditUsed={() => {
          if (!hasByokKey) setCreditsRemaining((prev) => Math.max(0, prev - 1));
        }}
      />
    )}
    </>
  );
}
