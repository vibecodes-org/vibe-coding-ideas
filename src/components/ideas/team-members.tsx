"use client";

import { useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AddCollaboratorPopover } from "@/components/ideas/add-collaborator-popover";
import { removeCollaborator } from "@/actions/collaborators";
import { undoableAction } from "@/lib/undo-toast";
import { cn, getInitials } from "@/lib/utils";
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
 * avatar. Removal is optimistic with a 5 second Undo window, so the avatar and the
 * count read the pending-removal state. The "+" list keeps everyone who still has a row, so a person can't
 * be offered again (and "added" to nothing) until their removal has really finished.
 *
 * Layout: in the owner's view the pictures are spaced apart (not overlapped) so each x sits in clear space
 * to the upper right of its own picture and no neighbour paints over it. The x's hit area grows only up and
 * outwards, never over the middle of the picture, so the picture still opens the profile.
 */
export function TeamMembers({ ideaId, author, collaborators, isAuthor }: TeamMembersProps) {
  // Track the collaborator ROW id, not the user id: if the same person is added back later they get a
  // new row, so an old removal must not keep hiding them.
  const [pendingRemoved, setPendingRemoved] = useState<string[]>([]);
  const visible = collaborators.filter((c) => !pendingRemoved.includes(c.id));
  const total = 1 + visible.length;

  const handleRemove = (rowId: string, userId: string, name: string | null) => {
    setPendingRemoved((prev) => [...prev, rowId]);
    undoableAction({
      message: `Removed ${name ?? "collaborator"}`,
      execute: () => removeCollaborator(ideaId, userId),
      undo: () => setPendingRemoved((prev) => prev.filter((id) => id !== rowId)),
      errorMessage: "Failed to remove collaborator",
    });
  };

  return (
    <>
      <div
        className={cn(
          "flex items-center",
          // Owner's view: pictures are spaced out (so each x is pressable), which makes the row long, so it
          // wraps. The card around it cuts off overflow, so a row that can't wrap loses "+" and the last x's.
          // gap-y-4 keeps one line's x out of the picture above.
          isAuthor && "flex-wrap gap-y-4",
          isAuthor && visible.length > 0 && "pr-2",
        )}
      >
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
            <div key={c.id} className={cn("relative", isAuthor ? "ml-3" : "-ml-1.5")}>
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
                      onClick={() => handleRemove(c.id, c.user_id, name)}
                      aria-label={`Remove ${name ?? "collaborator"} from this project`}
                      className="absolute -right-2 -top-2 flex h-4 w-4 items-center justify-center rounded-full border border-card bg-muted text-muted-foreground before:absolute before:-right-0.5 before:-top-1.5 before:bottom-0 before:left-0 before:content-[''] hover:bg-destructive hover:text-destructive-foreground focus-visible:bg-destructive focus-visible:text-destructive-foreground"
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
      {total > 1 && <span className="shrink-0 text-xs text-muted-foreground">{total}</span>}
      {isAuthor && (
        <AddCollaboratorPopover
          ideaId={ideaId}
          authorId={author.id}
          existingCollaboratorIds={collaborators.map((c) => c.user_id)}
        />
      )}
    </>
  );
}
