import type { ReactNode } from "react";
import type { MessageKey } from "../../shared/i18n";
import { matchName, type NameMatch } from "./matcher";
import type { ObjectKind, ObjectRef, Translate } from "./objects";
import { refKey } from "./selectionModel";

/** An object as ⌘K finds it by name. */
export interface FoundObject {
  ref: ObjectRef;
  name: string;
  /** Alternate names matched by ⌘K without changing the row text (#576). */
  aliases?: readonly string[];
  /** What it is, and where: "Mind · Acme acquisition". */
  meta: string;
  icon(className: string): ReactNode;
}

/**
 * A kind of object ⌘K finds by name. Each kind registers itself, so a new one
 * is found without the palette changing. Kinds that share a group are ranked
 * together under its heading, in the order the first of them registered.
 */
export interface FindableKind {
  kind: ObjectKind;
  group: { id: string; title: MessageKey };
  /** Every object of the kind there is now. */
  objects(t: Translate): readonly FoundObject[];
  /** Calls `changed` whenever `objects` would give something else; returns how to stop. */
  subscribe(changed: () => void): () => void;
  open(ref: ObjectRef, how: { inTab: boolean }): void | Promise<unknown>;
}

const kinds: FindableKind[] = [];
let version = 0;
const listeners = new Set<() => void>();
const unsubscribes = new Map<FindableKind, () => void>();

function watch(kind: FindableKind) {
  unsubscribes.set(
    kind,
    kind.subscribe(() => {
      version++;
      for (const listener of listeners) listener();
    }),
  );
}

export const findable = {
  register(kind: FindableKind): () => void {
    if (kinds.some((each) => each.kind === kind.kind)) {
      throw new Error(`Two findable kinds are called ${kind.kind}.`);
    }
    kinds.push(kind);
    version++;
    if (listeners.size > 0) watch(kind);
    return () => {
      kinds.splice(kinds.indexOf(kind), 1);
      unsubscribes.get(kind)?.();
      unsubscribes.delete(kind);
      version++;
    };
  },

  all: (): readonly FindableKind[] => kinds,

  of: (kind: ObjectKind): FindableKind | undefined => kinds.find((each) => each.kind === kind),

  /** For `useSyncExternalStore`: tells `listener` when any kind's objects change. */
  subscribe(listener: () => void): () => void {
    if (listeners.size === 0) for (const kind of kinds) watch(kind);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0) return;
      for (const stop of unsubscribes.values()) stop();
      unsubscribes.clear();
    };
  },

  /** Changes whenever any kind's objects may have. */
  version: () => version,
};

function matchesEdge(longer: string, shorter: string): boolean {
  return longer.startsWith(shorter) || longer.endsWith(shorter);
}

/**
 * Whether async search results from `previousQuery` may stay shown while `nextQuery` loads:
 * yes while extending or trimming the same query from either edge (whole unspaced words such as
 * Chinese queries included) or by keeping a subset of its words, no after switching to an
 * unrelated one.
 */
export function keepsPreviousFound(previousQuery: string, nextQuery: string): boolean {
  const prev = previousQuery.trim().toLowerCase();
  const next = nextQuery.trim().toLowerCase();
  if (prev === "" || next === "") return false;
  if (matchesEdge(next, prev) || matchesEdge(prev, next)) return true;
  const prevWords = prev.split(/\s+/);
  const nextWords = next.split(/\s+/);
  return (
    nextWords.every((word) => prevWords.some((each) => matchesEdge(each, word))) ||
    prevWords.every((word) => nextWords.some((each) => matchesEdge(each, word)))
  );
}

/** Matches `words` against `name`, or against any alias without highlighting the shown name (#576). */
export function matchNameOrAlias(
  words: readonly string[],
  name: string,
  aliases?: readonly string[],
  allowTypo = true,
): { match: NameMatch; byName: boolean } | null {
  const byName = matchName(words, name);
  if (byName && (allowTypo || !byName.typo)) return { match: byName, byName: true };
  if (!aliases || aliases.length === 0) return null;
  let best: NameMatch | null = null;
  for (const alias of aliases) {
    const found = matchName(words, alias);
    if (!found || (!allowTypo && found.typo)) continue;
    if (!best || found.score > best.score) best = found;
  }
  return best ? { match: best, byName: false } : null;
}

/** Highest match score for `words` against `name` or any alias (#576). */
export function bestNameOrAliasScore(
  words: readonly string[],
  name: string,
  aliases?: readonly string[],
): number {
  let best = matchName(words, name)?.score ?? -Infinity;
  for (const alias of aliases ?? []) {
    const score = matchName(words, alias)?.score ?? -Infinity;
    if (score > best) best = score;
  }
  return best;
}

/** Filters and ranks named items by word-start then original order, matching aliases too (#576). */
export function rankByNameOrAlias<T extends { name: string; aliases?: readonly string[] }>(
  items: readonly T[],
  words: readonly string[],
): T[] {
  if (words.length === 0) return [...items];
  return items
    .flatMap((item, index) => {
      const hit = matchNameOrAlias(words, item.name, item.aliases, false);
      return hit ? [{ item, index, match: hit.match }] : [];
    })
    .sort((a, b) => Number(b.match.atWordStart) - Number(a.match.atWordStart) || a.index - b.index)
    .map(({ item }) => item);
}

/** The objects of each registered kind, read once for each change. */
export interface Findings {
  kinds: readonly { kind: FindableKind; objects: readonly FoundObject[] }[];
  /** An object's name, by `refKey`. */
  names: ReadonlyMap<string, string>;
}

export function findings(t: Translate): Findings {
  const listed = findable.all().map((kind) => ({ kind, objects: kind.objects(t) }));
  const names = new Map<string, string>();
  for (const { objects } of listed) {
    for (const object of objects) names.set(refKey(object.ref), object.name);
  }
  return { kinds: listed, names };
}

const ASYNC_KINDS = ["note", "passage", "annotation", "said"] as const;

/** Predicate for async palette item kinds whose results still belong to an earlier query. */
export function staleFound(
  text: string,
  results: readonly ({ query: string } | null)[],
): (item: { kind: string }) => boolean {
  return (item) => {
    const index = (ASYNC_KINDS as readonly string[]).indexOf(item.kind);
    const entry = index === -1 ? null : results[index];
    return entry !== undefined && entry !== null && entry.query !== text;
  };
}
