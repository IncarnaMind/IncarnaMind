/** How alike two paragraphs are, 0 to 1, by the words they begin and end with in common. */
function likeness(was: string, now: string): number {
  if (was === now) return was === "" ? 0.5 : 1;
  const shorter = Math.min(was.length, now.length);
  let begins = 0;
  while (begins < shorter && was[begins] === now[begins]) begins += 1;
  let ends = 0;
  while (ends < shorter - begins && was[was.length - 1 - ends] === now[now.length - 1 - ends]) {
    ends += 1;
  }
  return (0.9 * (begins + ends)) / Math.max(was.length, now.length);
}

/** Two paragraphs with nothing in common are still one rewritten, rather than one gone and one new. */
const REWRITTEN = 0.01;

/**
 * Which paragraph each new one was, or null for one added: in their order, the likeliest whole, so
 * a line added or taken out leaves the others their own looks.
 */
export function pairedParagraphs(
  was: readonly string[],
  now: readonly string[],
): (number | null)[] {
  const best = Array.from({ length: was.length + 1 }, () =>
    new Array<number>(now.length + 1).fill(0),
  );
  const score = (old: number, own: number) => best[old]?.[own] ?? 0;
  const pair = (old: number, own: number) =>
    score(old + 1, own + 1) + REWRITTEN + likeness(was[old] ?? "", now[own] ?? "");
  for (let old = was.length - 1; old >= 0; old -= 1) {
    const row = best[old] ?? [];
    for (let own = now.length - 1; own >= 0; own -= 1) {
      row[own] = Math.max(pair(old, own), score(old + 1, own), score(old, own + 1));
    }
  }
  const pairs: (number | null)[] = [];
  let old = 0;
  for (let own = 0; own < now.length; own += 1) {
    while (old < was.length && score(old, own) > Math.max(pair(old, own), score(old, own + 1))) {
      old += 1;
    }
    if (old < was.length && score(old, own) === pair(old, own)) {
      pairs.push(old);
      old += 1;
    } else pairs.push(null);
  }
  return pairs;
}
