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

function recordEntry(
  doc: Y.Doc,
  prefix: typeof REQ_PREFIX | typeof REACH_PREFIX,
  request: string,
  documentIds: readonly string[],
  liveRequests: ReadonlySet<string>,
): void {
  if (request === "") return;
  const map = readMapOf(doc);
  const normalized = normalizeReadIds(documentIds);
  const serialized = JSON.stringify(normalized);
  doc.transact(() => {
    let setKey: string | null = null;
    for (const [key, value] of map.entries()) {
      if (!key.startsWith(SET_PREFIX)) continue;
      const stored = readStoredIds(value);
      if (stored !== null && JSON.stringify(stored) === serialized) {
        setKey = key;
        break;
      }
    }
    if (setKey === null) {
      setKey = `${SET_PREFIX}${prefix === REACH_PREFIX ? "r:" : ""}${request}`;
      map.set(setKey, normalized);
    }
    map.set(`${prefix}${request}`, setKey);

    const usedSets = new Set<string>([setKey]);
    for (const key of [...map.keys()]) {
      const isOwn = key.startsWith(prefix);
      const isOther = key.startsWith(prefix === REQ_PREFIX ? REACH_PREFIX : REQ_PREFIX);
      if (!isOwn && !isOther) continue;
      if (isOwn) {
        const reqId = key.slice(prefix.length);
        if (reqId !== request && !liveRequests.has(reqId)) {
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
  });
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
 * Records the Document ids a connected AI read or was handed up to `request` and drops `req:`
 * entries for requests no longer referenced by any live outside-reported mark in `liveRequests`.
 */
export function recordCheckRead(
  doc: Y.Doc,
  request: string,
  documentIds: readonly string[],
  liveRequests: ReadonlySet<string>,
): void {
  recordEntry(doc, REQ_PREFIX, request, documentIds, liveRequests);
}

/**
 * Records the Document ids a standing connection could reach when `request` landed marks and drops
 * `reach:` entries for requests no longer referenced by any live outside-reported mark (#4837).
 */
export function recordCheckReach(
  doc: Y.Doc,
  request: string,
  documentIds: readonly string[],
  liveRequests: ReadonlySet<string>,
): void {
  recordEntry(doc, REACH_PREFIX, request, documentIds, liveRequests);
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
