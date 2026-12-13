import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";

const undoable = vi.fn();
vi.mock("@/lib/undo-toast", () => ({ undoableAction: (o: unknown) => undoable(o) }));
vi.mock("@/actions/collaborators", () => ({ removeCollaborator: vi.fn() }));
vi.mock("./add-collaborator-popover", () => ({
  AddCollaboratorPopover: (p: { existingCollaboratorIds: string[] }) => (
    <div data-testid="add" data-excluded={p.existingCollaboratorIds.join(",")} />
  ),
}));

import { TeamMembers } from "./team-members";

const author = { id: "owner", full_name: "Olive Owner", avatar_url: null };
const collabs = [
  { id: "c1", idea_id: "i", user_id: "u1", created_at: "", user: { id: "u1", full_name: "Ann Lee", avatar_url: null } },
  { id: "c2", idea_id: "i", user_id: "u2", created_at: "", user: { id: "u2", full_name: "Bob Ray", avatar_url: null } },
] as never;

function renderTeam(isAuthor: boolean) {
  return render(
    <TooltipProvider>
      <TeamMembers ideaId="i" author={author} collaborators={collabs} isAuthor={isAuthor} />
    </TooltipProvider>
  );
}

describe("TeamMembers", () => {
  beforeEach(() => undoable.mockClear());

  it("owner gets one remove button per collaborator, each named, none for the owner", () => {
    renderTeam(true);
    expect(screen.getByRole("button", { name: "Remove Ann Lee from this project" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Bob Ray from this project" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Remove Olive/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
  });

  it("non-owners see no remove buttons", () => {
    renderTeam(false);
    expect(screen.queryAllByRole("button", { name: /^Remove / })).toHaveLength(0);
  });

  // jsdom has no layout, so this only guards the class that stops the owner's longer row being cut off by the
  // card on phones; the real behaviour (every x, picture and "+" reachable at 320/375/1280px) was measured in Chromium.
  it("owner's picture row wraps (so + and the last x's are not cut off on phones); non-owner's does not", () => {
    const owner = renderTeam(true);
    expect(owner.container.querySelector("a")?.parentElement?.className).toContain("flex-wrap");
    owner.unmount();
    const other = renderTeam(false);
    expect(other.container.querySelector("a")?.parentElement?.className).not.toContain("flex-wrap");
  });

  it("hides the person and drops the count during the undo window, keeps them out of the + list, and restores on undo", () => {
    renderTeam(true);
    expect(screen.getByText("3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove Ann Lee from this project" }));
    const opts = undoable.mock.calls[0][0];
    expect(opts.message).toBe("Removed Ann Lee");
    expect(screen.queryByRole("button", { name: /Remove Ann Lee/ })).toBeNull();
    expect(screen.queryByText("Ann Lee", { selector: "a *" })).toBeNull();
    expect(screen.getByText("2")).toBeTruthy();
    // still excluded from "+": the row exists until the delayed delete runs
    expect(screen.getByTestId("add").getAttribute("data-excluded")).toBe("u1,u2");
    act(() => opts.undo());
    expect(screen.getByRole("button", { name: "Remove Ann Lee from this project" })).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByTestId("add").getAttribute("data-excluded")).toBe("u1,u2");
  });
});

describe("TeamMembers add back", () => {
  it("shows a person again when they are removed and then re-added as a new row", () => {
    const wrap = (list: never) => (
      <TooltipProvider>
        <TeamMembers ideaId="i" author={author} collaborators={list} isAuthor={true} />
      </TooltipProvider>
    );
    const { rerender } = render(wrap(collabs));
    fireEvent.click(screen.getByRole("button", { name: "Remove Ann Lee from this project" }));
    // removal succeeded: the page refreshes without Ann
    rerender(wrap([(collabs as unknown as unknown[])[1]] as never));
    expect(screen.queryByRole("button", { name: /Remove Ann Lee/ })).toBeNull();
    expect(screen.getByText("2")).toBeTruthy();
    // Ann is added back: a new row (new id) for the same user
    const back = { id: "c3", idea_id: "i", user_id: "u1", created_at: "", user: { id: "u1", full_name: "Ann Lee", avatar_url: null } };
    rerender(wrap([(collabs as unknown as unknown[])[1], back] as never));
    expect(screen.getByRole("button", { name: "Remove Ann Lee from this project" })).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByTestId("add").getAttribute("data-excluded")).toBe("u2,u1");
  });
});

describe("idea page", () => {
  it("renders the TeamMembers control (fails if the remove button is dropped again)", () => {
    const src = readFileSync(join(process.cwd(), "src/app/(main)/ideas/[id]/page.tsx"), "utf8");
    expect(src).toContain('from "@/components/ideas/team-members"');
    expect(src).toMatch(/<TeamMembers[\s\S]*?isAuthor=\{isAuthor\}/);
  });
});
