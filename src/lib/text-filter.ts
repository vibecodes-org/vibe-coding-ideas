// "Contains this text" filters that read what was typed as plain text.
// Imports nothing: the website and the MCP server both use it.

/**
 * A "contains this" pattern that reads the word as plain text. The database
 * treats `*` as "anything" whatever we do, so it becomes "any one character".
 */
export function likePattern(word: string): string {
  return `%${word.replace(/[\\%_]/g, (m) => `\\${m}`).replace(/\*/g, "_")}%`;
}

/** Filter for `.or()`: the text is in at least one of the columns. */
export function orContains(columns: string[], text: string): string {
  // Quoted, so commas and brackets in the text stay part of the text.
  const value = `"${likePattern(text).replace(/[\\"]/g, (m) => `\\${m}`)}"`;
  return columns.map((column) => `${column}.ilike.${value}`).join(",");
}
