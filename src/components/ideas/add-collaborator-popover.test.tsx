import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fakeSupabase } from "@/test/fake-supabase";
import { AWKWARD_TEXTS, readOrFilter } from "@/test/read-or-filter";

const SAM = { id: "sam", full_name: "Sam Brown", avatar_url: null, email: "sam@example.test", is_bot: false };
const db = fakeSupabase({ tables: { users: () => ({ data: [SAM] }) } });
vi.mock("@/lib/supabase/client", () => ({ createClient: () => db.client }));
vi.mock("@/actions/collaborators", () => ({ addCollaborator: vi.fn() }));

import { AddCollaboratorPopover } from "./add-collaborator-popover";

const NONE: string[] = [];

/** What the box looks for in the database once `text` has been typed. */
async function searchFor(text: string) {
  render(<AddCollaboratorPopover ideaId="i1" authorId="owner" existingCollaboratorIds={NONE} />);
  fireEvent.click(screen.getByRole("button", { name: "Add collaborator" }));
  fireEvent.change(screen.getByPlaceholderText("Search by name or email..."), { target: { value: text } });
  await act(() => vi.advanceTimersByTimeAsync(300));
  const or = db.calls.at(-1)!.filters.find(([name]) => name === "or")![1] as string;
  return readOrFilter(or);
}

const both = (typed: string) => [
  { column: "full_name", typed },
  { column: "email", typed },
];

describe("add someone to an idea: the people search", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    db.calls.length = 0;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it.each(["a, (b", "sam@exa", ...AWKWARD_TEXTS])("searches for %j as plain text and lists who it finds", async (typed) => {
    expect(await searchFor(typed)).toEqual(both(typed));
    expect(screen.getByText("Sam Brown")).toBeTruthy();
  });

  it.each(["@sam", "  @sam  "])("reads %j as the name without its @", async (typed) => {
    expect(await searchFor(typed)).toEqual(both("sam"));
  });
});
