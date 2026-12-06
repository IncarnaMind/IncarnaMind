/**
 * What a phrase search keeps between its pages, by cursor, to resume across pages and across
 * `MAX_PARTED_CHARS` scan waves without reading earlier Documents again (#3970, #3989).
 */
import type { DocumentHits } from "./phraseMatches";

export interface ScannedPhraseDoc {
  held: readonly number[];
  version?: string;
}

export interface CachedPhraseHit<S> {
  hits: DocumentHits<S>;
  version?: string;
}

export interface PhraseScanCheckpoint {
  told: readonly string[];
  scanned: ReadonlyMap<string, ScannedPhraseDoc>;
}

export interface PhrasePageEntry<S> {
  told: string[];
  checkpoints: Map<number, PhraseScanCheckpoint>;
  cachedHits: Map<string, CachedPhraseHit<S>>;
  pagedScan: boolean;
}

export interface PhraseResume<S> {
  toldBefore: readonly string[];
  checkpointScanned?: ReadonlyMap<string, ScannedPhraseDoc>;
  scannedBefore: Map<string, ScannedPhraseDoc>;
  cachedHitsBefore: Map<string, CachedPhraseHit<S>>;
  wasPagedScan: boolean;
}

/** Where a search for `from` on resumes, or null when the pages before it aren't kept any more. */
export function resumeScan<S>(
  existing: PhrasePageEntry<S> | undefined,
  from: number,
): PhraseResume<S> | null {
  if (from === 0) {
    return {
      toldBefore: [],
      scannedBefore: new Map(),
      cachedHitsBefore: new Map(),
      wasPagedScan: false,
    };
  }
  const checkpoint = existing?.checkpoints.get(from);
  if (checkpoint) {
    return {
      toldBefore: checkpoint.told,
      checkpointScanned: checkpoint.scanned,
      scannedBefore: new Map(checkpoint.scanned),
      cachedHitsBefore: new Map(existing?.cachedHits),
      wasPagedScan: existing?.pagedScan ?? false,
    };
  }
  if (existing && !existing.pagedScan && existing.told.length >= from) {
    return {
      toldBefore: existing.told.slice(0, from),
      scannedBefore: new Map(),
      cachedHitsBefore: new Map(),
      wasPagedScan: false,
    };
  }
  return null;
}

/**
 * Which of `ordered` are read again, which for the first time, and which are served from what an
 * earlier page kept. A Document that changed since is read again. Drops what it can't serve from
 * `scanned` and `cached`; `dirty` is whether it dropped any scanned.
 */
export function planScan<S, D extends { id: string; contentHash?: string }>(
  ordered: readonly D[],
  scanned: Map<string, ScannedPhraseDoc>,
  cached: Map<string, CachedPhraseHit<S>>,
  told: ReadonlySet<string>,
): {
  retry: D[];
  fresh: D[];
  kept: Map<string, { document: D; hits: DocumentHits<S> }>;
  dirty: boolean;
} {
  const retry: D[] = [];
  const fresh: D[] = [];
  const kept = new Map<string, { document: D; hits: DocumentHits<S> }>();
  let dirty = false;
  for (const document of ordered) {
    const prior = scanned.get(document.id);
    if (prior === undefined) {
      fresh.push(document);
      continue;
    }
    if (
      document.contentHash !== undefined &&
      prior.version !== undefined &&
      prior.version !== document.contentHash
    ) {
      scanned.delete(document.id);
      cached.delete(document.id);
      dirty = true;
      retry.push(document);
      continue;
    }
    if (told.has(document.id) || prior.held.length === 0) continue;
    const hit = cached.get(document.id);
    if (
      hit !== undefined &&
      (document.contentHash === undefined ||
        hit.version === undefined ||
        hit.version === document.contentHash)
    ) {
      kept.set(document.id, { document, hits: hit.hits });
    } else {
      retry.push(document);
    }
  }
  return { retry, fresh, kept, dirty };
}

/** Keeps what the next page of a search resumes from, the latest few searches only. */
export function rememberScan<S>(
  pages: Map<string, PhrasePageEntry<S>>,
  key: string,
  page: {
    from: number;
    existing: PhrasePageEntry<S> | undefined;
    told: string[];
    shown: readonly string[];
    pagedScan: boolean;
    found: ReadonlyMap<string, { hits: DocumentHits<S>; document: { contentHash?: string } }>;
    nextFrom: number | undefined;
    scanned: ReadonlyMap<string, ScannedPhraseDoc>;
    unchanged: boolean;
    resumedScanned: ReadonlyMap<string, ScannedPhraseDoc> | undefined;
    maxDocuments: number;
    maxSearches: number;
  },
): void {
  const { from, existing, told, pagedScan, nextFrom } = page;
  const entry: PhrasePageEntry<S> =
    from === 0 || !existing
      ? { told, checkpoints: new Map(), cachedHits: new Map(), pagedScan }
      : { told, checkpoints: existing.checkpoints, cachedHits: existing.cachedHits, pagedScan };
  if (pagedScan) {
    for (const id of page.shown) entry.cachedHits.delete(id);
    const toldSet = new Set(told);
    for (const [id, each] of page.found) {
      if (toldSet.has(id)) continue;
      if (!entry.cachedHits.has(id) && entry.cachedHits.size >= page.maxDocuments) continue;
      const version = each.document.contentHash;
      entry.cachedHits.set(id, { hits: each.hits, ...(version !== undefined && { version }) });
    }
  }
  if (nextFrom !== undefined) {
    entry.checkpoints.delete(nextFrom);
    entry.checkpoints.set(nextFrom, {
      told,
      scanned:
        page.resumedScanned !== undefined && page.unchanged
          ? page.resumedScanned
          : new Map(page.scanned),
    });
    // Keep at most the current cursor (for an immediate retry) and nextFrom, so a walk of many
    // pages copies little.
    for (const cursor of entry.checkpoints.keys()) {
      if (entry.checkpoints.size <= 2) break;
      if (cursor === from || cursor === nextFrom) continue;
      entry.checkpoints.delete(cursor);
    }
  }
  pages.delete(key);
  pages.set(key, entry);
  for (const old of pages.keys()) {
    if (pages.size <= page.maxSearches) break;
    pages.delete(old);
  }
}
