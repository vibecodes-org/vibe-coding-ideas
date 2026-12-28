import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { HighlightMatch } from "./highlight-match";

const marked = (text: string, words: string[]) => {
  const { container } = render(<HighlightMatch text={text} words={words} />);
  expect(container.textContent).toBe(text);
  return Array.from(container.querySelectorAll("mark"), (m) => m.textContent);
};

describe("HighlightMatch", () => {
  it("marks the first place a word appears, ignoring capitals", () => {
    expect(marked("Login page login", ["LOGIN"])).toEqual(["Login"]);
  });

  it("marks every word, in the order they sit in the text", () => {
    expect(marked("Fix the search bar", ["bar", "fix"])).toEqual(["Fix", "bar"]);
  });

  it("joins words that overlap", () => {
    expect(marked("searching", ["sear", "arch", "zzz"])).toEqual(["search"]);
  });

  it("leaves text with no match alone", () => {
    expect(marked("Garden", ["xyz", ""])).toEqual([]);
  });
});
