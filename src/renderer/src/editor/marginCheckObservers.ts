import { isLiveTableResizeMutation } from "./tableResizeDom";

/**
 * Whether a change to the editor's DOM may move marks: not one to a node removed since, or an
 * attribute set to the value it already had.
 */
export function mayMoveMarks(record: MutationRecord): boolean {
  const { target } = record;
  if (!target.isConnected) return false;
  return (
    record.type !== "attributes" ||
    (!isLiveTableResizeMutation(record) &&
      record.oldValue !== (target as Element).getAttribute(record.attributeName ?? ""))
  );
}

/** Whether `node` sits inside one of the already-touched targets below `root`. */
export function isTouchedDescendant(
  root: HTMLElement,
  touched: ReadonlyMap<HTMLElement, unknown>,
  node: Node,
): boolean {
  if (touched.size === 0) return false;
  let cur: HTMLElement | null = node instanceof HTMLElement ? node : node.parentElement;
  while (cur && cur !== root) {
    if (touched.has(cur)) return true;
    cur = cur.parentElement;
  }
  return false;
}

/** Whether a root `class` change only toggled ProseMirror's focus/selection classes. */
export function nonLayoutRootClassChange(root: HTMLElement, record: MutationRecord): boolean {
  if (record.target !== root || record.type !== "attributes" || record.attributeName !== "class") {
    return false;
  }
  const before = new Set((record.oldValue ?? "").split(/\s+/).filter(Boolean));
  const after = new Set((root.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));
  for (const cls of new Set([...before, ...after])) {
    if (before.has(cls) === after.has(cls)) continue;
    if (cls !== "ProseMirror-focused" && cls !== "ProseMirror-hideselection") return false;
  }
  return true;
}
