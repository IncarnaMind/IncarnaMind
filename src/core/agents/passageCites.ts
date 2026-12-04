/**
 * Pairing-scoped sentence Citation handles for one-call writing (#3753, #4040): when an agent
 * passes `cited: true` to `search` or `read_passages`, every complete sentence of a Passage
 * receives a short, random, pairing-scoped handle (`[cite:k3x9a2.2]`). Handles are persisted per
 * pairing in `agent_passage_handles` (bounded to the newest `MAX_ENTRIES_PER_PAIRING` live rows)
 * so handles from earlier sessions survive restarts while their Passage's content hash and text
 * hash still match. Keeping the random 2-character per-run prefix makes cross-restart collision
 * checks one small indexed prefix scan per pairing instead of loading every historical handle.
 */
import { targetHash } from "../../shared/proposals";
import type { Database } from "../storage";
import { CITE_ALPHABET, isEditDistanceOne, randomCiteCode } from "./citations";

const RUN_PREFIX_LENGTH = 2;
const PASSAGE_CODE_LENGTH = 4;
const PASSAGE_CODE_SPACE = CITE_ALPHABET.length ** PASSAGE_CODE_LENGTH;
const PASSAGE_CODE_STRIDE = 681_493;
/** Room for a Folder read whole in parts with handles, and the reads around it (#3970). */
export const MAX_ENTRIES_PER_PAIRING = 4_000;
const MAX_SENTENCE_CHARS = 1_000;

function randomMask(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return (buf[0] ?? 0) & (PASSAGE_CODE_SPACE - 1);
}

function encodePassageCode(value: number): string {
  let n = value & (PASSAGE_CODE_SPACE - 1);
  let code = "";
  for (let i = 0; i < PASSAGE_CODE_LENGTH; i++) {
    code = (CITE_ALPHABET[n & 31] ?? "a") + code;
    n >>>= 5;
  }
  return code;
}

const HAS_WORD_CHAR = /\p{L}|\p{N}/u;
const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

export interface PassageSentenceSpan {
  /** 1-based sentence index within the full Passage text. */
  index: number;
  start: number;
  end: number;
  text: string;
}

/**
 * Where a Passage is in its Document: a version stored since gives the Passage there another id,
 * as each word said in a Meeting being recorded does, its sentences still where they were (#3970).
 */
export interface PassagePlace {
  documentId: string;
  position: number;
  /**
   * A Transcript's: what all its text before the Passage came to, so a later version's Passage at
   * this place is taken for it only while every word before it still stands.
   */
  before?: string;
}

export interface PassageCiteEntry {
  handle: string;
  pairingId: string;
  passageId: string;
  contentHash: string;
  textHash: string;
  spans: readonly PassageSentenceSpan[];
  place?: PassagePlace;
}

export interface PassageCiteLookup {
  passageId: string;
  contentHash: string;
  textHash: string;
  quote: string;
  /** The Passage's sentences up to and including the one looked up. */
  leading: readonly string[];
  place?: PassagePlace;
}

export interface PassageTextSnapshot {
  passageId?: string;
  contentHash: string;
  text: string;
}

export type PassageCiteResolve =
  | { status: "unknown" }
  | {
      status: "changed";
      passageId: string;
      contentHash: string;
      textHash: string;
      place?: PassagePlace;
    }
  | ({ status: "ok" } & PassageCiteLookup);

export interface PassageHandleInfo {
  handle: string;
  passageId: string;
  contentHash: string;
  textHash: string;
  sentenceCount: number;
  place?: PassagePlace;
}

export interface NearSentenceRef {
  handle: string;
  index: number;
}

export interface PassageCiteStorage {
  db: Database;
  now: () => string;
  newId: () => string;
}

/**
 * Splits `fullText` line-by-line into trimmed non-empty sentence spans with exact character
 * offsets. Shared between sentence Citation indexing and `sentencesOf` in `access.ts`.
 */
export function sentenceSpansOf(
  fullText: string,
  options?: { maxChars?: number; requireWord?: boolean },
): PassageSentenceSpan[] {
  const maxChars = options?.maxChars ?? Number.POSITIVE_INFINITY;
  const requireWord = options?.requireWord ?? false;
  const spans: PassageSentenceSpan[] = [];
  let lineStart = 0;
  while (lineStart < fullText.length) {
    const nl = fullText.indexOf("\n", lineStart);
    const lineEnd = nl === -1 ? fullText.length : nl;
    const line = fullText.slice(lineStart, lineEnd);
    if (line.trim() !== "") {
      for (const { segment, index: segOffset } of sentenceSegmenter.segment(line)) {
        const leading = segment.length - segment.trimStart().length;
        const trimmed = segment.trim();
        if (
          trimmed.length === 0 ||
          trimmed.length > maxChars ||
          (requireWord && !HAS_WORD_CHAR.test(trimmed))
        ) {
          continue;
        }
        const start = lineStart + segOffset + leading;
        const end = start + trimmed.length;
        spans.push({ index: spans.length + 1, start, end, text: trimmed });
      }
    }
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  return spans;
}

/** The sentences of a Passage that get a handle, numbered as its handles number them. */
export function citeSpansOf(fullText: string): PassageSentenceSpan[] {
  return sentenceSpansOf(fullText, { maxChars: MAX_SENTENCE_CHARS, requireWord: true });
}

/**
 * Hashes both the Passage text and its sentence-cut offsets so an app or ICU update that changes
 * how a Passage is split into sentences invalidates older handles instead of shifting sentence N
 * onto a different sentence (#4040).
 */
export function passageTextHash(
  fullText: string,
  spans: readonly Pick<PassageSentenceSpan, "start" | "end">[],
): string {
  const cuts = spans.map((span) => `${span.start}:${span.end}`).join(",");
  return targetHash(`${fullText}\u0000${cuts}`);
}

/** A sentence's handle as an agent puts it after a claim. */
export function sentenceTag(handle: string, index: number): string {
  return `[cite:${handle}.${index}]`;
}

/** As long as every handle, for weighing a result before its Passages get theirs. */
export const HANDLE_STAND_IN = "0".repeat(RUN_PREFIX_LENGTH + PASSAGE_CODE_LENGTH);

/**
 * Renders `fullText.slice(windowStart, windowEnd)` with `[cite:<handle>.<n>] ` prefixed before
 * every sentence span lying completely inside `[windowStart, windowEnd]`.
 */
export function formatCitedWindow(
  fullText: string,
  windowStart: number,
  windowEnd: number,
  entry: Pick<PassageCiteEntry, "handle" | "spans">,
  ellipsis = false,
): string {
  const start = Math.max(0, windowStart);
  const end = Math.min(fullText.length, windowEnd);
  let out = "";
  let cursor = start;
  for (const span of entry.spans) {
    if (span.end <= start) continue;
    if (span.start >= end) break;
    if (span.start < start || span.end > end) continue;
    out += fullText.slice(cursor, span.start);
    out += `[cite:${entry.handle}.${span.index}] `;
    cursor = span.start;
  }
  out += fullText.slice(cursor, end);
  if (!ellipsis || (start === 0 && end === fullText.length)) return out;
  return `${start > 0 ? "…" : ""}${out.trim()}${end < fullText.length ? "…" : ""}`;
}

/**
 * Prefixes each matched sentence inside a Transcript's `timedText` with its `[cite:<handle>.<n>] `
 * handle, placing the first handle before the line's `[time speaker] ` mark and any later sentence
 * handles at their sentence boundary within the turn.
 */
export function formatCitedTimedText(
  timedText: string,
  entry: Pick<PassageCiteEntry, "handle" | "spans">,
): string {
  const lines = timedText.split("\n");
  let nextSpan = 0;
  return lines
    .map((line) => {
      const prefix = /^(?:…)?(?:\[[^\]]+\]\s+)+/.exec(line)?.[0] ?? "";
      const body = line.slice(prefix.length);
      if (!body.trim()) return line;
      let cursor = 0;
      let out = "";
      let taggedFirst = false;
      for (let i = nextSpan; i < entry.spans.length; i++) {
        const span = entry.spans[i];
        if (!span) continue;
        const at = body.indexOf(span.text, cursor);
        if (at === -1) {
          if (taggedFirst) break;
          continue;
        }
        if (!taggedFirst && body.slice(0, at).trim() === "") {
          out = `[cite:${entry.handle}.${span.index}] ${prefix}${body.slice(0, at + span.text.length)}`;
          taggedFirst = true;
        } else {
          if (!taggedFirst) {
            out = prefix + body.slice(0, at);
            taggedFirst = true;
          } else {
            out += body.slice(cursor, at);
          }
          out += `[cite:${entry.handle}.${span.index}] ${span.text}`;
        }
        cursor = at + span.text.length;
        nextSpan = i + 1;
      }
      return taggedFirst ? out + body.slice(cursor) : line;
    })
    .join("\n");
}

interface HandleRow {
  handle: string;
  passage_id: string;
  content_hash: string;
  text_hash: string;
  document_id: string | null;
  position: number | bigint | null;
  transcript_before: string | null;
  updated_at: string;
  last_used: number | bigint;
}

interface StoredEntry {
  handle: string;
  pairingId: string;
  passageId: string;
  contentHash: string;
  textHash: string;
  spans: readonly PassageSentenceSpan[] | null;
  place?: PassagePlace;
  updatedAt: string;
  lastUsed: number;
}

interface PairingStore {
  byKey: Map<string, StoredEntry>;
  byHandle: Map<string, StoredEntry>;
  taken: Set<string>;
  takenLoaded: boolean;
  hydrated: boolean;
  mask: number;
  seq: number;
  nextUse: number;
}

const pendingKey = (pairingId: string, handle: string) => `${pairingId}\u0000${handle}`;

/**
 * Per-pairing bounded LRU registry of sentence Citation handles (#3753, #4040). When `storage` is
 * given, handles persist in `agent_passage_handles`, hydrated lazily per pairing and written in
 * one transaction per `flush()` call.
 */
export function createPassageCiteRegistry(options?: {
  maxPerPairing?: number;
  runPrefix?: string;
  storage?: PassageCiteStorage;
}) {
  const maxPerPairing = Math.max(1, options?.maxPerPairing ?? MAX_ENTRIES_PER_PAIRING);
  const runPrefix = options?.runPrefix ?? randomCiteCode(RUN_PREFIX_LENGTH);
  const storage = options?.storage;
  const perPairing = new Map<string, PairingStore>();

  const pendingInserts = new Map<string, StoredEntry>();
  const pendingTouches = new Map<
    string,
    { pairingId: string; handle: string; at: string; lastUsed: number }
  >();
  const pendingDeletes = new Map<string, { pairingId: string; handle: string; at: string }>();

  const now = (): string => storage?.now() ?? "";

  const pruneTombstones = (pairingId: string): void => {
    if (!storage) return;
    storage.db.run(
      `DELETE FROM agent_passage_handles
       WHERE id IN (
         SELECT id FROM agent_passage_handles
         WHERE pairing_id = ? AND deleted_at IS NOT NULL
         ORDER BY deleted_at DESC, rowid DESC
         LIMIT -1 OFFSET ?
       )`,
      [pairingId, BigInt(maxPerPairing)],
    );
  };

  const flush = (): void => {
    if (!storage) {
      pendingInserts.clear();
      pendingTouches.clear();
      pendingDeletes.clear();
      return;
    }
    if (pendingInserts.size === 0 && pendingTouches.size === 0 && pendingDeletes.size === 0) {
      return;
    }
    const inserts = [...pendingInserts.values()];
    const touches = [...pendingTouches.entries()].filter(
      ([k]) => !pendingInserts.has(k) && !pendingDeletes.has(k),
    );
    const deletes = [...pendingDeletes.values()];

    storage.db.transaction(() => {
      for (const entry of inserts) {
        storage.db.run(
          `INSERT INTO agent_passage_handles (
             id, pairing_id, handle, passage_id, content_hash, text_hash,
             document_id, position, transcript_before, last_used, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(pairing_id, handle) DO UPDATE SET
             passage_id = excluded.passage_id,
             content_hash = excluded.content_hash,
             text_hash = excluded.text_hash,
             document_id = excluded.document_id,
             position = excluded.position,
             transcript_before = excluded.transcript_before,
             last_used = excluded.last_used,
             updated_at = excluded.updated_at,
             deleted_at = NULL`,
          [
            storage.newId(),
            entry.pairingId,
            entry.handle,
            entry.passageId,
            entry.contentHash,
            entry.textHash,
            entry.place?.documentId ?? null,
            entry.place ? BigInt(entry.place.position) : null,
            entry.place?.before ?? null,
            BigInt(entry.lastUsed),
            entry.updatedAt,
            entry.updatedAt,
          ],
        );
      }
      for (const [, touchItem] of touches) {
        storage.db.run(
          `UPDATE agent_passage_handles SET updated_at = ?, last_used = ?
           WHERE pairing_id = ? AND handle = ? AND deleted_at IS NULL`,
          [touchItem.at, BigInt(touchItem.lastUsed), touchItem.pairingId, touchItem.handle],
        );
      }
      const deletedPairings = new Set<string>();
      for (const item of deletes) {
        deletedPairings.add(item.pairingId);
        storage.db.run(
          `UPDATE agent_passage_handles SET deleted_at = ?, updated_at = ?
           WHERE pairing_id = ? AND handle = ? AND deleted_at IS NULL`,
          [item.at, item.at, item.pairingId, item.handle],
        );
      }
      for (const pairingId of deletedPairings) pruneTombstones(pairingId);
    });

    pendingInserts.clear();
    pendingTouches.clear();
    pendingDeletes.clear();
  };

  const keyOf = (passageId: string, contentHash: string, textHash: string) =>
    `${passageId}\u0000${contentHash}\u0000${textHash}`;

  const hydrate = (pairingId: string, store: PairingStore): void => {
    if (store.hydrated || !storage) {
      store.hydrated = true;
      return;
    }
    const rows = storage.db.all<HandleRow>(
      `SELECT handle, passage_id, content_hash, text_hash, document_id, position,
              transcript_before, updated_at, last_used
       FROM agent_passage_handles
       WHERE pairing_id = ? AND deleted_at IS NULL
       ORDER BY updated_at ASC, last_used ASC, id ASC`,
      [pairingId],
    );
    for (const row of rows) {
      const place: PassagePlace | undefined =
        row.document_id !== null && row.position !== null
          ? {
              documentId: row.document_id,
              position: Number(row.position),
              ...(row.transcript_before !== null && { before: row.transcript_before }),
            }
          : undefined;
      const lastUsed = Number(row.last_used);
      const entry: StoredEntry = {
        handle: row.handle,
        pairingId,
        passageId: row.passage_id,
        contentHash: row.content_hash,
        textHash: row.text_hash,
        spans: null,
        ...(place && { place }),
        updatedAt: row.updated_at,
        lastUsed,
      };
      store.byKey.set(keyOf(entry.passageId, entry.contentHash, entry.textHash), entry);
      store.byHandle.set(entry.handle, entry);
      if (lastUsed >= store.nextUse) store.nextUse = lastUsed + 1;
    }
    store.hydrated = true;
  };

  const loadTaken = (pairingId: string, store: PairingStore): void => {
    if (store.takenLoaded || !storage) {
      store.takenLoaded = true;
      return;
    }
    const rows = storage.db.all<{ handle: string }>(
      `SELECT handle FROM agent_passage_handles
       WHERE pairing_id = ? AND handle >= ? AND handle < ?`,
      [pairingId, runPrefix, `${runPrefix}\uffff`],
    );
    for (const row of rows) store.taken.add(row.handle);
    store.takenLoaded = true;
  };

  const storeOf = (pairingId: string): PairingStore => {
    let store = perPairing.get(pairingId);
    if (!store) {
      store = {
        byKey: new Map(),
        byHandle: new Map(),
        taken: new Set(),
        takenLoaded: false,
        hydrated: false,
        mask: randomMask(),
        seq: 0,
        nextUse: 1,
      };
      perPairing.set(pairingId, store);
    }
    hydrate(pairingId, store);
    return store;
  };

  const nextHandleFor = (pairingId: string, store: PairingStore): string => {
    loadTaken(pairingId, store);
    // Full-period permutation over 32^4 = 1,048,576 codes: O(1) time, O(1) memory, and zero reuse
    // across a million Passages per pairing.
    const nextCode = (): string => {
      const slot =
        (Math.imul(store.seq, PASSAGE_CODE_STRIDE) + store.mask) & (PASSAGE_CODE_SPACE - 1);
      store.seq = (store.seq + 1) & (PASSAGE_CODE_SPACE - 1);
      return `${runPrefix}${encodePassageCode(slot)}`;
    };
    let handle = nextCode();
    for (
      let tries = 0;
      tries < PASSAGE_CODE_SPACE && (store.byHandle.has(handle) || store.taken.has(handle));
      tries++
    ) {
      handle = nextCode();
    }
    if (store.byHandle.has(handle) || store.taken.has(handle)) {
      for (;;) {
        const candidate = randomCiteCode(RUN_PREFIX_LENGTH + PASSAGE_CODE_LENGTH);
        if (store.byHandle.has(candidate) || store.taken.has(candidate)) continue;
        if (
          storage?.db.get(
            "SELECT 1 FROM agent_passage_handles WHERE pairing_id = ? AND handle = ?",
            [pairingId, candidate],
          )
        ) {
          store.taken.add(candidate);
          continue;
        }
        handle = candidate;
        break;
      }
    }
    store.taken.add(handle);
    return handle;
  };

  const touch = (store: PairingStore, entry: StoredEntry): void => {
    const k = keyOf(entry.passageId, entry.contentHash, entry.textHash);
    store.byKey.delete(k);
    store.byKey.set(k, entry);
    store.byHandle.delete(entry.handle);
    store.byHandle.set(entry.handle, entry);
    if (!storage) return;
    const at = now();
    const lastUsed = store.nextUse++;
    entry.updatedAt = at;
    entry.lastUsed = lastUsed;
    const pk = pendingKey(entry.pairingId, entry.handle);
    if (!pendingInserts.has(pk)) {
      pendingTouches.set(pk, { pairingId: entry.pairingId, handle: entry.handle, at, lastUsed });
    }
  };

  const evictIfFull = (store: PairingStore): void => {
    while (store.byKey.size > maxPerPairing) {
      const oldest = store.byKey.entries().next().value;
      if (!oldest) break;
      const [k, entry] = oldest;
      store.byKey.delete(k);
      store.byHandle.delete(entry.handle);
      if (entry.handle.startsWith(runPrefix)) store.taken.add(entry.handle);
      if (storage) {
        const pk = pendingKey(entry.pairingId, entry.handle);
        pendingTouches.delete(pk);
        pendingDeletes.set(pk, { pairingId: entry.pairingId, handle: entry.handle, at: now() });
      }
    }
  };

  const resolve = (
    pairingId: string,
    handle: string,
    index: number,
    passageOf?: (passageId: string, place?: PassagePlace) => PassageTextSnapshot | null,
    options?: { touch?: boolean },
  ): PassageCiteResolve => {
    if (!Number.isInteger(index) || index < 1) return { status: "unknown" };
    if (!storage && !handle.startsWith(runPrefix)) return { status: "unknown" };
    const store = storage ? storeOf(pairingId) : perPairing.get(pairingId);
    if (!store) return { status: "unknown" };
    const entry = store.byHandle.get(handle);
    if (!entry) return { status: "unknown" };

    let resolvedPassageId = entry.passageId;
    if (passageOf) {
      const live = passageOf(entry.passageId, entry.place);
      const liveSpans = live !== null ? citeSpansOf(live.text) : null;
      const matches =
        live !== null &&
        liveSpans !== null &&
        live.contentHash === entry.contentHash &&
        passageTextHash(live.text, liveSpans) === entry.textHash;
      if (matches) {
        if (live.passageId) resolvedPassageId = live.passageId;
        if (entry.spans === null) entry.spans = liveSpans;
      } else if (!(entry.spans !== null && entry.place?.before !== undefined)) {
        return {
          status: "changed",
          passageId: entry.passageId,
          contentHash: entry.contentHash,
          textHash: entry.textHash,
          ...(entry.place && { place: entry.place }),
        };
      }
    } else if (entry.spans === null) {
      return {
        status: "changed",
        passageId: entry.passageId,
        contentHash: entry.contentHash,
        textHash: entry.textHash,
        ...(entry.place && { place: entry.place }),
      };
    }

    const span = entry.spans[index - 1];
    if (!span) return { status: "unknown" };
    if (options?.touch !== false) touch(store, entry);
    return {
      status: "ok",
      passageId: resolvedPassageId,
      contentHash: entry.contentHash,
      textHash: entry.textHash,
      quote: span.text,
      leading: entry.spans.slice(0, index).map((each) => each.text),
      ...(entry.place && { place: entry.place }),
    };
  };

  /**
   * Live sentence count of a handle owned by `pairingId` when its Passage still matches, so an
   * out-of-range sentence index can report the valid `1..sentenceCount` range without leaking
   * handles whose Passage changed or left reach (#4033).
   */
  const inspectHandle = (
    pairingId: string,
    handle: string,
    passageOf?: (passageId: string, place?: PassagePlace) => PassageTextSnapshot | null,
  ): PassageHandleInfo | null => {
    if (!storage && !handle.startsWith(runPrefix)) return null;
    const store = storage ? storeOf(pairingId) : perPairing.get(pairingId);
    const entry = store?.byHandle.get(handle);
    if (!entry) return null;
    let resolvedPassageId = entry.passageId;
    if (passageOf) {
      const live = passageOf(entry.passageId, entry.place);
      const liveSpans = live !== null ? citeSpansOf(live.text) : null;
      const matches =
        live !== null &&
        liveSpans !== null &&
        live.contentHash === entry.contentHash &&
        passageTextHash(live.text, liveSpans) === entry.textHash;
      if (!matches) return null;
      if (live.passageId) resolvedPassageId = live.passageId;
      if (entry.spans === null) entry.spans = liveSpans;
    } else if (entry.spans === null) {
      return null;
    }
    return {
      handle: entry.handle,
      passageId: resolvedPassageId,
      contentHash: entry.contentHash,
      textHash: entry.textHash,
      sentenceCount: entry.spans.length,
      ...(entry.place && { place: entry.place }),
    };
  };

  const POSITIVE_INDEX = /^[1-9]\d{0,4}$/;

  /**
   * Sentence refs (`handle.index`) owned by `pairingId` whose string form is at edit distance 1
   * from `rawInner` (excluding exact-handle index mismatches, which `inspectHandle` reports as
   * out-of-range) (#4033).
   */
  const nearSentenceRefs = (pairingId: string, rawInner: string): NearSentenceRef[] => {
    if (rawInner.length < 4) return [];
    const store = storage ? storeOf(pairingId) : perPairing.get(pairingId);
    if (!store) return [];
    const dot = rawInner.indexOf(".");
    const singleDot = dot !== -1 && rawInner.indexOf(".", dot + 1) === -1;
    const left = singleDot ? rawInner.slice(0, dot) : "";
    const right = singleDot ? rawInner.slice(dot + 1) : "";
    const rightIndex = singleDot && POSITIVE_INDEX.test(right) ? Number(right) : null;
    const found: NearSentenceRef[] = [];
    const seen = new Set<string>();
    const add = (handle: string, index: number) => {
      const tag = `${handle}.${index}`;
      if (seen.has(tag) || !isEditDistanceOne(tag, rawInner)) return;
      seen.add(tag);
      found.push({ handle, index });
    };
    for (const handle of store.byHandle.keys()) {
      const hLen = handle.length;
      if (rawInner.length < hLen + 1) continue;
      if (singleDot) {
        if (rightIndex !== null && isEditDistanceOne(handle, left)) {
          add(handle, rightIndex);
        }
        // Adjacent transposition of the last handle character and the dot (`k3x9a.22` vs `k3x9a2.2`).
        if (left === handle.slice(0, -1) && right.startsWith(handle[hLen - 1] ?? "")) {
          const rest = right.slice(1);
          if (POSITIVE_INDEX.test(rest)) add(handle, Number(rest));
        }
      } else if (dot === -1 && rawInner.startsWith(handle)) {
        const droppedDot = rawInner.slice(hLen);
        if (POSITIVE_INDEX.test(droppedDot)) add(handle, Number(droppedDot));
        if (rawInner.length >= hLen + 2) {
          const wrongSep = rawInner.slice(hLen + 1);
          if (POSITIVE_INDEX.test(wrongSep)) add(handle, Number(wrongSep));
        }
      }
    }
    return found;
  };

  return {
    runPrefix,

    flush,

    indexPassage(
      pairingId: string,
      passageId: string,
      contentHash: string,
      fullText: string,
      place?: PassagePlace,
    ): PassageCiteEntry {
      const store = storeOf(pairingId);
      const spans = citeSpansOf(fullText);
      const textHash = passageTextHash(fullText, spans);
      const k = keyOf(passageId, contentHash, textHash);
      const existing = store.byKey.get(k);
      if (existing) {
        existing.spans = spans;
        if (!existing.place && place) existing.place = place;
        touch(store, existing);
        return {
          handle: existing.handle,
          pairingId: existing.pairingId,
          passageId: existing.passageId,
          contentHash: existing.contentHash,
          textHash: existing.textHash,
          spans,
          ...(existing.place && { place: existing.place }),
        };
      }
      const handle = nextHandleFor(pairingId, store);
      const at = now();
      const lastUsed = store.nextUse++;
      const entry: StoredEntry = {
        handle,
        pairingId,
        passageId,
        contentHash,
        textHash,
        spans,
        ...(place && { place }),
        updatedAt: at,
        lastUsed,
      };
      store.byKey.set(k, entry);
      store.byHandle.set(handle, entry);
      if (storage) {
        pendingInserts.set(pendingKey(pairingId, handle), entry);
      }
      evictIfFull(store);
      return {
        handle,
        pairingId,
        passageId,
        contentHash,
        textHash,
        spans,
        ...(place && { place }),
      };
    },

    resolve,

    inspectHandle,

    nearSentenceRefs,

    forgetPairing(pairingId: string, at?: string): void {
      perPairing.delete(pairingId);
      const prefix = `${pairingId}\u0000`;
      for (const k of pendingInserts.keys()) if (k.startsWith(prefix)) pendingInserts.delete(k);
      for (const k of pendingTouches.keys()) if (k.startsWith(prefix)) pendingTouches.delete(k);
      for (const k of pendingDeletes.keys()) if (k.startsWith(prefix)) pendingDeletes.delete(k);
      if (!storage) return;
      const stamp = at ?? storage.now();
      storage.db.transaction(() => {
        storage.db.run(
          `UPDATE agent_passage_handles SET deleted_at = ?, updated_at = ?
           WHERE pairing_id = ? AND deleted_at IS NULL`,
          [stamp, stamp, pairingId],
        );
        pruneTombstones(pairingId);
      });
    },
  };
}

export type PassageCiteRegistry = ReturnType<typeof createPassageCiteRegistry>;
