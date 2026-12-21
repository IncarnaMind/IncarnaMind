/**
 * Collects every Document id and content hash referenced anywhere in a Mind's Yjs document so
 * `saveCheckRecord` only loads the Documents this Note touches, never the whole Library (#4411).
 * Returns `null` if any part cannot be read for certain, signalling the caller to fall back to
 * loading every Document.
 */
import * as Y from "yjs";
import {
  MIND_BLOCK_TIMES_FIELD,
  MIND_CHECK_READ_FIELD,
  MIND_CHECK_UNREAD_FIELD,
  MIND_COMMENTS_FIELD,
  MIND_CONTENT_FIELD,
  MIND_FIGURE_RUNS_FIELD,
  MIND_GIVEN_ORIGINS_FIELD,
  MIND_ORIGINS_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_REPLACED_ORIGINS_FIELD,
  MIND_REVISIONS_FIELD,
  MIND_SETTINGS_FIELD,
  MIND_SIGN_OFFS_FIELD,
  MIND_TEXT_ORIGINS_FIELD,
  MIND_WORD_FIELD,
  MIND_WORD_LOOK_FIELD,
  MIND_WORD_SOURCES_FIELD,
  MIND_WRITER_FIELD,
} from "../api";

export interface DocumentRefs {
  ids: string[];
  hashes: string[];
}

const KNOWN_MAP_FIELDS = new Set<string>([
  MIND_SETTINGS_FIELD,
  MIND_FIGURE_RUNS_FIELD,
  MIND_SIGN_OFFS_FIELD,
  MIND_COMMENTS_FIELD,
  MIND_ORIGINS_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_REVISIONS_FIELD,
  MIND_REPLACED_ORIGINS_FIELD,
  MIND_GIVEN_ORIGINS_FIELD,
  MIND_WRITER_FIELD,
  MIND_TEXT_ORIGINS_FIELD,
  MIND_BLOCK_TIMES_FIELD,
  MIND_CHECK_UNREAD_FIELD,
  MIND_CHECK_READ_FIELD,
  MIND_WORD_FIELD,
  MIND_WORD_SOURCES_FIELD,
  MIND_WORD_LOOK_FIELD,
]);

const ID_KEYS = new Set(["documentId", "detailDocumentId"]);

const ID_ARRAY_KEYS = new Set([
  "documentIds",
  "readDocuments",
  "readBeyondEvidence",
  "excluded",
  "verdictDocuments",
  "read",
]);

function walkDelta(
  text: Y.XmlText | Y.Text,
  ids: Set<string>,
  hashes: Set<string>,
  depth: number,
): boolean {
  for (const op of text.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]) {
    if (op.insert !== undefined && typeof op.insert !== "string") {
      if (!collectFromValue(op.insert, ids, hashes, false, depth + 1)) return false;
    }
    if (op.attributes) {
      if (!collectFromValue(op.attributes, ids, hashes, false, depth + 1)) return false;
    }
  }
  return true;
}

function walkXml(
  parent: Y.XmlFragment | Y.XmlElement,
  ids: Set<string>,
  hashes: Set<string>,
  depth = 0,
): boolean {
  if (depth > 32) return false;
  if (parent instanceof Y.XmlElement) {
    if (!collectFromValue(parent.getAttributes(), ids, hashes, false, 0)) return false;
  }
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlElement) {
      if (!walkXml(child, ids, hashes, depth + 1)) return false;
    } else if (child instanceof Y.XmlText) {
      if (!walkDelta(child, ids, hashes, 0)) return false;
    } else {
      return false;
    }
  }
  return true;
}

function collectFromString(
  value: string,
  ids: Set<string>,
  hashes: Set<string>,
  collectStringsAsIds: boolean,
  depth: number,
): boolean {
  if (collectStringsAsIds && value !== "") ids.add(value);
  const trimmed = value.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return true;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === "object") {
      return collectFromValue(parsed, ids, hashes, false, depth + 1);
    }
    return true;
  } catch {
    return (
      !trimmed.includes("documentId") &&
      !trimmed.includes("detailDocumentId") &&
      !trimmed.includes("contentHash")
    );
  }
}

function collectFromValue(
  value: unknown,
  ids: Set<string>,
  hashes: Set<string>,
  collectStringsAsIds: boolean,
  depth: number,
): boolean {
  if (depth > 14) return false;
  if (value === null || value === undefined) return true;
  if (typeof value === "string") {
    return collectFromString(value, ids, hashes, collectStringsAsIds, depth);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!collectFromValue(item, ids, hashes, collectStringsAsIds, depth + 1)) return false;
    }
    return true;
  }
  if (typeof value !== "object") return true;
  if (value instanceof Y.Map) {
    for (const entry of value.values()) {
      if (!collectFromValue(entry, ids, hashes, collectStringsAsIds, depth + 1)) return false;
    }
    return true;
  }
  if (value instanceof Y.Array) {
    for (const item of value.toArray()) {
      if (!collectFromValue(item, ids, hashes, collectStringsAsIds, depth + 1)) return false;
    }
    return true;
  }
  if (value instanceof Y.XmlFragment || value instanceof Y.XmlElement) {
    return walkXml(value, ids, hashes, depth + 1);
  }
  if (value instanceof Y.XmlText || value instanceof Y.Text) {
    return walkDelta(value, ids, hashes, depth + 1);
  }
  if (value instanceof Y.AbstractType) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const hasCandidateShape =
    typeof record.id === "string" &&
    record.id !== "" &&
    (typeof record.name === "string" || typeof record.documentName === "string");
  if (hasCandidateShape) ids.add(record.id as string);
  for (const [key, entry] of Object.entries(record)) {
    if (entry === null || entry === undefined) continue;
    if (ID_KEYS.has(key) && typeof entry === "string" && entry !== "") {
      ids.add(entry);
    } else if (key === "contentHash" && typeof entry === "string" && entry !== "") {
      hashes.add(entry);
    } else if (ID_ARRAY_KEYS.has(key)) {
      if (!collectFromValue(entry, ids, hashes, true, depth + 1)) return false;
    } else if (typeof entry === "string") {
      if (!collectFromString(entry, ids, hashes, false, depth + 1)) return false;
    } else if (typeof entry === "object") {
      if (!collectFromValue(entry, ids, hashes, false, depth + 1)) return false;
    }
  }
  return true;
}

export function collectDocumentRefs(fragment: Y.XmlFragment): DocumentRefs | null {
  const ids = new Set<string>();
  const hashes = new Set<string>();
  if (!walkXml(fragment, ids, hashes)) return null;
  const doc = fragment.doc;
  if (doc) {
    for (const field of [...doc.share.keys()]) {
      if (field === MIND_CONTENT_FIELD) continue;
      const shared = doc.share.get(field);
      if (!shared || (shared as unknown) === fragment) continue;
      if (shared instanceof Y.Array) {
        if (!collectFromValue(shared, ids, hashes, false, 0)) return null;
        continue;
      }
      if (shared instanceof Y.XmlFragment || shared instanceof Y.XmlElement) {
        if (!walkXml(shared, ids, hashes)) return null;
        continue;
      }
      if (shared instanceof Y.XmlText || shared instanceof Y.Text) {
        if (!walkDelta(shared, ids, hashes, 0)) return null;
        continue;
      }
      if (shared instanceof Y.Map || KNOWN_MAP_FIELDS.has(field)) {
        // A cold Note decoded from SQLite leaves shared roots as AbstractType until a typed accessor runs.
        const map = shared instanceof Y.Map ? shared : doc.getMap(field);
        const readField = field === MIND_CHECK_READ_FIELD;
        for (const value of map.values()) {
          if (readField && typeof value === "string" && value.startsWith("set:")) continue;
          if (!collectFromValue(value, ids, hashes, readField, 0)) return null;
        }
        continue;
      }
      return null;
    }
  }
  return { ids: [...ids], hashes: [...hashes] };
}
