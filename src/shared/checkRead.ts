/**
 * The Document ids a connected AI was handed or read through our Tools in that session up to
 * reporting check marks (`outside: true` with `providerId: null`), kept beside a Mind's Blocks
 * (`MIND_CHECK_READ_FIELD`) by `ClaimCheckAttributes.request` (#4050). Ids only (no hashes),
 * interned once per unique set across batches.
 */
import type * as Y from "yjs";
import { MIND_CHECK_READ_FIELD } from "../core/api";
import { isLibraryDocumentId } from "./libraryFacts";

const REQ_PREFIX = "req:";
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

/**
 * Records the Document ids a connected AI read or was handed up to `request` and drops entries for
 * requests no longer referenced by any live outside-reported mark in `liveRequests`.
 */
export function recordCheckRead(
  doc: Y.Doc,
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
      setKey = `${SET_PREFIX}${request}`;
      map.set(setKey, normalized);
    }
    map.set(`${REQ_PREFIX}${request}`, setKey);

    const usedSets = new Set<string>([setKey]);
    for (const key of [...map.keys()]) {
      if (!key.startsWith(REQ_PREFIX)) continue;
      const reqId = key.slice(REQ_PREFIX.length);
      if (reqId !== request && !liveRequests.has(reqId)) {
        map.delete(key);
        continue;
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

/**
 * The Document ids the reporting connected AI read or was handed up to `request`, or null when none
 * was recorded (an older mark, or a resumed session whose earlier reads are unknown).
 */
export function checkReadOf(doc: Y.Doc | null | undefined, request: string): string[] | null {
  if (!doc || request === "") return null;
  const map = readMapOf(doc);
  const target = map.get(`${REQ_PREFIX}${request}`);
  if (typeof target === "string") {
    return readStoredIds(map.get(target));
  }
  return readStoredIds(target);
}
