"use client";

import { useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AddCollaboratorPopover } from "@/components/ideas/add-collaborator-popover";
import { removeCollaborator } from "@/actions/collaborators";
import { undoableAction } from "@/lib/undo-toast";
import { getInitials } from "@/lib/utils";
import type { CollaboratorWithUser } from "@/types";

interface TeamMembersProps {
  ideaId: string;
  author: { id: string; full_name: string | null; avatar_url: string | null };
  collaborators: CollaboratorWithUser[];
  isAuthor: boolean;
}

/**
 * The "Team" avatar stack on the idea page: owner, collaborators, count and the
 * "+" control. The owner also gets a small remove button on each collaborator's
 * avatar. Removal is optimistic with a 5 second Undo window, so the avatar, the
 * count and the "+" search exclusion list all read the same pending-removal state.
 */
export function TeamMembers({ ideaId, author, collaborators, isAuthor }: TeamMembersProps) {
  const [pendingRemoved, setPendingRemoved] = useState<string[]>([]);
  const visible = collaborators.filter((c) => !pendingRemoved.includes(c.user_id));
  const total = 1 + visible.length;

  const handleRemove = (userId: string, name: string | null) => {
    setPendingRemoved((prev) => [...prev, userId]);
    undoableAction({
      message: `Removed ${name ?? "collaborator"}`,
      execute: () => removeCollaborator(ideaId, userId),
      undo: () => setPendingRemoved((prev) => prev.filter((id) => id !== userId)),
      errorMessage: "Failed to remove collaborator",
    });
  };

  return (
    <>
      <div className="flex items-center">
        <Tooltip>
          <TooltipTrigger asChild>
            <Link href={`/profile/${author.id}`}>
              <Avatar className="h-6 w-6 border-2 border-card">
                <AvatarImage src={author.avatar_url ?? undefined} />
                <AvatarFallback className="text-[9px]">{getInitials(author.full_name)}</AvatarFallback>
              </Avatar>
            </Link>
          </TooltipTrigger>
          <TooltipContent>{author.full_name ?? "Author"}</TooltipContent>
        </Tooltip>
        {visible.map((c) => {
          const name = c.user.full_name;
          return (
            <div key={c.id} className="relative -ml-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link href={`/profile/${c.user_id}`} className="block">
                    <Avatar className="h-6 w-6 border-2 border-card">
                      <AvatarImage src={c.user.avatar_url ?? undefined} />
                      <AvatarFallback className="text-[9px]">{getInitials(name)}</AvatarFallback>
                    </Avatar>
                  </Link>
                </TooltipTrigger>
                <TooltipContent>{name ?? "Collaborator"}</TooltipContent>
              </Tooltip>
              {isAuthor && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => handleRemove(c.user_id, name)}
                      aria-label={`Remove ${name ?? "collaborator"} from this project`}
                      className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-card bg-muted text-muted-foreground before:absolute before:-inset-1.5 before:content-[''] hover:bg-destructive hover:text-destructive-foreground focus-visible:bg-destructive focus-visible:text-destructive-foreground"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Remove {name ?? "collaborator"}</TooltipContent>
                </Tooltip>
              )}
            </div>
          );
        })}
      </div>
      {total > 1 && <span className="text-xs text-muted-foreground">{total}</span>}
      {isAuthor && (
        <AddCollaboratorPopover
          ideaId={ideaId}
          authorId={author.id}
          existingCollaboratorIds={visible.map((c) => c.user_id)}
        />
      )}
    </>
  );
}
