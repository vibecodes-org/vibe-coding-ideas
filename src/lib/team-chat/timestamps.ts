/**
 * Database times carry microseconds ("2026-12-15T21:11:15.470512+00:00") but a JavaScript Date
 * keeps milliseconds only, so two different stored times can compare as equal after parsing.
 * This keeps all six fractional digits so a read time and a message time compare exactly.
 */
export function timestampMicros(value: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return NaN;
  const frac = /\.(\d+)/.exec(value)?.[1] ?? "";
  const micros = Number(frac.padEnd(6, "0").slice(0, 6));
  // Whole seconds from the parsed time, then the exact fraction from the text.
  return Math.floor(ms / 1000) * 1_000_000 + micros;
}

/** True when `a` is at or after `b`, to the microsecond. */
export function isAtOrAfter(a: string, b: string): boolean {
  return timestampMicros(a) >= timestampMicros(b);
}
