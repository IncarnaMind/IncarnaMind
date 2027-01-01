import * as Y from "yjs";
import { gridOf } from "./proposals";
import { layoutGrid } from "./tableRows";

type Grid = ReturnType<typeof gridOf>;
type DeleteSet = ReturnType<typeof Y.createDeleteSet>;

const xmlChildren = (el: Y.XmlElement) =>
  el.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);

/**
 * Moves full-width non-restored rows that Undo stranded inside a restored vertical merge
 * (`rowspan`) back outside the merge so restored merge rows keep their original order across
 * multi-step Undo and every row keeps the table's uniform width (#5192).
 */
export function alignRestoredMerges(
  table: Y.XmlElement,
  restored: ReadonlySet<Y.XmlElement>,
): void {
  const rows = xmlChildren(table);
  if (rows.length < 3) return;
  const grid = gridOf(table);
  if (!grid.some((row) => row.cells.some((cell) => (cell.rowspan ?? 1) > 1))) return;
  const { widths } = layoutGrid(grid);
  if (new Set(widths).size <= 1) return;
  const targetWidth = Math.max(
    ...grid.map((row) => row.cells.reduce((sum, cell) => sum + cell.span, 0)),
  );
  if (targetWidth <= 0) return;

  const active: { remaining: number; cols: number }[] = [];
  const deferred: number[] = [];
  const displaced = new Set<number>();
  const reordered: number[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] as Y.XmlElement;
    const rowGrid = grid[r] as Grid[number];
    const covered = active.reduce((sum, each) => sum + each.cols, 0);
    const own = rowGrid.cells.reduce((sum, cell) => sum + cell.span, 0);
    if (covered > 0 && !restored.has(row) && own === targetWidth) {
      deferred.push(r);
      displaced.add(r);
      continue;
    }
    reordered.push(r);
    for (let i = active.length - 1; i >= 0; i--) {
      const span = active[i] as { remaining: number; cols: number };
      if (--span.remaining <= 0) active.splice(i, 1);
    }
    for (const cell of rowGrid.cells) {
      if ((cell.rowspan ?? 1) > 1) {
        active.push({ remaining: (cell.rowspan ?? 1) - 1, cols: cell.span });
      }
    }
    if (active.length === 0 && deferred.length > 0) {
      reordered.push(...deferred);
      deferred.length = 0;
    }
  }
  if (deferred.length > 0) reordered.push(...deferred);
  if (displaced.size === 0 || reordered.every((idx, pos) => idx === pos)) return;
  const nextWidths = layoutGrid(reordered.map((idx) => grid[idx] as Grid[number])).widths;
  if (!nextWidths.every((w) => w === targetWidth)) return;

  // Move only the displaced rows so every non-displaced row keeps its Yjs item identity.
  // Clone before deleting: Yjs's `.clone()` on a deleted XmlElement produces an empty element.
  const clones = new Map<number, Y.XmlElement>();
  for (const idx of displaced) clones.set(idx, (rows[idx] as Y.XmlElement).clone());
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!displaced.has(i)) continue;
    const at = table.toArray().indexOf(rows[i] as Y.XmlElement);
    if (at >= 0) table.delete(at, 1);
  }
  for (let pos = 0; pos < reordered.length; pos++) {
    const idx = reordered[pos] as number;
    const cloned = clones.get(idx);
    if (!cloned) continue;
    const next = reordered.slice(pos + 1).find((each) => !displaced.has(each));
    const before = next === undefined ? -1 : table.toArray().indexOf(rows[next] as Y.XmlElement);
    table.insert(before >= 0 ? before : table.length, [cloned]);
  }
}

const isAliveOrJustDeleted = (item: Y.Item, justDeleted?: DeleteSet) =>
  !item.deleted || (justDeleted !== undefined && Y.isDeleted(justDeleted, item.id));

function textSignature(text: Y.XmlText, justDeleted?: DeleteSet): string {
  let out = "";
  for (let item = text._start; item !== null; item = item.right) {
    if (!isAliveOrJustDeleted(item, justDeleted)) continue;
    if (item.content instanceof Y.ContentString) out += item.content.str;
    else if (item.content instanceof Y.ContentEmbed) out += JSON.stringify(item.content.embed);
  }
  return out;
}

function rowSignature(el: Y.XmlElement, justDeleted?: DeleteSet): string {
  const parts: string[] = [el.nodeName];
  for (const key of [...el._map.keys()].sort()) {
    for (let item = el._map.get(key) ?? null; item !== null; item = item.left) {
      if (!isAliveOrJustDeleted(item, justDeleted)) continue;
      if (item.content instanceof Y.ContentAny) {
        parts.push(`${key}=${JSON.stringify(item.content.arr[item.content.arr.length - 1])}`);
      }
      break;
    }
  }
  for (let item = el._start; item !== null; item = item.right) {
    if (!isAliveOrJustDeleted(item, justDeleted)) continue;
    if (item.content instanceof Y.ContentType) {
      const child = item.content.type;
      if (child instanceof Y.XmlElement) parts.push(rowSignature(child, justDeleted));
      else if (child instanceof Y.XmlText) parts.push(textSignature(child, justDeleted));
    }
  }
  return `(${parts.join("|")})`;
}

function collectTextOwned(
  el: Y.XmlElement,
  justDeleted: DeleteSet,
  stepInsertions: DeleteSet,
  out: boolean[],
): void {
  for (let item = el._start; item !== null; item = item.right) {
    if (!isAliveOrJustDeleted(item, justDeleted) || !(item.content instanceof Y.ContentType))
      continue;
    const child = item.content.type;
    if (child instanceof Y.XmlElement) {
      collectTextOwned(child, justDeleted, stepInsertions, out);
    } else if (child instanceof Y.XmlText) {
      let owned = true;
      for (let t = child._start; t !== null; t = t.right) {
        if (!isAliveOrJustDeleted(t, justDeleted) || !t.countable) continue;
        if (!Y.isDeleted(stepInsertions, t.id)) {
          owned = false;
          break;
        }
      }
      out.push(owned);
    }
  }
}

function collectTypeItems(
  type: Y.XmlElement | Y.XmlText,
  ds: DeleteSet,
  textOwned: readonly boolean[],
  cursor: { at: number },
): void {
  const add = (item: Y.Item) => {
    const list = ds.clients.get(item.id.client) ?? [];
    list.push({ clock: item.id.clock, len: item.length });
    ds.clients.set(item.id.client, list);
  };
  if (type instanceof Y.XmlText) {
    const owned = textOwned[cursor.at++] ?? true;
    if (!owned) return;
    if (type._item) add(type._item);
    for (let item = type._start; item !== null; item = item.right) add(item);
    return;
  }
  if (type._item) add(type._item);
  for (const item of type._map.values()) {
    for (let at: Y.Item | null = item; at !== null; at = at.left) add(at);
  }
  for (let item = type._start; item !== null; item = item.right) {
    add(item);
    if (
      item.content instanceof Y.ContentType &&
      (item.content.type instanceof Y.XmlElement || item.content.type instanceof Y.XmlText)
    ) {
      collectTypeItems(item.content.type, ds, textOwned, cursor);
    }
  }
}

/**
 * Keeps an `UndoManager` (including `core.undoAgentChange` across synced windows) tracking any
 * table row relocated in one transaction by `alignRestoredMerges` (deleted and re-inserted as an
 * identical clone in the same table).
 */
export function trackRelocatedRows(manager: Y.UndoManager): () => void {
  const onAfter = (tr: Y.Transaction) => {
    if (tr.origin === manager) return;
    if (manager.undoStack.length === 0 && manager.redoStack.length === 0) return;
    for (const [target, keys] of tr.changed) {
      if (!(target instanceof Y.XmlElement) || target.nodeName !== "table" || !keys.has(null))
        continue;
      const deleted: { item: Y.Item; row: Y.XmlElement }[] = [];
      const inserted: Y.XmlElement[] = [];
      for (let item = target._start; item !== null; item = item.right) {
        if (!(item.content instanceof Y.ContentType)) continue;
        const el = item.content.type;
        if (!(el instanceof Y.XmlElement) || el.nodeName !== "tableRow") continue;
        const before = tr.beforeState.get(item.id.client) ?? 0;
        if (item.deleted && item.id.clock < before && Y.isDeleted(tr.deleteSet, item.id)) {
          deleted.push({ item, row: el });
        } else if (!item.deleted && item.id.clock >= before) {
          inserted.push(el);
        }
      }
      if (deleted.length === 0 || inserted.length === 0) continue;
      const insertedSigs = inserted.map((row) => ({ row, sig: rowSignature(row), matched: false }));
      for (const { item, row } of deleted) {
        const stacks = [manager.undoStack, manager.redoStack].flatMap((stack) =>
          stack.filter((step) => Y.isDeleted(step.insertions, item.id)),
        );
        if (stacks.length === 0) continue;
        const sig = rowSignature(row, tr.deleteSet);
        const match = insertedSigs.find((each) => !each.matched && each.sig === sig);
        if (!match) continue;
        match.matched = true;
        for (const step of stacks) {
          const textOwned: boolean[] = [];
          collectTextOwned(row, tr.deleteSet, step.insertions, textOwned);
          const added = Y.createDeleteSet();
          collectTypeItems(match.row, added, textOwned, { at: 0 });
          if (added.clients.size > 0) {
            step.insertions = Y.mergeDeleteSets([step.insertions, added]);
          }
        }
      }
    }
  };
  manager.doc.on("afterTransaction", onAfter);
  return () => manager.doc.off("afterTransaction", onAfter);
}
