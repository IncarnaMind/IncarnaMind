/**
 * Collects every Document id and content hash referenced anywhere in a Mind's Yjs document so
 * `saveCheckRecord` only loads the Documents this Note touches, never the whole Library (#4411).
 */
import * as Y from "yjs";
import { MIND_CHECK_READ_FIELD } from "../api";

export interface DocumentRefs {
  ids: string[];
  hashes: string[];
}

const ID_ARRAY_KEYS = new Set([
  "documentIds",
  "readDocuments",
  "readBeyondEvidence",
  "excluded",
  "verdictDocuments",
  "read",
]);

function collectFromValue(
  value: unknown,
  ids: Set<string>,
  hashes: Set<string>,
  collectStringsAsIds: boolean,
  depth: number,
): void {
  if (depth > 14 || value === null || value === undefined) return;
  if (typeof value === "string") {
    if (collectStringsAsIds && value !== "") ids.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectFromValue(item, ids, hashes, collectStringsAsIds, depth + 1);
    }
    return;
  }
  if (typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const hasCandidateShape =
    typeof record.id === "string" &&
    record.id !== "" &&
    (typeof record.name === "string" || typeof record.documentName === "string");
  if (hasCandidateShape) ids.add(record.id as string);
  for (const [key, entry] of Object.entries(record)) {
    if (entry === null || entry === undefined) continue;
    if (key === "documentId" && typeof entry === "string" && entry !== "") {
      ids.add(entry);
    } else if (key === "contentHash" && typeof entry === "string" && entry !== "") {
      hashes.add(entry);
    } else if (ID_ARRAY_KEYS.has(key)) {
      collectFromValue(entry, ids, hashes, true, depth + 1);
    } else if (typeof entry === "object") {
      collectFromValue(entry, ids, hashes, false, depth + 1);
    }
  }
}

function walkXml(
  parent: Y.XmlFragment | Y.XmlElement,
  ids: Set<string>,
  hashes: Set<string>,
): void {
  if (parent instanceof Y.XmlElement) {
    collectFromValue(parent.getAttributes(), ids, hashes, false, 0);
  }
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlElement) {
      walkXml(child, ids, hashes);
    } else if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as { attributes?: Record<string, unknown> }[]) {
        if (op.attributes) collectFromValue(op.attributes, ids, hashes, false, 0);
      }
    }
  }
}

export function collectDocumentRefs(fragment: Y.XmlFragment): DocumentRefs {
  const ids = new Set<string>();
  const hashes = new Set<string>();
  walkXml(fragment, ids, hashes);
  const doc = fragment.doc;
  if (doc) {
    for (const [field, shared] of doc.share) {
      if (shared instanceof Y.Map) {
        const readField = field === MIND_CHECK_READ_FIELD;
        for (const value of shared.values()) {
          collectFromValue(value, ids, hashes, readField, 0);
        }
      } else if (shared instanceof Y.Array) {
        collectFromValue(shared.toJSON(), ids, hashes, false, 0);
      }
    }
  }
  return { ids: [...ids], hashes: [...hashes] };
}
