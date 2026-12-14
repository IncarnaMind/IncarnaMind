/**
 * Pairing-scoped sentence Citation handles for one-call writing (#3753, #4040, #4065): when an
 * agent passes `cited: true` to `search` or `read_passages`, every complete sentence of a Passage
 * receives a self-contained short handle (`[:P.Sxx]`) carrying a monotonic per-pairing Passage
 * number `P` (never reused), 1-based sentence index `S`, and 2-letter SHA-256 check bigram `xx`.
 * Handles persist per pairing in `agent_passage_handles` (bounded to the newest
 * `MAX_ENTRIES_PER_PAIRING` live rows) so handles from earlier sessions — both new `[:P.Sxx]` and
 * legacy `[cite:k3x9a2.2]` rows — survive restarts while their Passage's content hash and text
 * hash still match.
 */
import { targetHash } from "../../shared/proposals";
import type { Database } from "../storage";
import { CITE_ALPHABET, isEditDistanceOne, randomCiteCode } from "./citations";
import {
  MAX_SHORT_HANDLE_SENTENCES,
  passageCheckSeed,
  SHORT_CITE_BIGRAM_SET,
  SHORT_NUMBER_STAND_IN,
  sentenceFromShortCheck,
  shortCiteCheck,
  shortCiteCheckFromSeed,
  shortSentenceTag,
} from "./shortCiteHandles";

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
  /**
   * Monotonic per-pairing Passage number (`P` in `[:P.Sxx]`), or `null` when the Passage has more
   * than `MAX_SHORT_HANDLE_SENTENCES` (421) sentences and keeps `[cite:xxxxxx.S]` (#4065).
   */
  number: number | null;
  pairingId: string;
  passageId: string;
  contentHash: string;
  textHash: string;
  spans: readonly PassageSentenceSpan[];
  place?: PassagePlace;
  /** 2-letter check bigram for sentence `sentenceNumber` of this Passage (#4065). */
  checkOf: (sentenceNumber: number) => string;
  /** Citation handle for sentence `sentenceNumber`: `[:P.Sxx]` up to 421 sentences, else `[cite:xxxxxx.S]` (#4065). */
  shortTag: (sentenceNumber: number) => string;
}

export interface PassageCiteLookup {
  passageId: string;
  contentHash: string;
  textHash: string;
  quote: string;
  /** UTF-16 range of this sentence inside the Passage's text. */
  span?: { start: number; end: number };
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

export interface NearShortSentenceRef {
  passageNumber: number;
  index: number;
  check: string;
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

const citeTagOf = (
  entry: Pick<PassageCiteEntry, "handle" | "number" | "spans" | "checkOf">,
  sentenceNumber: number,
): string =>
  entry.number !== null && entry.spans.length <= MAX_SHORT_HANDLE_SENTENCES
    ? shortSentenceTag(entry.number, sentenceNumber, entry.checkOf(sentenceNumber))
    : sentenceTag(entry.handle, sentenceNumber);

/**
 * Renders `fullText.slice(windowStart, windowEnd)` with `[:P.Sxx] ` (or `[cite:xxxxxx.S] ` for
 * Passages over 421 sentences) prefixed before every sentence span lying completely inside
 * `[windowStart, windowEnd]` (#4065).
 */
export function formatCitedWindow(
  fullText: string,
  windowStart: number,
  windowEnd: number,
  entry: Pick<PassageCiteEntry, "handle" | "number" | "spans" | "checkOf">,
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
    out += `${citeTagOf(entry, span.index)} `;
    cursor = span.start;
  }
  out += fullText.slice(cursor, end);
  if (!ellipsis || (start === 0 && end === fullText.length)) return out;
  return `${start > 0 ? "…" : ""}${out.trim()}${end < fullText.length ? "…" : ""}`;
}

/**
 * Prefixes each matched sentence inside a Transcript's `timedText` with its `[:P.Sxx] ` (or
 * `[cite:xxxxxx.S] ` for Passages over 421 sentences) handle, placing the first handle before the
 * line's `[time speaker] ` mark and any later sentence handles at their sentence boundary within
 * the turn (#4065).
 */
export function formatCitedTimedText(
  timedText: string,
  entry: Pick<PassageCiteEntry, "handle" | "number" | "spans" | "checkOf">,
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
        const tag = citeTagOf(entry, span.index);
        if (!taggedFirst && body.slice(0, at).trim() === "") {
          out = `${tag} ${prefix}${body.slice(0, at + span.text.length)}`;
          taggedFirst = true;
        } else {
          if (!taggedFirst) {
            out = prefix + body.slice(0, at);
            taggedFirst = true;
          } else {
            out += body.slice(cursor, at);
          }
          out += `${tag} ${span.text}`;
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
  number: number | bigint | null;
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
  number: number | null;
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
  byNumber: Map<number, StoredEntry>;
  taken: Set<string>;
  takenLoaded: boolean;
  hydrated: boolean;
  mask: number;
  seq: number;
  nextUse: number;
  nextNumber: number;
}

const pendingKey = (pairingId: string, handle: string) => `${pairingId}\u0000${handle}`;

/**
 * Per-pairing bounded LRU registry of sentence Citation handles (#3753, #4040, #4065). When
 * `storage` is given, handles and monotonic Passage numbers persist in `agent_passage_handles`,
 * hydrated lazily per pairing and written in one transaction per `flush()` call.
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
  // High-water mark per pairing kept across forgetPairing so numbers are never reused in memory.
  const highWater = new Map<string, number>();

  const pendingInserts = new Map<string, StoredEntry>();
  const pendingTouches = new Map<
    string,
    { pairingId: string; handle: string; at: string; lastUsed: number }
  >();
  const pendingDeletes = new Map<string, { pairingId: string; handle: string; at: string }>();

  const now = (): string => storage?.now() ?? "";

  const pruneTombstones = (pairingId: string): void => {
    if (!storage) return;
    // Sort the highest-numbered row first so the kept OFFSET window always retains it and
    // MAX(number) never moves backwards across restarts, while capping tombstones at maxPerPairing (#4065).
    storage.db.run(
      `DELETE FROM agent_passage_handles
       WHERE id IN (
         SELECT id FROM agent_passage_handles
         WHERE pairing_id = ? AND deleted_at IS NOT NULL
         ORDER BY
           CASE WHEN id = COALESCE(
             (SELECT id FROM agent_passage_handles
              WHERE pairing_id = ? AND number IS NOT NULL
              ORDER BY number DESC LIMIT 1),
             ''
           ) THEN 0 ELSE 1 END ASC,
           deleted_at DESC,
           rowid DESC
         LIMIT -1 OFFSET ?
       )`,
      [pairingId, pairingId, BigInt(maxPerPairing)],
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
        if (entry.number !== null) {
          storage.db.run(
            `DELETE FROM agent_passage_handles
             WHERE pairing_id = ? AND number = ? AND handle != ? AND deleted_at IS NOT NULL`,
            [entry.pairingId, BigInt(entry.number), entry.handle],
          );
        }
        storage.db.run(
          `INSERT INTO agent_passage_handles (
             id, pairing_id, handle, number, passage_id, content_hash, text_hash,
             document_id, position, transcript_before, last_used, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(pairing_id, handle) DO UPDATE SET
             number = COALESCE(agent_passage_handles.number, excluded.number),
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
            entry.number !== null ? BigInt(entry.number) : null,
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
      `SELECT handle, number, passage_id, content_hash, text_hash, document_id, position,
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
      const number = row.number !== null ? Number(row.number) : null;
      const entry: StoredEntry = {
        handle: row.handle,
        number,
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
      if (number !== null) store.byNumber.set(number, entry);
      if (lastUsed >= store.nextUse) store.nextUse = lastUsed + 1;
    }
    const maxRow = storage.db.get<{ max_number: number | bigint | null }>(
      "SELECT MAX(number) AS max_number FROM agent_passage_handles WHERE pairing_id = ?",
      [pairingId],
    );
    const maxDb =
      maxRow?.max_number !== null && maxRow?.max_number !== undefined
        ? Number(maxRow.max_number)
        : 0;
    const seen = Math.max(highWater.get(pairingId) ?? 0, maxDb);
    highWater.set(pairingId, seen);
    store.nextNumber = seen + 1;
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
        byNumber: new Map(),
        taken: new Set(),
        takenLoaded: false,
        hydrated: false,
        mask: randomMask(),
        seq: 0,
        nextUse: 1,
        nextNumber: (highWater.get(pairingId) ?? 0) + 1,
      };
      perPairing.set(pairingId, store);
    }
    hydrate(pairingId, store);
    return store;
  };

  const nextNumberFor = (pairingId: string, store: PairingStore): number => {
    const number = store.nextNumber++;
    highWater.set(pairingId, Math.max(highWater.get(pairingId) ?? 0, number));
    return number;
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
    if (entry.number !== null) {
      store.byNumber.delete(entry.number);
      store.byNumber.set(entry.number, entry);
    }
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
      if (entry.number !== null) store.byNumber.delete(entry.number);
      if (entry.handle.startsWith(runPrefix)) store.taken.add(entry.handle);
      if (storage) {
        const pk = pendingKey(entry.pairingId, entry.handle);
        pendingTouches.delete(pk);
        pendingDeletes.set(pk, { pairingId: entry.pairingId, handle: entry.handle, at: now() });
      }
    }
  };

  const resolveEntry = (
    store: PairingStore,
    entry: StoredEntry,
    index: number,
    passageOf?: (passageId: string, place?: PassagePlace) => PassageTextSnapshot | null,
    options?: { touch?: boolean },
  ): PassageCiteResolve => {
    const changed = (): PassageCiteResolve => ({
      status: "changed",
      passageId: entry.passageId,
      contentHash: entry.contentHash,
      textHash: entry.textHash,
      ...(entry.place && { place: entry.place }),
    });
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
        return changed();
      }
    } else if (entry.spans === null) {
      return changed();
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
      span: { start: span.start, end: span.end },
      leading: entry.spans.slice(0, index).map((each) => each.text),
      ...(entry.place && { place: entry.place }),
    };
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
    return resolveEntry(store, entry, index, passageOf, options);
  };

  /**
   * Resolves a short handle `[:P.Sxx]` inside `pairingId`'s own store only. Rejects `S > 421`
   * (`unknown`); Passages indexed with more than `MAX_SHORT_HANDLE_SENTENCES` (421) sentences
   * receive no Passage number and emit legacy `[cite:xxxxxx.S]` handles. For any already-issued
   * `P` and `1 <= S <= 421` with a matching check bigram, delegates directly to `resolveEntry` so
   * it behaves identically to the legacy `[cite:xxxxxx.S]` handle across live growth, fresh reads,
   * and restarts. Known limit: a handle from another pairing's session can match this pairing's own
   * Passage at the same `P` with probability 1 in 422; it can only ever resolve to this pairing's
   * own Passage within its own scope (#4065).
   */
  const resolveShort = (
    pairingId: string,
    passageNumber: number,
    index: number,
    check: string,
    passageOf?: (passageId: string, place?: PassagePlace) => PassageTextSnapshot | null,
    options?: { touch?: boolean },
  ): PassageCiteResolve => {
    if (
      !Number.isInteger(passageNumber) ||
      passageNumber < 1 ||
      !Number.isInteger(index) ||
      index < 1 ||
      index > MAX_SHORT_HANDLE_SENTENCES ||
      !SHORT_CITE_BIGRAM_SET.has(check)
    ) {
      return { status: "unknown" };
    }
    const store = storage ? storeOf(pairingId) : perPairing.get(pairingId);
    if (!store) return { status: "unknown" };
    const entry = store.byNumber.get(passageNumber);
    if (!entry) return { status: "unknown" };
    const expected = shortCiteCheck(entry.pairingId, entry.passageId, entry.contentHash, index);
    if (check !== expected) return { status: "unknown" };
    return resolveEntry(store, entry, index, passageOf, options);
  };

  const publicEntry = (
    entry: StoredEntry,
    spans: readonly PassageSentenceSpan[],
  ): PassageCiteEntry => {
    const number = spans.length <= MAX_SHORT_HANDLE_SENTENCES ? entry.number : null;
    const seed = passageCheckSeed(entry.pairingId, entry.passageId, entry.contentHash);
    const checkOf = (sentenceNumber: number) => shortCiteCheckFromSeed(seed, sentenceNumber);
    const out: PassageCiteEntry = {
      handle: entry.handle,
      number,
      pairingId: entry.pairingId,
      passageId: entry.passageId,
      contentHash: entry.contentHash,
      textHash: entry.textHash,
      spans,
      ...(entry.place && { place: entry.place }),
      checkOf,
      shortTag: (sentenceNumber: number) => citeTagOf(out, sentenceNumber),
    };
    return out;
  };

  const inspectStoredEntry = (
    entry: StoredEntry,
    passageOf?: (passageId: string, place?: PassagePlace) => PassageTextSnapshot | null,
  ): PassageHandleInfo | null => {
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
      } else if (
        live !== null &&
        liveSpans !== null &&
        entry.spans !== null &&
        entry.place?.before !== undefined &&
        entry.spans.every((span, at) => liveSpans[at]?.text === span.text)
      ) {
        // Live Transcript grew without modifying any indexed sentence (#3970, #4065): keep the
        // indexed `entry.spans` untouched (so unissued indices never resolve) while returning the
        // live `passageId` so the caller can verify scope, `notCited`, and `place.before`.
        if (live.passageId) resolvedPassageId = live.passageId;
      } else {
        return null;
      }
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
    return inspectStoredEntry(entry, passageOf);
  };

  /**
   * Live sentence count of a short-numbered Passage owned by `pairingId` when its Passage still
   * matches (#4033, #4065).
   */
  const inspectNumber = (
    pairingId: string,
    passageNumber: number,
    passageOf?: (passageId: string, place?: PassagePlace) => PassageTextSnapshot | null,
  ): PassageHandleInfo | null => {
    if (!Number.isInteger(passageNumber) || passageNumber < 1) return null;
    const store = storage ? storeOf(pairingId) : perPairing.get(pairingId);
    const entry = store?.byNumber.get(passageNumber);
    if (!entry) return null;
    return inspectStoredEntry(entry, passageOf);
  };

  /**
   * Whether `pairingId` issued an exact short handle matching `(passageNumber, index, check)` in
   * its own store (even if the Passage has since left scope or been marked not-cited), so near
   * advice stays suppressed for revoked/walled exact handles (#4033, #4065).
   */
  const ownsExactShortHandle = (
    pairingId: string,
    passageNumber: number,
    index: number,
    check: string,
  ): boolean => {
    if (
      !Number.isInteger(passageNumber) ||
      passageNumber < 1 ||
      !Number.isInteger(index) ||
      index < 1 ||
      index > MAX_SHORT_HANDLE_SENTENCES ||
      !SHORT_CITE_BIGRAM_SET.has(check)
    ) {
      return false;
    }
    const store = storage ? storeOf(pairingId) : perPairing.get(pairingId);
    const entry = store?.byNumber.get(passageNumber);
    if (!entry) return false;
    return shortCiteCheck(entry.pairingId, entry.passageId, entry.contentHash, index) === check;
  };

  const POSITIVE_INDEX = /^[1-9]\d{0,4}$/;
  const LEADING_INDEX = /^([1-9]\d{0,3})/;
  const TRANSPOSED_RIGHT = /^([1-9]?\d{0,2})([a-z])(\d)([a-z])$/;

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

  /**
   * Short sentence refs (`P.Sxx`) owned by `pairingId` whose inner form is at edit distance 1 from
   * `rawInner` (without `[:` and `]`), covering single-char typos in `P`, `S`, `.`, or `xx` (#4033, #4065).
   */
  const nearShortSentenceRefs = (pairingId: string, rawInner: string): NearShortSentenceRef[] => {
    if (rawInner.length < 3) return [];
    const store = storage ? storeOf(pairingId) : perPairing.get(pairingId);
    if (!store) return [];
    const dot = rawInner.indexOf(".");
    const singleDot = dot !== -1 && rawInner.indexOf(".", dot + 1) === -1;
    const right = singleDot ? rawInner.slice(dot + 1) : "";
    const tail2 = rawInner.slice(-2);
    const hasTailBigram = SHORT_CITE_BIGRAM_SET.has(tail2);
    const rightLeading = singleDot ? LEADING_INDEX.exec(right) : null;
    const rightLeadNum = rightLeading ? Number(rightLeading[1]) : null;
    const rightTransposed = singleDot ? TRANSPOSED_RIGHT.exec(right) : null;
    const rightTransNum = rightTransposed
      ? Number(`${rightTransposed[1] ?? ""}${rightTransposed[3] ?? ""}`)
      : null;

    const found: NearShortSentenceRef[] = [];
    const seen = new Set<string>();
    for (const [passageNumber, entry] of store.byNumber.entries()) {
      const pStr = String(passageNumber);
      if (rawInner.length < Math.max(3, pStr.length + 2) || rawInner.length > pStr.length + 8) {
        continue;
      }
      const seed = passageCheckSeed(entry.pairingId, entry.passageId, entry.contentHash);
      const candidates = new Set<number>();
      if (hasTailBigram) {
        const fromBigram = sentenceFromShortCheck(seed, tail2);
        if (fromBigram !== null) candidates.add(fromBigram);
      }
      if (
        rightLeadNum !== null &&
        rightLeadNum >= 1 &&
        rightLeadNum <= MAX_SHORT_HANDLE_SENTENCES
      ) {
        candidates.add(rightLeadNum);
      }
      if (
        rightTransNum !== null &&
        rightTransNum >= 1 &&
        rightTransNum <= MAX_SHORT_HANDLE_SENTENCES
      ) {
        candidates.add(rightTransNum);
      }
      if (dot === -1 && rawInner.startsWith(pStr)) {
        for (const offset of [pStr.length, pStr.length + 1]) {
          const lead = LEADING_INDEX.exec(rawInner.slice(offset));
          const n = lead ? Number(lead[1]) : null;
          if (n !== null && n >= 1 && n <= MAX_SHORT_HANDLE_SENTENCES) candidates.add(n);
        }
      }
      for (const index of candidates) {
        const check = shortCiteCheckFromSeed(seed, index);
        const tag = `${passageNumber}.${index}${check}`;
        if (tag === rawInner || seen.has(tag) || !isEditDistanceOne(tag, rawInner)) continue;
        seen.add(tag);
        found.push({ passageNumber, index, check });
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
      const usesShort = spans.length <= MAX_SHORT_HANDLE_SENTENCES;
      const textHash = passageTextHash(fullText, spans);
      const k = keyOf(passageId, contentHash, textHash);
      const existing = store.byKey.get(k);
      if (existing) {
        existing.spans = spans;
        if (!existing.place && place) existing.place = place;
        let upgraded = false;
        if (usesShort && existing.number === null) {
          existing.number = nextNumberFor(pairingId, store);
          store.byNumber.set(existing.number, existing);
          upgraded = true;
        }
        touch(store, existing);
        if (upgraded && storage) {
          pendingInserts.set(pendingKey(pairingId, existing.handle), existing);
        }
        return publicEntry(existing, spans);
      }
      const handle = nextHandleFor(pairingId, store);
      const number = usesShort ? nextNumberFor(pairingId, store) : null;
      const at = now();
      const lastUsed = store.nextUse++;
      const entry: StoredEntry = {
        handle,
        number,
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
      if (number !== null) store.byNumber.set(number, entry);
      if (storage) {
        pendingInserts.set(pendingKey(pairingId, handle), entry);
      }
      evictIfFull(store);
      return publicEntry(entry, spans);
    },

    resolve,

    resolveShort,

    inspectHandle,

    inspectNumber,

    ownsExactShortHandle,

    nearSentenceRefs,

    nearShortSentenceRefs,

    /**
     * Widest stand-in Passage number for measuring a result before indexing up to `pending` new
     * Passages: at least `SHORT_NUMBER_STAND_IN` (5 digits), widening to all-9s of the widest
     * number that could be issued once a pairing's counter nears or passes 99,999 (#4065).
     */
    standInNumber(pairingId: string, pending = 1): number {
      const store = storeOf(pairingId);
      const added = Number.isFinite(pending) && pending > 0 ? Math.floor(pending) : 1;
      const maxNumber = Math.max(store.nextNumber - 1 + added, SHORT_NUMBER_STAND_IN);
      return 10 ** String(maxNumber).length - 1;
    },

    /** Monotonic version for this pairing's issued handles, so preview caches drop stale misses. */
    issuedVersion: (id: string) =>
      (perPairing.get(id)?.nextNumber ?? 0) + (perPairing.get(id)?.byHandle.size ?? 0),

    forgetPairing(pairingId: string, at?: string): void {
      const store = perPairing.get(pairingId);
      if (store) {
        highWater.set(pairingId, Math.max(highWater.get(pairingId) ?? 0, store.nextNumber - 1));
      }
      perPairing.delete(pairingId);
      const prefix = `${pairingId}\u0000`;
      let highestUnflushed: (StoredEntry & { number: number }) | null = null;
      for (const [k, entry] of pendingInserts) {
        if (!k.startsWith(prefix)) continue;
        if (
          entry.number !== null &&
          (highestUnflushed === null || entry.number > highestUnflushed.number)
        ) {
          highestUnflushed = entry as StoredEntry & { number: number };
        }
        pendingInserts.delete(k);
      }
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
        if (highestUnflushed !== null) {
          const maxRow = storage.db.get<{ max_number: number | bigint | null }>(
            "SELECT MAX(number) AS max_number FROM agent_passage_handles WHERE pairing_id = ?",
            [pairingId],
          );
          const maxDb =
            maxRow?.max_number !== null && maxRow?.max_number !== undefined
              ? Number(maxRow.max_number)
              : 0;
          if (highestUnflushed.number > maxDb) {
            storage.db.run(
              `INSERT INTO agent_passage_handles (
                 id, pairing_id, handle, number, passage_id, content_hash, text_hash,
                 document_id, position, transcript_before, last_used, created_at, updated_at, deleted_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(pairing_id, handle) DO UPDATE SET
                 number = COALESCE(agent_passage_handles.number, excluded.number),
                 deleted_at = excluded.deleted_at,
                 updated_at = excluded.updated_at`,
              [
                storage.newId(),
                highestUnflushed.pairingId,
                highestUnflushed.handle,
                BigInt(highestUnflushed.number),
                highestUnflushed.passageId,
                highestUnflushed.contentHash,
                highestUnflushed.textHash,
                highestUnflushed.place?.documentId ?? null,
                highestUnflushed.place ? BigInt(highestUnflushed.place.position) : null,
                highestUnflushed.place?.before ?? null,
                BigInt(highestUnflushed.lastUsed),
                highestUnflushed.updatedAt || stamp,
                stamp,
                stamp,
              ],
            );
          }
        }
        pruneTombstones(pairingId);
      });
    },
  };
}

export type PassageCiteRegistry = ReturnType<typeof createPassageCiteRegistry>;
