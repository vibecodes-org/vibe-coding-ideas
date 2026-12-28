/** The text with the first place each typed word appears picked out. */
export function HighlightMatch({ text, words }: { text: string; words: string[] }) {
  const lower = text.toLowerCase();
  const ranges = words
    .map((word) => {
      const start = word ? lower.indexOf(word.toLowerCase()) : -1;
      return [start, start + word.length] as const;
    })
    .filter(([start]) => start !== -1)
    .sort((a, b) => a[0] - b[0]);

  const parts: React.ReactNode[] = [];
  let done = 0;
  for (let i = 0; i < ranges.length; i++) {
    const [start] = ranges[i];
    let [, end] = ranges[i];
    // Words that overlap or touch become one mark.
    while (i + 1 < ranges.length && ranges[i + 1][0] <= end) end = Math.max(end, ranges[++i][1]);
    parts.push(
      text.slice(done, start),
      <mark key={start} className="rounded-sm bg-violet-500/25 text-foreground">
        {text.slice(start, end)}
      </mark>
    );
    done = end;
  }
  return (
    <>
      {parts}
      {text.slice(done)}
    </>
  );
}
