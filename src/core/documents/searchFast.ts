import type { Database } from "../storage";
import { keywordTerms } from "./keywords";
import type { RankedHit, RankedPage } from "./search";
import { passageCatalog, scopedCanonicalMap } from "./searchCatalog";
import {
  buildAllowed,
  collectTermStats,
  countOrMatches,
  IDF_SCALE,
  type TermStat,
  termHeldInScope,
} from "./searchFastHelpers";
import { rankedPageFullScan } from "./searchFullScan";
import {
  findCommonFillerDocs,
  partitionTerms,
  pickPageDocs,
  scanCommonForCandidates,
} from "./searchSelective";
import { rankedPassagesInSmallScope } from "./searchSmallScope";

const MAX_SELECTIVE_CANDIDATES = 1_500;

/**
 * Fast, coverage-aware keyword `rankedPage` using `PassageCatalog` (#3989).
 * Ranks Documents by IDF-weighted distinct query term coverage (text + name), then BM25 score,
 * using selective-term pruning so 10,000-Document queries avoid scoring tens of thousands of
 * generic-word Passages while keeping exact `passages`, `documents`, `allTermsCount` and `unmatched`.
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
  },
): RankedPage {
  const terms = keywordTerms(query);
  if (terms.length === 0) {
    return { hits: [], results: 0, passages: 0, documents: 0, allTermsCount: 0, unmatched: [] };
  }
  const catalog = passageCatalog(db);
  const docCount = catalog.docIds.length;
  if (docCount === 0) {
    return { hits: [], results: 0, passages: 0, documents: 0, allTermsCount: 0, unmatched: terms };
  }
  const allowed = buildAllowed(catalog, documentIds);
  const canonical = scopedCanonicalMap(catalog, allowed);
  const stats = collectTermStats(db, terms, catalog.totalPassages);
  const corpusPresent = stats.filter((s) => s.pCount + s.nCount > 0);
  if (corpusPresent.length === 0) {
    return { hits: [], results: 0, passages: 0, documents: 0, allTermsCount: 0, unmatched: terms };
  }
  if (!options.byDocument) {
    return rankedPassagesInSmallScope(db, catalog, stats, allowed, canonical, nameWeight, options);
  }

  const skipDocs = new Set<number>();
  for (const each of options.skip ?? []) {
    const idx = typeof each === "string" ? catalog.docIndex.get(each) : undefined;
    if (idx !== undefined) skipDocs.add(idx);
  }

  const match = corpusPresent.map((s) => s.quoted).join(" OR ");
  const coveredIdf = new Float64Array(docCount);
  const termCount = new Uint16Array(docCount);
  const termMask = new Uint32Array(docCount);
  const extraTerms = new Map<number, Set<number>>();
  const unmatchedSet = new Set(stats.filter((s) => s.pCount + s.nCount === 0).map((s) => s.term));
  const orderedUnmatched = () => terms.filter((t) => unmatchedSet.has(t));

  const markDocTerm = (c: number, termIdx: number, idf: number) => {
    if (termIdx < 30) {
      const bit = 1 << termIdx;
      if (((termMask[c] ?? 0) & bit) !== 0) return;
      termMask[c] = (termMask[c] ?? 0) | bit;
    } else {
      const set = extraTerms.get(c) ?? new Set<number>();
      if (set.has(termIdx)) return;
      set.add(termIdx);
      extraTerms.set(c, set);
    }
    coveredIdf[c] = (coveredIdf[c] ?? 0) + idf;
    termCount[c] = (termCount[c] ?? 0) + 1;
  };

  const selSeqIdf = new Map<number, number>();
  const selBestIdf = new Map<number, number>();
  const selBestSeq = new Map<number, number>();

  const scanTerm = (stat: TermStat, termIdx: number, collect?: Set<number>): boolean => {
    let any = false;
    if (stat.pCount > 0) {
      for (const row of db.all<{ rowid: number }>(
        "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ?",
        [stat.quoted],
      )) {
        const d = catalog.docOfSeq[row.rowid] ?? -1;
        if (d < 0 || (allowed && !allowed[d])) continue;
        const c = canonical[d] ?? -1;
        if (c < 0) continue;
        any = true;
        markDocTerm(c, termIdx, stat.idf);
        if (collect) {
          collect.add(c);
          if (d === c) {
            const pIdf = (selSeqIdf.get(row.rowid) ?? 0) + stat.idf;
            selSeqIdf.set(row.rowid, pIdf);
            const prevBest = selBestIdf.get(c) ?? 0;
            if (pIdf > prevBest) {
              selBestIdf.set(c, pIdf);
              selBestSeq.set(c, row.rowid);
            }
          }
        }
      }
    }
    if (stat.nCount > 0) {
      for (const row of db.all<{ rowid: number }>(
        "SELECT rowid FROM document_names_fts WHERE document_names_fts MATCH ?",
        [stat.quoted],
      )) {
        const d = catalog.docOfNameRow[row.rowid] ?? -1;
        if (d < 0 || (allowed && !allowed[d])) continue;
        const c = canonical[d] ?? -1;
        if (c < 0 || (catalog.firstSeqOfDoc[c] ?? -1) < 0) continue;
        any = true;
        markDocTerm(c, termIdx, stat.idf);
        collect?.add(c);
      }
    }
    return any;
  };

  const sorted = [...corpusPresent].sort((a, b) => a.pCount + a.nCount - (b.pCount + b.nCount));
  const { selective, common } = partitionTerms(sorted);

  const buildSelectiveResult = (
    pageDocs: number[],
    bestSeq: Map<number, number>,
    allTermsCount: number,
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
      if (seq === undefined || id === undefined) return [];
      return [{ seq, documentId: id, matched: matchedForPage.get(c) ?? 0 }];
    });
    return { hits, results, passages, documents, allTermsCount, unmatched: orderedUnmatched() };
  };

  if (selective.length > 0) {
    const candidates = new Set<number>();
    for (let i = 0; i < selective.length; i += 1) {
      const stat = selective[i];
      if (stat && !scanTerm(stat, i, candidates)) unmatchedSet.add(stat.term);
    }
    if (candidates.size > 0 && candidates.size <= MAX_SELECTIVE_CANDIDATES) {
      const candList = [...candidates];
      const maxCommonIdf = scanCommonForCandidates(
        db,
        catalog,
        common,
        candList,
        allowed,
        canonical,
        selective.length,
        markDocTerm,
        unmatchedSet,
      );
      const eligible = candList.filter((c) => !skipDocs.has(c));
      const strictlyAbove =
        common.length === 0
          ? eligible
          : eligible.filter((c) => (coveredIdf[c] ?? 0) > maxCommonIdf + 1e-6);
      const needed = options.offset + options.count;
      const allTermsCount =
        unmatchedSet.size > 0
          ? 0
          : candList.filter((c) => (termCount[c] ?? 0) === terms.length).length;
      if (common.length === 0 || strictlyAbove.length >= needed) {
        strictlyAbove.sort(
          (a, b) =>
            Math.round((coveredIdf[b] ?? 0) * IDF_SCALE) -
            Math.round((coveredIdf[a] ?? 0) * IDF_SCALE),
        );
        const cutoffBucket =
          needed > 0 && strictlyAbove.length >= needed
            ? Math.round((coveredIdf[strictlyAbove[needed - 1] ?? 0] ?? 0) * IDF_SCALE)
            : Number.NEGATIVE_INFINITY;
        const toScore = strictlyAbove.filter(
          (c) => Math.round((coveredIdf[c] ?? 0) * IDF_SCALE) >= cutoffBucket,
        );
        const { pageDocs, bestSeq } = pickPageDocs(
          db,
          catalog,
          corpusPresent,
          match,
          nameWeight,
          toScore,
          cutoffBucket,
          coveredIdf,
          selBestSeq,
          selBestIdf,
          allowed,
          canonical,
          options.offset,
          options.count,
        );
        return buildSelectiveResult(pageDocs, bestSeq, allTermsCount);
      }
      if (options.offset === 0 && strictlyAbove.length > 0 && common.length > 0) {
        const exclude = new Set<number>([...skipDocs, ...strictlyAbove]);
        const rem = options.count - strictlyAbove.length;
        const filler = findCommonFillerDocs(db, catalog, common, allowed, canonical, exclude, rem);
        if (filler.length >= rem) {
          for (const c of filler) coveredIdf[c] = maxCommonIdf;
          const combined = [...strictlyAbove, ...filler];
          const { pageDocs, bestSeq } = pickPageDocs(
            db,
            catalog,
            corpusPresent,
            match,
            nameWeight,
            combined,
            Math.round(maxCommonIdf * IDF_SCALE),
            coveredIdf,
            selBestSeq,
            selBestIdf,
            allowed,
            canonical,
            0,
            options.count,
          );
          return buildSelectiveResult(pageDocs, bestSeq, allTermsCount);
        }
      }
    }
  } else if (options.offset === 0 && unmatchedSet.size > 0 && corpusPresent.length >= 2) {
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
      const { pageDocs, bestSeq } = pickPageDocs(
        db,
        catalog,
        corpusPresent,
        match,
        nameWeight,
        filler,
        0,
        coveredIdf,
        selBestSeq,
        selBestIdf,
        allowed,
        canonical,
        0,
        options.count,
      );
      return buildSelectiveResult(pageDocs, bestSeq, 0);
    }
  }

  if (sorted.length >= 2) {
    const startIdx = selective.length > 0 ? selective.length : 0;
    const toScan = startIdx > 0 ? common : sorted;
    for (let i = 0; i < toScan.length; i += 1) {
      const stat = toScan[i];
      if (stat && !scanTerm(stat, startIdx + i)) unmatchedSet.add(stat.term);
    }
  } else if (allowed !== null) {
    const only = sorted[0];
    if (only && !termHeldInScope(db, catalog, only, allowed)) unmatchedSet.add(only.term);
  }

  return rankedPageFullScan({
    db,
    catalog,
    match,
    nameWeight,
    allowed,
    canonical,
    skipDocs,
    coveredIdf,
    termCount,
    useCoverage: sorted.length >= 2,
    termTotal: terms.length,
    unmatched: orderedUnmatched(),
    offset: options.offset,
    count: options.count,
  });
}
