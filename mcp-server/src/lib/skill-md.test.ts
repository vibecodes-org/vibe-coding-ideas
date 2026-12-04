import { describe, it, expect } from "vitest";
import { parseSkillMd, inferRole } from "./skill-md";

const BOT_ID = "00000000-0000-4000-a000-000000000042";

describe("parseSkillMd metadata extraction", () => {
  it("reads role/source/source_id from a nested metadata block", () => {
    const parsed = parseSkillMd(
      [
        "---",
        "name: probe",
        "description: A probe agent",
        "metadata:",
        "  source: vibecodes",
        `  source_id: ${BOT_ID}`,
        "  role: QA Engineer",
        "---",
        "",
        "Body text.",
      ].join("\n")
    );

    expect(parsed.metadata.source).toBe("vibecodes");
    expect(parsed.metadata.source_id).toBe(BOT_ID);
    expect(parsed.metadata.role).toBe("QA Engineer");
    expect(parsed.body).toBe("Body text.");
  });

  it("falls back to top-level role/source/source_id when there is no metadata block", () => {
    const parsed = parseSkillMd(
      [
        "---",
        "name: probe",
        "description: A probe agent",
        "role: Test Probe",
        "source: vibecodes",
        `source_id: ${BOT_ID}`,
        "---",
        "",
        "Body text.",
      ].join("\n")
    );

    expect(parsed.metadata.source).toBe("vibecodes");
    expect(parsed.metadata.source_id).toBe(BOT_ID);
    expect(parsed.metadata.role).toBe("Test Probe");
    // Declared role must win over description-based inference.
    expect(inferRole(parsed)).toBe("Test Probe");
  });

  it("prefers the nested metadata block over top-level keys on conflict", () => {
    const parsed = parseSkillMd(
      [
        "---",
        "name: probe",
        "description: A probe agent",
        "role: Top Level Role",
        "source: external",
        "metadata:",
        "  role: Nested Role",
        "  source: vibecodes",
        "---",
        "",
        "Body.",
      ].join("\n")
    );

    expect(parsed.metadata.role).toBe("Nested Role");
    expect(parsed.metadata.source).toBe("vibecodes");
  });

  it("parses top-level tags from a JSON array or comma-separated string", () => {
    const fromArray = parseSkillMd(
      ['---', 'name: a', 'description: d', 'tags: ["one","two"]', '---', 'B'].join("\n")
    );
    expect(fromArray.metadata.tags).toEqual(["one", "two"]);

    const fromString = parseSkillMd(
      ["---", "name: a", "description: d", "tags: one, two", "---", "B"].join("\n")
    );
    expect(fromString.metadata.tags).toEqual(["one", "two"]);
  });
});

describe("parseSkillMd tool settings (task 472d5672)", () => {
  it("exposes the raw top-level tools and disallowedTools lines", () => {
    const parsed = parseSkillMd("---\nname: lens\ndescription: d\ntools: Read, Grep\ndisallowedTools: Edit, Write\n---\nBody.");
    expect(parsed.tools).toBe("Read, Grep");
    expect(parsed.disallowedTools).toBe("Edit, Write");
  });

  it("leaves them undefined when the file doesn't say", () => {
    const parsed = parseSkillMd("---\nname: lens\ndescription: d\n---\nBody.");
    expect(parsed.tools).toBeUndefined();
    expect(parsed.disallowedTools).toBeUndefined();
  });

  it("keeps metadata.tool_access among the metadata keys", () => {
    const parsed = parseSkillMd("---\nname: lens\ndescription: d\nmetadata:\n  tool_access: read_only\n---\nBody.");
    expect(parsed.metadata.tool_access).toBe("read_only");
  });
});

describe("agent file role and block descriptions (card 8c87fd5f)", () => {
  it("takes the role from the name when the description starts 'Use this agent'", () => {
    const parsed = parseSkillMd(
      "---\nname: code-reviewer\ndescription: Use this agent when you need to review code.\ntools: Read, Grep\n---\nBody."
    );
    expect(inferRole(parsed)).toBe("Code Reviewer");
  });

  it("still takes 'QA Engineer agent — ...' as QA Engineer", () => {
    const parsed = parseSkillMd(
      "---\nname: qa\ndescription: QA Engineer agent — tests things\ntools: Read\n---\nBody."
    );
    expect(inferRole(parsed)).toBe("QA Engineer");
  });

  it("gives null for a SKILL.md with no tools and no role pattern", () => {
    const parsed = parseSkillMd("---\nname: pdf\ndescription: Use this agent when handling PDFs\n---\nBody.");
    expect(inferRole(parsed)).toBeNull();
  });

  it("ignores a very long match before the word agent", () => {
    const parsed = parseSkillMd(
      `---\nname: big-helper\ndescription: ${"word ".repeat(12)}agent for things\ntools: Read\n---\nBody.`
    );
    expect(inferRole(parsed)).toBe("Big Helper");
  });

  it("reads a folded description block in full", () => {
    const parsed = parseSkillMd(
      "---\nname: arm\ndescription: >\n  First line\n  second line.\ntools: Read\n---\nBody."
    );
    expect(parsed.description).toBe("First line second line.");
    expect(parsed.tools).toBe("Read");
  });

  it("reads a literal description block with its line breaks", () => {
    const parsed = parseSkillMd("---\nname: arm\ndescription: |-\n  One\n  Two\n---\nBody.");
    expect(parsed.description).toBe("One\nTwo");
  });
});
