/**
 * Groups rebuilt list item entries into contiguous `bulletList` / `orderedList` / `taskList`
 * `NodeJSON` runs, preserving explicit start numbers and `continues: true` on split ordered runs.
 */
import type { NodeJSON } from "../../shared/blockJson";
import type { ListType } from "./listKindChanges";

const CONTINUES_ATTRIBUTE = "continues";

export interface BuiltEntry {
  readonly targetList: ListType;
  readonly untouched: boolean;
  readonly writtenNumber?: number;
  readonly items: readonly NodeJSON[];
}

export function groupListEntries(
  entries: readonly BuiltEntry[],
  origType: ListType,
  origAttrs: Record<string, unknown>,
): NodeJSON[] {
  const groups: NodeJSON[] = [];
  let seenOrdered = false;
  let currentType: ListType | null = null;
  let currentAttrs: Record<string, unknown> = {};
  let currentItems: NodeJSON[] = [];
  let expectedNum = 1;

  const flush = () => {
    if (!currentType || currentItems.length === 0) return;
    if (currentType === "orderedList") seenOrdered = true;
    groups.push({
      type: currentType,
      ...(Object.keys(currentAttrs).length > 0 ? { attrs: currentAttrs } : {}),
      content: currentItems,
    });
    currentType = null;
    currentAttrs = {};
    currentItems = [];
  };

  for (const entry of entries) {
    const num = entry.writtenNumber;
    const explicitJump =
      currentType === "orderedList" &&
      entry.targetList === "orderedList" &&
      !entry.untouched &&
      num !== undefined &&
      num > 1 &&
      num !== expectedNum;
    if (currentType !== entry.targetList || explicitJump) {
      flush();
      currentType = entry.targetList;
      if (entry.targetList === "orderedList") {
        if (origType === "orderedList" && (entry.untouched || num === undefined)) {
          const base = { ...origAttrs };
          if (seenOrdered) {
            base[CONTINUES_ATTRIBUTE] = true;
            delete base.start;
          }
          currentAttrs = base;
          expectedNum = (Number(base.start) || 1) + entry.items.length;
        } else {
          const base = origType === "orderedList" ? { ...origAttrs } : {};
          delete base[CONTINUES_ATTRIBUTE];
          const start = num && num > 1 ? num : 1;
          if (start !== 1) base.start = start;
          else delete base.start;
          currentAttrs = base;
          expectedNum = start + entry.items.length;
        }
      } else {
        currentAttrs = {};
      }
      currentItems = [...entry.items];
    } else {
      currentItems.push(...entry.items);
      if (currentType === "orderedList") expectedNum += entry.items.length;
    }
  }
  flush();
  return groups;
}
