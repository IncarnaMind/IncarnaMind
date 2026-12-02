/**
 * The Document versions a connected AI could reach when it reported check marks (`outside: true`
 * with `providerId: null`), kept beside a Mind's Blocks (`MIND_CHECK_REACH_FIELD`) by
 * `ClaimCheckAttributes.request` (#4050). Identical reach sets across batches are interned once.
 */
import type * as Y from "yjs";
import { type CheckedVersion, MIND_CHECK_REACH_FIELD } from "../core/api";
import { isRecord } from "../core/errors";
import { isLibraryDocumentId } from "./libraryFacts";

const REQ_PREFIX = "req:";
const SET_PREFIX = "set:";

const reachMapOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap(MIND_CHECK_REACH_FIELD);

function normalizeReach(versions: readonly CheckedVersion[]): CheckedVersion[] {
  const byId = new Map<string, string>();
  for (const version of versions) {
    if (typeof version.documentId !== "string" || version.documentId === "") continue;
    if (isLibraryDocumentId(version.documentId)) continue;
    const hash = typeof version.contentHash === "string" ? version.contentHash : "";
    const existing = byId.get(version.documentId);
    if (existing === undefined || (existing === "" && hash !== "")) {
      byId.set(version.documentId, hash);
    }
  }
  return [...byId.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([documentId, contentHash]) => ({ documentId, contentHash }));
}

function readStoredReach(value: unknown): CheckedVersion[] | null {
  if (!Array.isArray(value)) return null;
  const parsed: CheckedVersion[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.documentId !== "string" ||
      entry.documentId === "" ||
      typeof entry.contentHash !== "string"
    ) {
      return null;
    }
    if (!isLibraryDocumentId(entry.documentId)) {
      parsed.push({ documentId: entry.documentId, contentHash: entry.contentHash });
    }
  }
  return parsed;
}

/**
 * Records the Document versions a connected AI could reach for `request` and drops entries for
 * requests no longer referenced by any live outside-reported mark in `liveRequests`.
 */
export function recordCheckReach(
  doc: Y.Doc,
  request: string,
  reach: readonly CheckedVersion[],
  liveRequests: ReadonlySet<string>,
): void {
  if (request === "") return;
  const map = reachMapOf(doc);
  const normalized = normalizeReach(reach);
  const serialized = JSON.stringify(normalized);
  doc.transact(() => {
    let setKey: string | null = null;
    for (const [key, value] of map.entries()) {
      if (!key.startsWith(SET_PREFIX)) continue;
      const stored = readStoredReach(value);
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
 * The Document versions the reporting connected AI could reach for `request`, or null when none
 * was recorded (e.g. a mark written by an earlier version before reach was tracked).
 */
export function checkReachOf(
  doc: Y.Doc | null | undefined,
  request: string,
): CheckedVersion[] | null {
  if (!doc || request === "") return null;
  const map = reachMapOf(doc);
  const target = map.get(`${REQ_PREFIX}${request}`);
  if (typeof target === "string") {
    return readStoredReach(map.get(target));
  }
  return readStoredReach(target);
}
