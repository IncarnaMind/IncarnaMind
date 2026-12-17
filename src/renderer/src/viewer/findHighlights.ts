/**
 * Find in Document's washes, drawn as CSS Custom Highlights so the Document's nodes never change:
 * a Citation's marks, the selection and copying are left as they are (#1464). Each open Find bar
 * gives its matches under its own owner, and every owner's are drawn together.
 */
const FIND_ALL = "viewer-find";
const FIND_CURRENT = "viewer-find-current";

const shown = new Map<string, { all: readonly Range[]; current: Range | null }>();

function draw(): void {
  const highlights = globalThis.CSS?.highlights;
  if (!highlights) return;
  const all: Range[] = [];
  const current: Range[] = [];
  for (const entry of shown.values()) {
    all.push(...entry.all);
    if (entry.current) current.push(entry.current);
  }
  if (all.length > 0) highlights.set(FIND_ALL, new Highlight(...all));
  else highlights.delete(FIND_ALL);
  if (current.length > 0) highlights.set(FIND_CURRENT, new Highlight(...current));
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
