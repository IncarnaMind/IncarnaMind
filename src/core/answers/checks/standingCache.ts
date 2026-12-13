import * as Y from "yjs";
import { perBlock, perElement, perNote } from "../../../shared/memo";
import type { Verification } from "../../../shared/verification";

const NO_RECORD = {};

/**
 * Memoizes a read of `(blocks, verification)` across check-only transactions via `perNote`,
 * keyed by `verification` identity so synthetic or updated verification records never collide (#4232).
 */
export function cachedPerVerification<T>(
  compute: (blocks: Y.XmlFragment, verification: Verification) => T,
): (blocks: Y.XmlFragment, verification: Verification) => T {
  const perDoc = perNote((_blocks) => new WeakMap<Verification, { value: T }>());
  return (blocks, verification) => {
    const known = perDoc(blocks);
    const hit = known.get(verification);
    if (hit) return hit.value;
    const value = compute(blocks, verification);
    known.set(verification, { value });
    return value;
  };
}

/**
 * Memoizes a read of `(element, record)` via `perElement`, so marking cells in a few rows of a
 * large table invalidates only those rows and reuses every other row (#4232).
 */
export function cachedPerElementAndRecord<R extends object, T>(
  compute: (element: Y.XmlElement, record: R | null) => T,
): (element: Y.XmlElement, record: R | null) => T {
  const perEl = perElement((_el: Y.XmlElement) => new WeakMap<object, { value: T }>());
  return (element, record) => {
    const known = perEl(element);
    const key = record ?? NO_RECORD;
    const hit = known.get(key);
    if (hit) return hit.value;
    const value = compute(element, record);
    known.set(key, { value });
    return value;
  };
}

/**
 * Memoizes a read of a top-level Block keyed by a derived record (such as `perCellWorkbookCells`)
 * via `perBlock` so a record update invalidates it without touching any Block (#3506, #4232).
 */
export function cachedPerBlockAndRecord<R extends object, T>(
  recordOf: (doc: Y.Doc | null) => R | null,
  compute: (block: Y.XmlElement, record: R | null) => T,
): (block: Y.XmlElement) => T {
  const perTop = perBlock((_block: Y.XmlElement) => new WeakMap<object, { value: T }>());
  return (block) => {
    const record = recordOf(block.doc);
    const known = perTop(block);
    const key = record ?? NO_RECORD;
    const hit = known.get(key);
    if (hit) return hit.value;
    const value = compute(block, record);
    known.set(key, { value });
    return value;
  };
}

/**
 * Memoizes a read of a top-level Block keyed by a derived record, caching each `table` row
 * independently via `perElement` so marking cells in a few rows reuses every other row (#4232).
 */
export function cachedPerBlockByRow<R extends object, T>(
  recordOf: (doc: Y.Doc | null) => R | null,
  computeSubtree: (root: Y.XmlElement, record: R | null) => readonly T[],
  keyOf: (item: T) => string,
  onBlockMiss?: () => void,
): (block: Y.XmlElement) => readonly T[] {
  const byRow = cachedPerElementAndRecord(computeSubtree);
  return cachedPerBlockAndRecord(recordOf, (block, record) => {
    onBlockMiss?.();
    if (block.nodeName !== "table") return computeSubtree(block, record);
    const found = new Map<string, T>();
    for (const row of block.toArray()) {
      if (!(row instanceof Y.XmlElement)) continue;
      for (const item of byRow(row, record)) {
        const key = keyOf(item);
        if (!found.has(key)) found.set(key, item);
      }
    }
    return [...found.values()];
  });
}
