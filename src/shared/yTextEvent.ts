/**
 * Read-only inspection of a Yjs `Y.YTextEvent`.
 *
 * Never read `event.delta` or `event.changes` on a `Y.YTextEvent`: Yjs's `YTextEvent.delta`
 * getter opens a nested `origin = null` transaction that deletes redundant `ContentFormat` items,
 * mutating the Note while merely observing it and stripping formatting on Undo.
 */
import * as Y from "yjs";

export interface TextMarkChange {
  readonly key: string;
  readonly value: unknown;
}

export interface TextEventChanges {
  readonly textAdded: boolean;
  readonly textRemoved: boolean;
  readonly embedAdded: boolean;
  readonly embedRemoved: boolean;
  readonly setMarks: readonly TextMarkChange[];
  readonly clearedMarks: ReadonlySet<string>;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  for (const key of aKeys) {
    if (!Object.hasOwn(bObj, key) || !sameValue(aObj[key], bObj[key])) return false;
  }
  return true;
}

/**
 * Whether `event` added or removed text or embeds (as opposed to only changing inline marks).
 * Reads the target's item list directly without invoking `event.delta` or mutating the document.
 */
export function textEventChangedContent(event: Y.YTextEvent): boolean {
  for (let item = event.target._start; item !== null; item = item.right) {
    if (item.content instanceof Y.ContentFormat) continue;
    if (event.adds(item) !== event.deletes(item)) return true;
  }
  return false;
}

/**
 * Summarises what `event` changed — text or embeds added/removed, and inline marks set or cleared
 * — by walking `event.target._start` read-only without calling `event.delta` or `event.changes`.
 */
export function readYTextEvent(event: Y.YTextEvent): TextEventChanges {
  let textAdded = false;
  let textRemoved = false;
  let embedAdded = false;
  let embedRemoved = false;
  const setMarks: TextMarkChange[] = [];
  const clearedMarks = new Set<string>();

  let prev: Map<string, unknown> | null = null;
  let curr: Map<string, unknown> | null = null;
  let dirtyKeys: Set<string> | null = null;

  const updateMap = (map: Map<string, unknown>, key: string, value: unknown) => {
    if (value == null) map.delete(key);
    else map.set(key, value);
  };

  const recordDivergence = () => {
    if (!dirtyKeys || dirtyKeys.size === 0) return;
    for (const key of dirtyKeys) {
      const before = prev?.get(key) ?? null;
      const after = curr?.get(key) ?? null;
      if (sameValue(before, after)) continue;
      if (after == null) clearedMarks.add(key);
      else setMarks.push({ key, value: after });
    }
    dirtyKeys.clear();
  };

  for (let item = event.target._start; item !== null; item = item.right) {
    const added = event.adds(item);
    const deleted = event.deletes(item);
    if (item.content instanceof Y.ContentFormat) {
      if (added && deleted) continue;
      const { key, value } = item.content;
      if (added) {
        curr ??= new Map();
        dirtyKeys ??= new Set();
        updateMap(curr, key, value);
        dirtyKeys.add(key);
      } else if (deleted) {
        prev ??= new Map();
        dirtyKeys ??= new Set();
        updateMap(prev, key, value);
        dirtyKeys.add(key);
      } else if (!item.deleted) {
        prev ??= new Map();
        curr ??= new Map();
        dirtyKeys ??= new Set();
        updateMap(prev, key, value);
        updateMap(curr, key, value);
        dirtyKeys.add(key);
      }
      continue;
    }
    if (item.deleted && !deleted) continue;
    if (added && deleted) continue;
    if (added) {
      if (item.content instanceof Y.ContentString) textAdded = true;
      else embedAdded = true;
      if (curr && curr.size > 0) {
        for (const [key, value] of curr) {
          if (value != null && !sameValue(prev?.get(key) ?? null, value)) {
            setMarks.push({ key, value });
          }
        }
      }
    } else if (deleted) {
      if (item.content instanceof Y.ContentString) textRemoved = true;
      else embedRemoved = true;
    } else {
      recordDivergence();
    }
  }

  return { textAdded, textRemoved, embedAdded, embedRemoved, setMarks, clearedMarks };
}
