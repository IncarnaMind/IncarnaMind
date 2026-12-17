/**
 * Find in Document's washes, drawn as CSS Custom Highlights so the Document's nodes never change:
 * a Citation's marks, the selection and copying are left as they are (#1464). Each open Find bar
 * gives its matches under its own owner, and every owner's are drawn together.
 */
const FIND_ALL = "viewer-find";
const FIND_CURRENT = "viewer-find-current";

const shown = new Map<string, { all: readonly Range[]; current: Range | null }>();

// Ranges are added one at a time: spreading a one-letter query's 100,000 matches into a call
// overflows the stack.
function draw(): void {
  const highlights = globalThis.CSS?.highlights;
  if (!highlights) return;
  const all = new Highlight();
  const current = new Highlight();
  for (const entry of shown.values()) {
    for (const range of entry.all) all.add(range);
    if (entry.current) current.add(entry.current);
  }
  if (all.size > 0) highlights.set(FIND_ALL, all);
  else highlights.delete(FIND_ALL);
  if (current.size > 0) highlights.set(FIND_CURRENT, current);
  else highlights.delete(FIND_CURRENT);
}

/** Washes `all` of `owner`'s matches, `current` standing out. */
export function showFindHighlights(
  owner: string,
  all: readonly Range[],
  current: Range | null,
): void {
  shown.set(owner, { all, current });
  draw();
}

/** Takes `owner`'s washes away. */
export function clearFindHighlights(owner: string): void {
  if (!shown.delete(owner)) return;
  draw();
}
