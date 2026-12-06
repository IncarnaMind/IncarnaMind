import type { Database } from "../storage";
import { keywordTerms } from "./keywords";
import type { RankedHit, RankedPage } from "./search";
import { type PassageCatalog, passageCatalog } from "./searchCatalog";
import { fts5Idf } from "./searchFastBm25";
import {
  buildAllowed,
  collectTermStats,
  countOrMatches,
  JS_BM25_DOC_LIMIT,
  scopedCanonicalMap,
  scoreCandidatesByDoc,
  type TermStat,
} from "./searchFastHelpers";

/** Below this Document count, SQLite's single C query is already faster than JS pruning. */
const FAST_PATH_MIN_DOCS = 2_500;
const SELECTIVE_LIMIT = 4_000;
const SELECTIVE_GROWTH_LIMIT = 600;
const MAX_SELECTIVE_CANDIDATES = JS_BM25_DOC_LIMIT;
const BM25_MAX_TF_FACTOR = 2.2;

function partitionTerms(sorted: readonly TermStat[]): {
  selective: TermStat[];
  common: TermStat[];
} {
  const selective: TermStat[] = [];
  const common: TermStat[] = [];
  if (sorted.length < 2) return { selective, common };
  let est = 0;
  for (const s of sorted) {
    const freq = s.pCount + s.nCount;
    if (
      freq <= SELECTIVE_LIMIT &&
      (selective.length === 0 || est + freq <= SELECTIVE_GROWTH_LIMIT)
    ) {
      selective.push(s);
      est += freq;
    } else {
      common.push(s);
    }
  }
  return { selective, common };
}

function findCommonFillerDocs(
  db: Database,
  catalog: PassageCatalog,
  terms: readonly TermStat[],
  allowed: Uint8Array | null,
  canonical: Int32Array,
  exclude: ReadonlySet<number>,
  needed: number,
): number[] {
  const andMatch = terms.map((s) => s.quoted).join(" AND ");
  const cap = Math.max(needed * 4, 20);
  const scanLimit = allowed === null ? cap * 8 : cap * 24;
  const found: number[] = [];
  const seen = new Set<number>(exclude);
  const tryAdd = (d: number) => {
    if (d < 0 || (allowed && !allowed[d])) return;
    const c = canonical[d] ?? -1;
    if (c < 0 || seen.has(c) || (catalog.firstSeqOfDoc[c] ?? -1) < 0) return;
    seen.add(c);
    found.push(c);
  };
  for (const row of db.all<{ rowid: number }>(
    "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ? LIMIT ?",
    [andMatch, scanLimit],
  )) {
    tryAdd(catalog.docOf(row.rowid));
    if (found.length >= cap) return found;
  }
  for (const row of db.all<{ rowid: number }>(
    "SELECT rowid FROM document_names_fts WHERE document_names_fts MATCH ? LIMIT ?",
    [andMatch, scanLimit],
  )) {
    tryAdd(catalog.docOfName(row.rowid));
    if (found.length >= cap) return found;
  }
  return found;
}

/**
 * Exact-BM25 MaxScore selective pruner for large Libraries (`> 2,500` Documents) (#3989).
 *
 * Returns `null` whenever SQLite's single C `rankedPage` query should run instead (small/medium
 * Libraries, non-selective queries, or paged offsets beyond the selective tier). Every selective
 * result returned is mathematically proven to outscore all common-only Documents under exact FTS5
 * BM25; on page 1, remaining slots below the selective tier (or when words are absent) are filled
 * from high-frequency common-AND Documents without scanning 50,000+ boilerplate Passages.
 */
export function rankedPageFast(
  db: Database,
  query: string,
  documentIds: readonly string[] | undefined,
  nameWeight: number,
  options: {
    byDocument: boolean;
    offset: number;
    count: number;
    skip?: readonly (string | number)[];
    stamp?: string;
  },
): RankedPage | null {
  if (!options.byDocument) return null;
  const terms = keywordTerms(query);
  if (terms.length < 2) return null;
  const catalog = passageCatalog(db, options.stamp);
  if (catalog.docIds.length <= FAST_PATH_MIN_DOCS) return null;

  const stats = collectTermStats(db, terms, catalog.totalPassages);
  const corpusPresent = stats.filter((s) => s.pCount + s.nCount > 0);
  if (corpusPresent.length === 0) {
    return { hits: [], results: 0, passages: 0, documents: 0, allTermsCount: 0, unmatched: terms };
  }

  const allowed = buildAllowed(catalog, documentIds);
  const canonical = scopedCanonicalMap(catalog, allowed);
  const skipDocs = new Set<number>();
  for (const each of options.skip ?? []) {
    const idx = typeof each === "string" ? catalog.docIndex.get(each) : undefined;
    if (idx !== undefined) skipDocs.add(idx);
  }

  const sorted = [...corpusPresent].sort((a, b) => a.pCount + a.nCount - (b.pCount + b.nCount));
  const { selective, common } = partitionTerms(sorted);
  const match = corpusPresent.map((s) => s.quoted).join(" OR ");

  const finishPage = (
    pageDocs: readonly number[],
    bestSeq: ReadonlyMap<number, number>,
  ): RankedPage => {
    const { passages, documents, results, matchedForPage } = countOrMatches(
      db,
      catalog,
      corpusPresent,
      match,
      allowed,
      canonical,
      skipDocs,
      pageDocs,
    );
    const hits: RankedHit[] = pageDocs.flatMap((c) => {
      const seq = bestSeq.get(c);
      const id = catalog.docIds[c];
      return seq !== undefined && id !== undefined
        ? [{ seq, documentId: id, matched: matchedForPage.get(c) ?? 0 }]
        : [];
    });
    return { hits, results, passages, documents };
  };

  if (selective.length === 0) {
    if (options.offset === 0 && corpusPresent.length < stats.length && corpusPresent.length >= 2) {
      const filler = findCommonFillerDocs(
        db,
        catalog,
        corpusPresent,
        allowed,
        canonical,
        skipDocs,
        options.count,
      );
      if (filler.length >= options.count) {
        const scored = scoreCandidatesByDoc(
          db,
          catalog,
          corpusPresent,
          match,
          nameWeight,
          filler,
          allowed,
          canonical,
        );
        filler.sort(
          (a, b) =>
            (scored.bestScore.get(a) ?? 0) - (scored.bestScore.get(b) ?? 0) ||
            (scored.bestPos.get(a) ?? 0) - (scored.bestPos.get(b) ?? 0) ||
            (scored.bestSeq.get(a) ?? 0) - (scored.bestSeq.get(b) ?? 0),
        );
        return finishPage(filler.slice(0, options.count), scored.bestSeq);
      }
    }
    return null;
  }

  const candidates = new Set<number>();
  for (const stat of selective) {
    if (stat.pCount > 0) {
      for (const row of db.all<{ rowid: number }>(
        "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ?",
        [stat.quoted],
      )) {
        const d = catalog.docOf(row.rowid);
        if (d < 0 || (allowed && !allowed[d])) continue;
        const c = canonical[d] ?? -1;
        if (c >= 0) candidates.add(c);
      }
    }
    if (stat.nCount > 0) {
      for (const row of db.all<{ rowid: number }>(
        "SELECT rowid FROM document_names_fts WHERE document_names_fts MATCH ?",
        [stat.quoted],
      )) {
        const d = catalog.docOfName(row.rowid);
        if (d < 0 || (allowed && !allowed[d])) continue;
        const c = canonical[d] ?? -1;
        if (c >= 0 && (catalog.firstSeqOfDoc[c] ?? -1) >= 0) candidates.add(c);
      }
    }
    if (candidates.size > MAX_SELECTIVE_CANDIDATES) return null;
  }

  const eligible = [...candidates].filter((c) => !skipDocs.has(c));
  if (eligible.length === 0) return null;

  const totalPassages = Math.max(1, catalog.totalPassages);
  const totalNames = Math.max(1, catalog.totalNameRows);
  let maxCommonMagnitude = 0;
  for (const stat of common) {
    if (stat.pCount > 0)
      maxCommonMagnitude += BM25_MAX_TF_FACTOR * fts5Idf(totalPassages, stat.pCount);
    if (stat.nCount > 0) {
      maxCommonMagnitude += nameWeight * BM25_MAX_TF_FACTOR * fts5Idf(totalNames, stat.nCount);
    }
  }

  const { bestScore, bestSeq, bestPos } = scoreCandidatesByDoc(
    db,
    catalog,
    corpusPresent,
    match,
    nameWeight,
    eligible,
    allowed,
    canonical,
  );
  const proven =
    common.length === 0
      ? eligible.filter((c) => bestScore.has(c))
      : eligible.filter((c) => -(bestScore.get(c) ?? 0) > maxCommonMagnitude + 1e-6);

  proven.sort(
    (a, b) =>
      (bestScore.get(a) ?? 0) - (bestScore.get(b) ?? 0) ||
      (bestPos.get(a) ?? 0) - (bestPos.get(b) ?? 0) ||
      (bestSeq.get(a) ?? 0) - (bestSeq.get(b) ?? 0),
  );

  const needed = options.offset + options.count;
  if (common.length === 0 || proven.length >= needed) {
    return finishPage(proven.slice(options.offset, needed), bestSeq);
  }

  if (options.offset === 0 && proven.length > 0 && common.length > 0) {
    const exclude = new Set<number>([...skipDocs, ...proven]);
    const rem = options.count - proven.length;
    const filler = findCommonFillerDocs(db, catalog, common, allowed, canonical, exclude, rem);
    if (filler.length >= rem) {
      const fScored = scoreCandidatesByDoc(
        db,
        catalog,
        corpusPresent,
        match,
        nameWeight,
        filler,
        allowed,
        canonical,
      );
      filler.sort(
        (a, b) =>
          (fScored.bestScore.get(a) ?? 0) - (fScored.bestScore.get(b) ?? 0) ||
          (fScored.bestPos.get(a) ?? 0) - (fScored.bestPos.get(b) ?? 0) ||
          (fScored.bestSeq.get(a) ?? 0) - (fScored.bestSeq.get(b) ?? 0),
      );
      for (const [c, seq] of fScored.bestSeq) bestSeq.set(c, seq);
      return finishPage([...proven, ...filler.slice(0, rem)], bestSeq);
    }
  }

  return null;
}
