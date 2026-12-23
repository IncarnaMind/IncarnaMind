import * as Y from "yjs";
import { perBlock, perElement, perNote } from "../../../shared/memo";
import type { Verification } from "../../../shared/verification";
import {
  type ResolvedWorkbookBasis,
  resolveBases,
  resolveBasesWithActiveSkips,
  type WorkbookBases,
} from "../../../shared/workbookTable";
import { perNoteAsCut } from "./earlierCuts";

const NO_RECORD = {};
const BASIS_CACHE_SIZE = 4;

/** Canonical string signature for a skip set; empty string for the common empty set. */
export function skippedSignature(skipped: ReadonlySet<string>): string {
  if (skipped.size === 0) return "";
  return JSON.stringify([...skipped].sort());
}

function createBoundedBasisStore() {
  const bySkipped = new Map<string, ResolvedWorkbookBasis>();
  const byActive = new Map<string, ResolvedWorkbookBasis>();
  const getOrPut = (
    map: Map<string, ResolvedWorkbookBasis>,
    key: string,
    compute: () => ResolvedWorkbookBasis,
  ): ResolvedWorkbookBasis => {
    const hit = map.get(key);
    if (hit) return hit;
    const value = compute();
    map.set(key, value);
    if (map.size > BASIS_CACHE_SIZE) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    return value;
  };
  return {
    resolve: (bases: WorkbookBases, skipped: ReadonlySet<string>) =>
      getOrPut(bySkipped, skippedSignature(skipped), () => resolveBases(bases, skipped)),
    resolveActive: (bases: WorkbookBases, activeSkippedItems: ReadonlySet<string>) =>
      getOrPut(byActive, skippedSignature(activeSkippedItems), () =>
        resolveBasesWithActiveSkips(bases, activeSkippedItems),
      ),
  };
}

/** Bounded cache of resolved per-cell workbook bases for one `(blocks, verification)` (#4094, #4232). */
export function createWorkbookBasisCache(basesOf: () => WorkbookBases) {
  const store = createBoundedBasisStore();
  return {
    resolve: (skipped: ReadonlySet<string>): ResolvedWorkbookBasis =>
      store.resolve(basesOf(), skipped),
    resolveActive: (activeSkippedItems: ReadonlySet<string>): ResolvedWorkbookBasis =>
      store.resolveActive(basesOf(), activeSkippedItems),
  };
}

/**
 * Bounded per-`NoteRead` cache for `resolveBases` and `resolveBasesWithActiveSkips` (#4232).
 * Lives on the `NoteRead` object so any non-check edit invalidates it together with `noteReadOf`.
 */
export function createBasisCache(basesOf: () => WorkbookBases | undefined) {
  const store = createBoundedBasisStore();
  return {
    resolve(skipped: ReadonlySet<string>): ResolvedWorkbookBasis | undefined {
      const bases = basesOf();
      return bases ? store.resolve(bases, skipped) : undefined;
    },
    resolveActive(activeSkippedItems: ReadonlySet<string>): ResolvedWorkbookBasis | undefined {
      const bases = basesOf();
      return bases ? store.resolveActive(bases, activeSkippedItems) : undefined;
    },
  };
}

/** Memoizes a read of a Note's sentences keyed by boolean mode (e.g. `headings`) across check-only transactions (#4094). */
export function cachedPerNoteByFlag<T>(
  compute: (blocks: Y.XmlFragment, flag: boolean) => T,
): (blocks: Y.XmlFragment, flag?: boolean) => T {
  const perDoc = perNoteAsCut((_blocks) => new Map<boolean, T>());
  return (blocks, flag = false) => {
    const known = perDoc(blocks);
    const hit = known.get(flag);
    if (hit !== undefined) return hit;
    const value = compute(blocks, flag);
    known.set(flag, value);
    return value;
  };
}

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
