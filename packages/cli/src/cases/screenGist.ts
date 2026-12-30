// What a failed case shows of itself unless asked for everything: an agent reads it after every run, and pays for
// each line on every turn after. The whole of it stays in the run's cases.jsonl and the --json answer.
export const COMPACT = { errorLines: 8, screenLines: 20 };

/**
 * The lines of a screen listing a reader acts on first. Rows of a list (lines alike but for their numbers) show the
 * first two and how many more; then what has a testID or can be pressed or typed in comes before texts, in their order.
 */
export const screenGist = (listing: string): string[] => {
  const [header = '', ...rest] = listing.split('\n');
  const cover = rest[0]?.startsWith('! ') ? [rest.shift()!] : [];
  const cut = rest.at(-1)?.startsWith('… ') ? Number(/\d+/.exec(rest.pop()!)?.[0] ?? 0) : 0;
  const shapes = new Map<string, number>();
  const lines: string[] = [];
  const alike = new Map<string, number>();
  for (const l of rest) {
    const shape = l.replace(/\d+/g, '0');
    const n = (shapes.get(shape) ?? 0) + 1;
    shapes.set(shape, n);
    if (n <= 2) lines.push(l);
    else alike.set(shape, n - 2);
  }
  const named = (l: string) => / #\S/.test(l) || /^(\d+ )?(button|input|switch|link)\b/.test(l);
  const keep = new Set<number>();
  for (const pass of [named, () => true]) for (const [i, l] of lines.entries()) if (keep.size < COMPACT.screenLines && pass(l)) keep.add(i);
  const shown = lines.flatMap((l, i) => {
    if (!keep.has(i)) return [];
    const more = alike.get(l.replace(/\d+/g, '0'));
    // After the second row of a kind, the count of the rest.
    return more && lines.findLastIndex((x) => x.replace(/\d+/g, '0') === l.replace(/\d+/g, '0')) === i ? [l, `… ${more} more like it`] : [l];
  });
  const left = lines.length - keep.size + cut;
  return [header, ...cover, ...shown, ...(left > 0 ? [`… ${left} more (verbose shows the whole screen)`] : [])];
};
