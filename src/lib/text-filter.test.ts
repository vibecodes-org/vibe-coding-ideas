import { describe, it, expect } from "vitest";
import { AWKWARD_TEXTS, readOrFilter } from "@/test/read-or-filter";
import { orContains } from "./text-filter";

describe("orContains", () => {
  describe.each([[["title"]], [["full_name", "email"]], [["name", "bio", "role"]]])("over %j", (columns) => {
    it.each(AWKWARD_TEXTS)("looks in every column for %j and nothing else", (typed) => {
      expect(readOrFilter(orContains(columns, typed))).toEqual(columns.map((column) => ({ column, typed })));
    });
  });

  it("spells out an ordinary and an awkward case in full", () => {
    expect(orContains(["full_name", "email"], "Sam B")).toBe('full_name.ilike."%Sam B%",email.ilike."%Sam B%"');
    expect(orContains(["title", "description"], 'a"),id.not.is.null')).toBe(
      String.raw`title.ilike."%a\"),id.not.is.null%",description.ilike."%a\"),id.not.is.null%"`
    );
  });
});
