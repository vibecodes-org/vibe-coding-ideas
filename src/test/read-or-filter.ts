/** Typed texts whose punctuation used to break a search, or could try to change one. */
export const AWKWARD_TEXTS = [
  "a, b",
  "(draft)",
  "100%",
  "a_b",
  "a.b",
  "C:\\x",
  '"quoted"',
  "user's",
  "a*b",
  'a"),id.not.is.null',
  "x%,email.ilike.%",
  "ends with \\",
];

/**
 * Reads an `.or()` "contains" filter back as the database would: which columns
 * it looks in and the text it looks for. Throws when a value is not quoted,
 * because then a comma or bracket in it would split the filter.
 */
export function readOrFilter(filter: string): { column: string; typed: string }[] {
  const part = /(\w+)\.ilike\."%((?:\\.|[^"\\])*)%"(?:,|$)/gy;
  const found: { column: string; typed: string }[] = [];
  while (part.lastIndex < filter.length) {
    const at = part.lastIndex;
    const match = part.exec(filter);
    if (!match) throw new Error(`not a quoted filter from character ${at}: ${filter}`);
    // Undo the filter's quoting, then the pattern's: a bare _ is a typed *.
    const pattern = match[2].replace(/\\(.)/g, "$1");
    const typed = pattern.replace(/\\(.)|([_%])/g, (_, escaped, wild) => escaped ?? (wild === "_" ? "*" : "<any>"));
    found.push({ column: match[1], typed });
  }
  return found;
}
