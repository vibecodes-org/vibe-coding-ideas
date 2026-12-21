"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Tag, Trash2, Archive, ArchiveRestore, Pencil, X, Bot, Link2, Sparkles, Loader2, Eye, MessageSquare } from "lucide-react";
import { CardNumberButton } from "./card-number-button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AssigneeSelect } from "./assignee-select";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { TaskLabelBadges } from "./task-label-badges";
import { LabelPicker } from "./label-picker";
import { DueDatePicker } from "./due-date-picker";
import { ActivityTimeline } from "./activity-timeline";
import { TaskCommentsSection } from "./task-comments-section";
import { TaskWorkflowSection } from "./task-workflow-section";
import { TaskAttachmentsSection } from "./task-attachments-section";
import { Markdown } from "@/components/ui/markdown";
import { MentionAutocomplete } from "./mention-autocomplete";
import { shouldSyncFieldFromProp, shouldPersistFieldEdit } from "./task-sync";
import { updateBoardTask, deleteBoardTask } from "@/actions/board";
import { enhanceTaskDescription } from "@/actions/ai";
import { useBoardOps } from "./board-context";
import { useBoardLaunch } from "./board-launch-context";
import { LaunchClaudeCodeButton } from "./launch-claude-code-button";
import { getOrCreateSignedUrl } from "@/lib/signed-url-cache";
import { createClient } from "@/lib/supabase/client";
import { logger } from "@/lib/logger";
import { logTaskActivity } from "@/lib/activity";
import { useDebouncedSave } from "@/hooks/use-debounced-save";
import { useBotRoles } from "@/components/bot-roles-context";
import { getRoleColor } from "@/lib/agent-colors";
import { getInitials } from "@/lib/utils";
import type { BoardTaskWithAssignee, BoardLabel, User, IdeaAgentUser } from "@/types";

interface TaskDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: BoardTaskWithAssignee;
  ideaId: string;
  boardLabels: BoardLabel[];
  teamMembers: User[];
  currentUserId: string;
  initialTab?: string;
  ideaAgents?: User[];
  isReadOnly?: boolean;
  canUseAi?: boolean;
  hasByokKey?: boolean;
  starterCredits?: number;
}

export function TaskDetailDialog({
  open,
  onOpenChange,
  task,
  ideaId,
  boardLabels,
  teamMembers,
  currentUserId,
  initialTab,
  ideaAgents = [],
  isReadOnly = false,
  canUseAi = false,
  hasByokKey = false,
  starterCredits = 0,
}: TaskDetailDialogProps) {
  const botRoles = useBotRoles();
  const ops = useBoardOps();
  const launch = useBoardLaunch();

  const launchButton = launch ? (
    <LaunchClaudeCodeButton
      variant="task-icon"
      ideaId={launch.ideaId}
      ideaTitle={launch.ideaTitle}
      ideaGithubUrl={launch.ideaGithubUrl}
      recordedProjectPaths={launch.recordedProjectPaths}
      taskId={task.id}
      taskTitle={task.title}
      taskNumber={task.task_number}
      // The in-app terminal dock sits under this dialog's overlay: close the
      // dialog (flushing pending saves) once the launch is handed to the dock.
      onLaunchedInBrowser={() => handleOpenChange(false)}
    />
  ) : null;

  // Combine humans + pooled agents for @mention autocomplete
  const allMentionable = useMemo(() => {
    const ids = new Set(teamMembers.map((m) => m.id));
    return [...teamMembers, ...ideaAgents.filter((a) => !ids.has(a.id))];
  }, [teamMembers, ideaAgents]);

  // Current user's bots from the pool (for canModify checks on bot-authored comments)
  const currentUserBotIds = useMemo(
    () =>
      ideaAgents
        .filter((a) => (a as IdeaAgentUser).ownerId === currentUserId)
        .map((a) => a.id),
    [ideaAgents, currentUserId]
  );

  const [activeTab, setActiveTab] = useState("details");
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? "");
  const [savingTitle, setSavingTitle] = useState(false);
  const [savingDesc, setSavingDesc] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingDescription, setEditingDescription] = useState(false);
  const [enhancing, setEnhancing] = useState(false);
  const [previewDesc, setPreviewDesc] = useState(false);
  const skipBlurRef = useRef(false);
  const descriptionTextareaRef = useRef<HTMLTextAreaElement>(null);
  // Track whether the current title/description buffer came from USER input (true)
  // or from a prop-sync (false). The debounced auto-save only persists user edits,
  // so a stale Realtime refresh written into the buffer can never be re-saved over
  // newer content — the "description update bug" data-loss. See shouldPersistFieldEdit.
  const titleDirtyRef = useRef(false);
  const descDirtyRef = useRef(false);

  // @mention state for description
  const [descMentionQuery, setDescMentionQuery] = useState<string | null>(null);
  const [descMentionIndex, setDescMentionIndex] = useState(0);
  const [descMentionedUserIds, setDescMentionedUserIds] = useState<Set<string>>(new Set());

  const filteredDescMembers = useMemo(() => {
    if (descMentionQuery === null) return [];
    return teamMembers.filter((m) => m.full_name?.toLowerCase().includes(descMentionQuery.toLowerCase()));
  }, [teamMembers, descMentionQuery]);

  const [isArchived, setIsArchived] = useState(task.archived);

  const [localAssigneeId, setLocalAssigneeId] = useState<string | null>(task.assignee_id);

  // Sync state when task prop changes (including external updates via Realtime/MCP)
  const [lastTaskId, setLastTaskId] = useState(task.id);
  const [lastTaskDesc, setLastTaskDesc] = useState(task.description);
  const [lastTaskTitle, setLastTaskTitle] = useState(task.title);
  const [lastTaskAssigneeId, setLastTaskAssigneeId] = useState(task.assignee_id);
  const [lastTaskArchived, setLastTaskArchived] = useState(task.archived);

  if (task.id !== lastTaskId) {
    // Different task — full reset (prop-driven, so buffers are not user-dirty)
    setTitle(task.title);
    setDescription(task.description ?? "");
    titleDirtyRef.current = false;
    descDirtyRef.current = false;
    setLocalAssigneeId(task.assignee_id);
    setIsArchived(task.archived);
    setEditingDescription(false);
    setLastTaskId(task.id);
    setLastTaskDesc(task.description);
    setLastTaskTitle(task.title);
    setLastTaskAssigneeId(task.assignee_id);
    setLastTaskArchived(task.archived);
  } else {
    // Same task — sync fields changed externally, but never while the user is
    // editing or a save is in flight (a stale Realtime refresh landing during the
    // blur→save window must not clobber freshly-typed text — "description update bug").
    if (
      shouldSyncFieldFromProp({
        incoming: task.description,
        lastSynced: lastTaskDesc,
        isEditing: editingDescription,
        isSaving: savingDesc,
      })
    ) {
      setDescription(task.description ?? "");
      descDirtyRef.current = false; // value came from the prop, not user input
      setLastTaskDesc(task.description);
    }
    if (
      shouldSyncFieldFromProp({
        incoming: task.title,
        lastSynced: lastTaskTitle,
        isSaving: savingTitle,
      })
    ) {
      setTitle(task.title);
      titleDirtyRef.current = false; // value came from the prop, not user input
      setLastTaskTitle(task.title);
    }
    if (task.assignee_id !== lastTaskAssigneeId) {
      setLocalAssigneeId(task.assignee_id);
      setLastTaskAssigneeId(task.assignee_id);
    }
    if (task.archived !== lastTaskArchived) {
      setIsArchived(task.archived);
      setLastTaskArchived(task.archived);
    }
  }

  // Switch to initialTab when dialog opens
  const [lastOpen, setLastOpen] = useState(false);
  if (open && !lastOpen) {
    setActiveTab(initialTab ?? "details");
  }
  if (open !== lastOpen) {
    setLastOpen(open);
  }

  const titleSave = useDebouncedSave({
    value: title,
    skip: isReadOnly,
    onSave: async (v: string) => {
      const trimmed = v.trim();
      if (!trimmed) {
        setTitle(task.title);
        titleDirtyRef.current = false;
        return;
      }
      // Never persist a value the prop-sync wrote into the buffer — only user edits.
      if (!shouldPersistFieldEdit({ dirty: titleDirtyRef.current, nextValue: trimmed, serverValue: task.title })) return;
      setSavingTitle(true);
      try {
        await updateBoardTask(task.id, ideaId, { title: trimmed });
        logTaskActivity(task.id, ideaId, currentUserId, "title_changed", {
          from: task.title,
          to: trimmed,
        });
      } catch {
        toast.error("Failed to update title");
        setTitle(task.title);
        titleDirtyRef.current = false;
      } finally {
        setSavingTitle(false);
      }
    },
  });

  async function handleTitleBlur() {
    await titleSave.flush();
  }

  function detectDescMention(value: string, cursorPos: number) {
    const textBeforeCursor = value.slice(0, cursorPos);
    const match = textBeforeCursor.match(/(?:^|[\s])@(\S*)$/);
    if (match) {
      setDescMentionQuery(match[1]);
      setDescMentionIndex(0);
    } else {
      setDescMentionQuery(null);
    }
  }

  function handleDescInputChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = e.target.value;
    descDirtyRef.current = true;
    setDescription(value);
    detectDescMention(value, e.target.selectionStart);
  }

  function handleDescMentionSelect(user: User) {
    const textarea = descriptionTextareaRef.current;
    if (!textarea) return;

    const cursorPos = textarea.selectionStart;
    const textBeforeCursor = description.slice(0, cursorPos);
    const textAfterCursor = description.slice(cursorPos);

    const atIndex = textBeforeCursor.lastIndexOf("@");
    if (atIndex === -1) return;

    const name = user.full_name ?? user.email;
    const newText = textBeforeCursor.slice(0, atIndex) + `@${name} ` + textAfterCursor;
    descDirtyRef.current = true;
    setDescription(newText);
    setDescMentionQuery(null);
    setDescMentionedUserIds((prev) => new Set(prev).add(user.id));

    requestAnimationFrame(() => {
      textarea.focus();
      const newCursorPos = atIndex + name.length + 2;
      textarea.setSelectionRange(newCursorPos, newCursorPos);
    });
  }

  function handleDescKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (descMentionQuery === null || filteredDescMembers.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setDescMentionIndex((prev) => (prev < filteredDescMembers.length - 1 ? prev + 1 : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setDescMentionIndex((prev) => (prev > 0 ? prev - 1 : filteredDescMembers.length - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      handleDescMentionSelect(filteredDescMembers[descMentionIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDescMentionQuery(null);
    }
  }

  const descSave = useDebouncedSave({
    value: description,
    skip: isReadOnly,
    onSave: async (v: string) => {
      const newDesc = v.trim() || null;
      // Never persist a value the prop-sync wrote into the buffer — only user edits.
      // This breaks the stale-refresh → re-save loop behind the description data-loss.
      if (!shouldPersistFieldEdit({ dirty: descDirtyRef.current, nextValue: newDesc, serverValue: task.description ?? null })) return;
      const savedMentionedUserIds = new Set(descMentionedUserIds);
      setDescMentionedUserIds(new Set());
      setSavingDesc(true);
      try {
        await updateBoardTask(task.id, ideaId, { description: newDesc });
        logTaskActivity(task.id, ideaId, currentUserId, "description_changed");
        if (savedMentionedUserIds.size > 0) {
          const supabase = createClient();
          for (const userId of savedMentionedUserIds) {
            if (userId === currentUserId) continue;
            const member = teamMembers.find((m) => m.id === userId);
            if (!member) continue;
            if (member.notification_preferences?.task_mentions === false) continue;
            supabase
              .from("notifications")
              .insert({
                user_id: userId,
                actor_id: currentUserId,
                type: "task_mention" as const,
                idea_id: ideaId,
                task_id: task.id,
              })
              .then(({ error }) => {
                if (error) logger.error("Failed to send mention notification", { error: error.message, userId });
              });
          }
        }
      } catch {
        toast.error("Failed to update description");
        setDescription(task.description ?? "");
        descDirtyRef.current = false;
      } finally {
        setSavingDesc(false);
      }
    },
  });

  async function handleDescriptionBlur() {
    if (skipBlurRef.current) {
      skipBlurRef.current = false;
      return;
    }
    setEditingDescription(false);
    setPreviewDesc(false);
    setDescMentionQuery(null);
    await descSave.flush();
  }

  const showAiEnhance = canUseAi && !isReadOnly && editingDescription && description.trim().length > 10;

  async function handleEnhanceDescription() {
    if (!title.trim() || !description.trim()) return;
    setEnhancing(true);
    try {
      const result = await enhanceTaskDescription(ideaId, title.trim(), description.trim());
      if ("error" in result) {
        // Structured failure returned by the server action — toast the real message.
        toast.error(result.error);
        return;
      }
      descDirtyRef.current = true; // user-initiated edit — should be persisted
      setDescription(result.enhanced);
      toast.success("Description enhanced");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to enhance");
    } finally {
      setEnhancing(false);
    }
  }

  async function handleAssigneeChange(value: string) {
    const assigneeId = value === "unassigned" ? null : value;
    setLocalAssigneeId(assigneeId);

    try {
      await updateBoardTask(task.id, ideaId, { assignee_id: assigneeId });
      if (assigneeId) {
        const member = teamMembers.find((m) => m.id === assigneeId) ?? ideaAgents.find((b) => b.id === assigneeId);
        logTaskActivity(task.id, ideaId, currentUserId, "assigned", {
          assignee_name: member?.full_name ?? "Unknown",
        });
      } else {
        logTaskActivity(task.id, ideaId, currentUserId, "unassigned");
      }
    } catch {
      toast.error("Failed to update assignee");
      setLocalAssigneeId(task.assignee_id);
    }
  }

  async function handleArchiveToggle() {
    const newArchived = !isArchived;
    // Optimistic: update immediately
    setIsArchived(newArchived);
    try {
      await updateBoardTask(task.id, ideaId, { archived: newArchived });
      logTaskActivity(task.id, ideaId, currentUserId, newArchived ? "archived" : "unarchived");
    } catch {
      // Rollback
      setIsArchived(!newArchived);
      toast.error("Failed to update archive status");
    }
  }

  const confirmTimer = useRef<ReturnType<typeof setTimeout>>(null);

  function handleDeleteClick() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      confirmTimer.current = setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }
    if (confirmTimer.current) clearTimeout(confirmTimer.current);

    // Optimistic delete & close immediately
    const rollback = ops.deleteTask(task.id, task.column_id);
    ops.incrementPendingOps();
    onOpenChange(false);

    deleteBoardTask(task.id, ideaId)
      .catch(() => {
        rollback();
        toast.error("Failed to delete task");
      })
      .finally(() => {
        ops.decrementPendingOps();
      });
  }

  const localAssignee = localAssigneeId
    ? (teamMembers.find((m) => m.id === localAssigneeId) ??
      ideaAgents.find((b) => b.id === localAssigneeId) ??
      task.assignee)
    : null;
  const assigneeInitials = localAssignee
    ? getInitials(localAssignee.full_name)
    : null;

  // Derive current label display data from boardLabels prop (always up-to-date)
  // instead of task.labels snapshot (stale after label edits until full page reload)
  const currentLabels = useMemo(() => {
    const labelMap = new Map(boardLabels.map((l) => [l.id, l]));
    return task.labels
      .map((tl) => labelMap.get(tl.id))
      .filter((l): l is BoardLabel => l !== undefined);
  }, [task.labels, boardLabels]);

  // Optimistic label IDs from LabelPicker callback (null = use server data)
  const [optimisticLabelIds, setOptimisticLabelIds] = useState<string[] | null>(null);

  // Reset when server data catches up
  const [lastTaskLabelsKey, setLastTaskLabelsKey] = useState(() =>
    task.labels.map((l) => l.id).sort().join(",")
  );
  const taskLabelsKey = task.labels.map((l) => l.id).sort().join(",");
  if (taskLabelsKey !== lastTaskLabelsKey) {
    setOptimisticLabelIds(null);
    setLastTaskLabelsKey(taskLabelsKey);
  }

  // Compute display labels: optimistic if available, otherwise server-derived
  const displayLabels = useMemo(() => {
    if (optimisticLabelIds) {
      const labelMap = new Map(boardLabels.map((l) => [l.id, l]));
      return optimisticLabelIds
        .map((id) => labelMap.get(id))
        .filter((l): l is BoardLabel => l !== undefined);
    }
    return currentLabels;
  }, [optimisticLabelIds, boardLabels, currentLabels]);

  const commentCount = task.comment_count;
  const attachmentCount = task.attachment_count;
  const propCoverPath = task.cover_image_path ?? null;

  const [localCoverPath, setLocalCoverPath] = useState<string | null>(propCoverPath);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [coverPreviewOpen, setCoverPreviewOpen] = useState(false);

  // Sync from prop when task changes (e.g. via Realtime refresh)
  const [lastCoverProp, setLastCoverProp] = useState(propCoverPath);
  if (propCoverPath !== lastCoverProp) {
    setLocalCoverPath(propCoverPath);
    setLastCoverProp(propCoverPath);
  }

  useEffect(() => {
    if (!localCoverPath) {
      setCoverUrl(null);
      return;
    }
    let cancelled = false;
    getOrCreateSignedUrl(createClient(), localCoverPath)
      .then((url) => {
        if (!cancelled) setCoverUrl(url);
      })
      .catch((err) => {
        logger.warn("Cover picture address failed", { error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [localCoverPath]);

  async function handleShare() {
    const url = new URL(window.location.href);
    url.searchParams.set("taskId", task.id);
    const shareUrl = url.toString();

    // Try native share API on mobile (if available and has share capability)
    if (navigator.share && navigator.canShare?.({ url: shareUrl })) {
      try {
        await navigator.share({
          title: task.title,
          url: shareUrl,
        });
        return;
      } catch (err) {
        // User cancelled or share failed — fall through to clipboard
        if ((err as Error).name === "AbortError") return;
      }
    }

    // Fallback to clipboard
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success("Link copied to clipboard");
    } catch {
      toast.error("Failed to copy link");
    }
  }

  function handleOpenChange(v: boolean) {
    if (!v && coverPreviewOpen) {
      setCoverPreviewOpen(false);
      return;
    }
    if (!v) {
      // Flush any pending auto-saves before the dialog unmounts
      void titleSave.flush();
      void descSave.flush();
    }
    onOpenChange(v);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        // Widen on desktop (was sm:max-w-lg / 512px — too narrow, truncated the
        // workflow step titles and cramped the description). tailwind-merge lets
        // these override the base DialogContent's sm:max-w-lg.
        className="flex max-h-[85vh] flex-col gap-0 p-0 sm:max-w-2xl lg:max-w-3xl"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {/* Cover image */}
        {coverUrl && (
          <div
            className="h-40 w-full shrink-0 cursor-zoom-in overflow-hidden"
            onClick={() => setCoverPreviewOpen(true)}
          >
            <img src={coverUrl} alt="" className="h-full w-full object-cover" />
          </div>
        )}

        {/* Header — always visible */}
        <DialogHeader className={`px-6 pb-0 ${coverUrl ? "pt-4" : "pt-6"}`}>
          <DialogTitle className="sr-only">Task Details</DialogTitle>
          <div className="flex">
            <CardNumberButton number={task.task_number} />
          </div>
          {isReadOnly ? (
            <div className="flex items-start gap-2">
              <p className="min-w-0 flex-1 text-lg font-semibold">{task.title}</p>
              {launchButton}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={handleShare}
                  >
                    <Link2 className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Copy link</TooltipContent>
              </Tooltip>
            </div>
          ) : (
            <div className="flex items-start gap-2">
              <Textarea
                value={title}
                onChange={(e) => {
                  titleDirtyRef.current = true;
                  setTitle(e.target.value);
                }}
                onBlur={handleTitleBlur}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
                className="min-h-0 flex-1 resize-none border-none p-0 text-lg font-semibold shadow-none focus-visible:ring-0"
                rows={1}
                style={{ fieldSizing: "content" } as React.CSSProperties}
              />
              {savingTitle && (
                <span className="mt-1.5 shrink-0 text-[10px] text-muted-foreground">
                  Saving…
                </span>
              )}
              {launchButton}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={handleShare}
                  >
                    <Link2 className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Copy link</TooltipContent>
              </Tooltip>
            </div>
          )}
        </DialogHeader>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="flex flex-1 flex-col overflow-hidden">
          <TabsList variant="line" className="w-full justify-start gap-0 px-6 pt-2">
            <TabsTrigger value="details" className="text-xs">
              Details
            </TabsTrigger>
            <TabsTrigger value="comments" className="text-xs">
              Comments
              {!!commentCount && commentCount > 0 && (
                <span className="ml-1 rounded-full bg-muted px-1.5 text-[10px]">{commentCount}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="files" className="text-xs">
              Files
              {!!attachmentCount && attachmentCount > 0 && (
                <span className="ml-1 rounded-full bg-muted px-1.5 text-[10px]">{attachmentCount}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="activity" className="text-xs">
              Activity
            </TabsTrigger>
          </TabsList>

          {/* Details tab */}
          <TabsContent value="details" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-6 py-4">
            <div className="space-y-5">
              {/* Labels */}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium">Labels</span>
                  {!isReadOnly && (
                    <LabelPicker
                      boardLabels={boardLabels}
                      taskLabels={currentLabels}
                      taskId={task.id}
                      ideaId={ideaId}
                      currentUserId={currentUserId}
                      inDialog
                      onLabelsChange={setOptimisticLabelIds}
                    >
                      <Button variant="outline" size="sm" className="h-6 gap-1 text-xs">
                        <Tag className="h-3 w-3" />
                        Edit
                      </Button>
                    </LabelPicker>
                  )}
                </div>
                {displayLabels.length > 0 ? (
                  <TaskLabelBadges labels={displayLabels} maxVisible={6} />
                ) : isReadOnly ? (
                  <p className="text-xs text-muted-foreground">None</p>
                ) : null}
              </div>

              {/* Assignee & Due Date row */}
              <div className="flex flex-wrap gap-4">
                <div className="space-y-1.5">
                  <span className="text-sm font-medium">Assignee</span>
                  <div className="flex items-center gap-2">
                    {localAssignee && (
                      (() => {
                        const ac = localAssignee.is_bot ? getRoleColor(botRoles?.[localAssignee.id]) : null;
                        return (
                          <div className="relative">
                            <Avatar className="h-6 w-6">
                              <AvatarImage src={localAssignee.avatar_url ?? undefined} />
                              <AvatarFallback className={`text-[10px] ${ac ? `${ac.avatarBg} ${ac.avatarText}` : ""}`}>{assigneeInitials}</AvatarFallback>
                            </Avatar>
                            {localAssignee.is_bot && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Bot className="absolute -bottom-0.5 -right-0.5 h-3 w-3 text-primary cursor-help" />
                                </TooltipTrigger>
                                <TooltipContent>
                                  {localAssignee.full_name ?? "Agent"} ({botRoles?.[localAssignee.id] ?? "Agent"})
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                        );
                      })()
                    )}
                    {isReadOnly ? (
                      <span className="text-xs">
                        {localAssignee?.full_name ?? "Unassigned"}
                      </span>
                    ) : (
                      <AssigneeSelect
                        value={localAssigneeId ?? "unassigned"}
                        onValueChange={handleAssigneeChange}
                        teamMembers={teamMembers}
                        ideaAgents={ideaAgents}
                        currentAssignee={task.assignee}
                        triggerClassName="h-8 w-40 text-xs"
                      />
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-sm font-medium">Due Date</span>
                  <div className="flex items-center gap-2">
                    {isReadOnly ? (
                      <span className="text-xs">
                        {task.due_date
                          ? new Date(task.due_date).toLocaleDateString()
                          : "None"}
                      </span>
                    ) : (
                      <DueDatePicker
                        taskId={task.id}
                        ideaId={ideaId}
                        dueDate={task.due_date}
                        currentUserId={currentUserId}
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* Discussion backlink */}
              {task.discussion_id && (
                <Link
                  href={`/ideas/${ideaId}/discussions/${task.discussion_id}`}
                  className="flex items-center gap-2 rounded-md border border-blue-500/20 bg-blue-500/5 px-3 py-2 text-xs text-blue-400 hover:bg-blue-500/10"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  From discussion &mdash; View source thread
                </Link>
              )}

              <Separator />

              {/* Description */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">Description</span>
                    {savingDesc && (
                      <span className="text-[10px] text-muted-foreground">Saving…</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {showAiEnhance && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 gap-1 rounded-full bg-violet-500/[0.06] px-3 text-xs text-violet-400 hover:bg-violet-500/[0.12]"
                        onMouseDown={() => { skipBlurRef.current = true; }}
                        onClick={handleEnhanceDescription}
                        disabled={enhancing}
                        title={hasByokKey ? "Enhance with AI — using your API key" : `Enhance with AI — ${starterCredits} free credit${starterCredits !== 1 ? "s" : ""} remaining`}
                      >
                        {enhancing ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="h-3 w-3" />
                        )}
                        {enhancing ? "Enhancing..." : "Enhance"}
                      </Button>
                    )}
                    {!isReadOnly && editingDescription && description.trim() && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 gap-1 px-2 text-xs text-muted-foreground"
                        onMouseDown={() => { skipBlurRef.current = true; }}
                        onClick={() => setPreviewDesc((v) => !v)}
                      >
                        {previewDesc ? (
                          <><Pencil className="h-3 w-3" /> Write</>
                        ) : (
                          <><Eye className="h-3 w-3" /> Preview</>
                        )}
                      </Button>
                    )}
                    {!isReadOnly && !editingDescription && description && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 gap-1 text-xs text-muted-foreground"
                        onClick={() => {
                          setEditingDescription(true);
                          setPreviewDesc(false);
                          requestAnimationFrame(() => {
                            descriptionTextareaRef.current?.focus();
                          });
                        }}
                      >
                        <Pencil className="h-3 w-3" />
                        Edit
                      </Button>
                    )}
                  </div>
                </div>
                {isReadOnly ? (
                  description ? (
                    <div className="rounded-md px-3 py-2 text-sm">
                      <Markdown teamMembers={teamMembers} cardLinkIdeaId={ideaId}>{description}</Markdown>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">No description</p>
                  )
                ) : editingDescription ? (
                  previewDesc ? (
                    <div
                      className="min-h-[156px] rounded-md border border-input px-3 py-2 text-sm"
                      onBlur={handleDescriptionBlur}
                    >
                      <Markdown teamMembers={teamMembers} cardLinkIdeaId={ideaId}>{description}</Markdown>
                    </div>
                  ) : (
                    <div className="relative">
                      {descMentionQuery !== null && (
                        <MentionAutocomplete
                          filteredMembers={filteredDescMembers}
                          selectedIndex={descMentionIndex}
                          onSelect={handleDescMentionSelect}
                        />
                      )}
                      <Textarea
                        ref={descriptionTextareaRef}
                        value={description}
                        onChange={handleDescInputChange}
                        onKeyDown={handleDescKeyDown}
                        onBlur={handleDescriptionBlur}
                        placeholder="Add a description... (@ to mention, supports markdown)"
                        rows={6}
                        className="text-sm"
                        autoFocus
                      />
                    </div>
                  )
                ) : description ? (
                  <div
                    className="cursor-pointer rounded-md border border-transparent px-3 py-2 text-sm transition-colors hover:border-border hover:bg-muted/50"
                    onClick={() => {
                      setEditingDescription(true);
                      requestAnimationFrame(() => {
                        descriptionTextareaRef.current?.focus();
                      });
                    }}
                  >
                    <Markdown teamMembers={teamMembers} cardLinkIdeaId={ideaId}>{description}</Markdown>
                  </div>
                ) : (
                  <div
                    className="cursor-pointer rounded-md border border-dashed border-border px-3 py-3 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:bg-muted/50"
                    onClick={() => {
                      setEditingDescription(true);
                      requestAnimationFrame(() => {
                        descriptionTextareaRef.current?.focus();
                      });
                    }}
                  >
                    Add a description...
                  </div>
                )}
              </div>

              <Separator />

              <TaskWorkflowSection taskId={task.id} taskNumber={task.task_number} ideaId={ideaId} isReadOnly={isReadOnly} onRequestClose={() => handleOpenChange(false)} />
            </div>
          </TabsContent>

          {/* Comments tab */}
          <TabsContent value="comments" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-6 py-4">
            <TaskCommentsSection
              taskId={task.id}
              ideaId={ideaId}
              currentUserId={currentUserId}
              teamMembers={allMentionable}
              userBotIds={currentUserBotIds}
              isReadOnly={isReadOnly}
            />
          </TabsContent>

          {/* Files tab */}
          <TabsContent value="files" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-6 py-4">
            <TaskAttachmentsSection
              taskId={task.id}
              ideaId={ideaId}
              currentUserId={currentUserId}
              coverImagePath={localCoverPath}
              onCoverChange={setLocalCoverPath}
              isReadOnly={isReadOnly}
            />
          </TabsContent>

          {/* Activity tab */}
          <TabsContent value="activity" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-6 py-4">
            <ActivityTimeline taskId={task.id} ideaId={ideaId} />
          </TabsContent>
        </Tabs>

        {/* Footer — hidden for read-only guests */}
        {!isReadOnly && (
          <div className="flex shrink-0 justify-between border-t border-border px-6 py-3">
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 text-muted-foreground"
              onClick={handleArchiveToggle}
            >
              {isArchived ? (
                <>
                  <ArchiveRestore className="h-3.5 w-3.5" />
                  Unarchive
                </>
              ) : (
                <>
                  <Archive className="h-3.5 w-3.5" />
                  Archive
                </>
              )}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={`gap-1.5 ${confirmDelete ? "text-destructive font-medium" : "text-muted-foreground"}`}
              onClick={handleDeleteClick}
              disabled={deleting}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {deleting ? "Deleting..." : confirmDelete ? "Are you sure?" : "Delete task"}
            </Button>
          </div>
        )}
        {/* Cover image lightbox — inside DialogContent so Radix focus trap allows clicks */}
        {coverPreviewOpen && coverUrl && (
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80"
            onClick={() => setCoverPreviewOpen(false)}
          >
            <Button
              variant="ghost"
              size="icon"
              className="absolute right-4 top-4 text-white hover:bg-white/20"
              onClick={(e) => {
                e.stopPropagation();
                setCoverPreviewOpen(false);
              }}
            >
              <X className="h-5 w-5" />
            </Button>
            <img
              src={coverUrl}
              alt=""
              className="max-h-[80vh] max-w-[90vw] rounded-lg object-contain"
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
