/** The shown tab without its name: its icon, its ✕ and their padding. */
export function chromeOf(tab: HTMLElement): number {
  const name = tab.querySelector<HTMLElement>(
    '[data-testid="tab-title"], [data-testid="tab-rename"]',
  );
  return tab.offsetWidth - (name?.offsetWidth ?? 0);
}

/**
 * The box a tab's name's letters fill: the title's own text, cut to the part its span shows. A
 * short name leaves its span empty to the right, and a long one is cut by it; measuring the span
 * would count that empty room as name, and a slice of it would show no letters. A rename field,
 * or a name with no text, is its own box.
 */
function nameBoxOf(tab: HTMLElement): { left: number; right: number } | null {
  const span = tab.querySelector<HTMLElement>(
    '[data-testid="tab-title"], [data-testid="tab-rename"]',
  );
  if (!span) return null;
  const box = span.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(span);
  const text = range.getBoundingClientRect();
  if (text.width === 0 && text.height === 0) return { left: box.left, right: box.right };
  const left = Math.max(box.left, text.left);
  const right = Math.min(box.right, text.right);
  return right >= left ? { left, right } : { left: box.left, right: box.right };
}

/** Measures each tab slot and its title box in `list`'s scroll coordinate space. */
export function measureStripTabs(list: HTMLElement, tabs: readonly HTMLElement[]) {
  const box = list.getBoundingClientRect();
  const offset = list.scrollLeft - box.left;
  return tabs.map((tab) => {
    const at = tab.getBoundingClientRect();
    const name = nameBoxOf(tab) ?? at;
    return {
      left: at.left + offset,
      right: at.right + offset,
      name: { left: name.left + offset, right: name.right + offset },
    };
  });
}
