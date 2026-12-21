/**
 * Document ids a connected AI read or could reach when reporting check marks (`outside: true` with
 * `providerId: null`), kept beside a Mind's Blocks (`MIND_CHECK_READ_FIELD`) by
 * `ClaimCheckAttributes.request` (#4050, #4837). Ids only (no hashes), interned once per unique set
 * across batches and shared between `req:` (reads) and `reach:` (standing-connection reach).
 */
import type * as Y from "yjs";
import { MIND_CHECK_READ_FIELD } from "../core/api";
import { isLibraryDocumentId } from "./libraryFacts";

const REQ_PREFIX = "req:";
const REACH_PREFIX = "reach:";
const SET_PREFIX = "set:";

const readMapOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap(MIND_CHECK_READ_FIELD);

function normalizeReadIds(ids: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const id of ids) {
    if (typeof id !== "string" || id === "" || isLibraryDocumentId(id)) continue;
    unique.add(id);
  }
  return [...unique].sort();
}

function readStoredIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const parsed: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry === "") return null;
    if (!isLibraryDocumentId(entry)) parsed.push(entry);
  }
  return parsed;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function pruneMap(
  map: Y.Map<unknown>,
  liveRequests: ReadonlySet<string>,
  prefix?: typeof REQ_PREFIX | typeof REACH_PREFIX,
  keepRequest?: string,
): void {
  const usedSets = new Set<string>();
  for (const key of [...map.keys()]) {
    const isReq = key.startsWith(REQ_PREFIX);
    const isReach = key.startsWith(REACH_PREFIX);
    if (!isReq && !isReach) continue;
    const keyPrefix = isReq ? REQ_PREFIX : REACH_PREFIX;
    if (prefix === undefined || keyPrefix === prefix) {
      const reqId = key.slice(keyPrefix.length);
      if (reqId !== keepRequest && !liveRequests.has(reqId)) {
        map.delete(key);
        continue;
      }
    }
    const target = map.get(key);
    if (typeof target === "string") usedSets.add(target);
  }
  for (const key of [...map.keys()]) {
    if (key.startsWith(SET_PREFIX) && !usedSets.has(key)) {
      map.delete(key);
    }
  }
}

function recordEntry(
  doc: Y.Doc,
  prefix: typeof REQ_PREFIX | typeof REACH_PREFIX,
  request: string,
  documentIds: readonly string[],
  liveRequests?: ReadonlySet<string>,
): boolean {
  if (request === "") return false;
  const map = readMapOf(doc);
  const normalized = normalizeReadIds(documentIds);
  let setCount = 0;
  doc.transact(() => {
    let setKey: string | null = null;
    for (const [key, value] of map.entries()) {
      if (!key.startsWith(SET_PREFIX)) continue;
      setCount += 1;
      if (setKey === null) {
        const stored = readStoredIds(value);
        if (stored !== null && sameIds(stored, normalized)) {
          setKey = key;
        }
      }
    }
    if (setKey === null) {
      setKey = `${SET_PREFIX}${prefix === REACH_PREFIX ? "r:" : ""}${request}`;
      map.set(setKey, normalized);
      setCount += 1;
    }
    map.set(`${prefix}${request}`, setKey);
    if (liveRequests !== undefined) {
      pruneMap(map, liveRequests, prefix, request);
    }
  });
  return liveRequests === undefined && setCount > 1;
}

function readEntry(
  doc: Y.Doc | null | undefined,
  prefix: typeof REQ_PREFIX | typeof REACH_PREFIX,
  request: string,
): string[] | null {
  if (!doc || request === "") return null;
  const map = readMapOf(doc);
  const target = map.get(`${prefix}${request}`);
  if (typeof target === "string") {
    return readStoredIds(map.get(target));
  }
  return readStoredIds(target);
}

/**
 * Records the Document ids a connected AI read or was handed up to `request`. When `liveRequests`
 * is provided, drops `req:` entries for requests not in `liveRequests` while preserving sets still
 * used by `reach:`. Returns true when pruning was deferred and multiple interned sets exist.
 */
export function recordCheckRead(
  doc: Y.Doc,
  request: string,
  documentIds: readonly string[],
  liveRequests?: ReadonlySet<string>,
): boolean {
  return recordEntry(doc, REQ_PREFIX, request, documentIds, liveRequests);
}

/**
 * Records the Document ids a standing connection could reach when `request` landed marks (#4837).
 * When `liveRequests` is provided, drops `reach:` entries for requests not in `liveRequests` while
 * preserving sets still used by `req:`. Returns true when pruning was deferred and multiple
 * interned sets exist.
 */
export function recordCheckReach(
  doc: Y.Doc,
  request: string,
  documentIds: readonly string[],
  liveRequests?: ReadonlySet<string>,
): boolean {
  return recordEntry(doc, REACH_PREFIX, request, documentIds, liveRequests);
}

/**
 * Whether `MIND_CHECK_READ_FIELD` holds any `req:` or `reach:` entry not in `liveRequests` that
 * `pruneCheckRead` would remove.
 */
export function hasStaleCheckRead(doc: Y.Doc, liveRequests: ReadonlySet<string>): boolean {
  const map = readMapOf(doc);
  for (const key of map.keys()) {
    if (key.startsWith(REQ_PREFIX) && !liveRequests.has(key.slice(REQ_PREFIX.length))) return true;
    if (key.startsWith(REACH_PREFIX) && !liveRequests.has(key.slice(REACH_PREFIX.length)))
      return true;
  }
  return false;
}

/** Drops stale `req:` and `reach:` entries not in `liveRequests` and any unreferenced `set:` entries. */
export function pruneCheckRead(doc: Y.Doc, liveRequests: ReadonlySet<string>): void {
  const map = readMapOf(doc);
  doc.transact(() => {
    pruneMap(map, liveRequests);
  });
}

/**
 * The Document ids the reporting connected AI read or was handed up to `request`, or null when none
 * was recorded (an older mark, a standing connection, or a resumed session with unknown reads).
 */
export function checkReadOf(doc: Y.Doc | null | undefined, request: string): string[] | null {
  return readEntry(doc, REQ_PREFIX, request);
}

/**
 * The Document ids a standing connection could reach when `request` landed marks, or null when none
 * was recorded or its interned set is missing (#4837).
 */
export function checkReachOf(doc: Y.Doc | null | undefined, request: string): string[] | null {
  return readEntry(doc, REACH_PREFIX, request);
}
