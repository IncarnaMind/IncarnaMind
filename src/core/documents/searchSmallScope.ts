import type { Database } from "../storage";
import type { RankedHit, RankedPage } from "./search";
import type { PassageCatalog } from "./searchCatalog";
import { IDF_SCALE, type TermStat } from "./searchFastHelpers";

/** Small-scope (`byDocument: false`, <= 5 Documents): every matching Passage, ranked. */
export function rankedPassagesInSmallScope(
  db: Database,
  catalog: PassageCatalog,
  stats: readonly TermStat[],
  allowed: Uint8Array | null,
  canonical: Int32Array,
  nameWeight: number,
  options: { offset: number; count: number; skip?: readonly (string | number)[] },
): RankedPage {
  const skipSeqs = new Set(
    (options.skip ?? []).filter((each): each is number => typeof each === "number"),
  );
  const scopedDocs: number[] = [];
  for (let d = 0; d < catalog.docIds.length; d += 1) {
    if (!allowed || allowed[d]) scopedDocs.push(d);
  }
  const present = stats.filter((s) => s.pCount + s.nCount > 0);
  const match = present.map((s) => s.quoted).join(" OR ");
  const ranges: { d: string; l: number; h: number }[] = [];
  const docIdList: string[] = [];
  for (const d of scopedDocs) {
    const id = catalog.docIds[d];
    if (id === undefined) continue;
    docIdList.push(id);
    const low = catalog.minSeqOfDoc[d] ?? 2_147_483_647;
    const high = catalog.maxSeqOfDoc[d] ?? -1;
    if (high >= low) ranges.push({ d: id, l: low, h: high });
  }
  const rangesJson = JSON.stringify(ranges);
  const idsJson = JSON.stringify(docIdList);

  const nameScores = new Map<number, number>();
  if (docIdList.length > 0) {
    for (const row of db.all<{ id: string; score: number }>(
      `SELECT document_id AS id, ?2 * bm25(document_names_fts) AS score
       FROM document_names_fts
       WHERE document_names_fts MATCH ?1 AND document_id IN (SELECT value FROM json_each(?3))`,
      [match, nameWeight, idsJson],
    )) {
      const d = catalog.docIndex.get(row.id);
      if (d !== undefined) nameScores.set(d, row.score);
    }
  }

  const passageScores = new Map<number, number>();
  if (ranges.length > 0) {
    for (const row of db.all<{ seq: number; score: number }>(
      `WITH ranges(document_id, low, high) AS MATERIALIZED (
         SELECT json_extract(value, '$.d'), json_extract(value, '$.l'), json_extract(value, '$.h')
         FROM json_each(?2)
       )
       SELECT passages_own_fts.rowid AS seq, bm25(passages_own_fts) AS score
       FROM ranges r CROSS JOIN passages_own_fts
       WHERE passages_own_fts MATCH ?1 AND passages_own_fts.rowid BETWEEN r.low AND r.high`,
      [match, rangesJson],
    )) {
      const d = catalog.docOfSeq[row.seq] ?? -1;
      if (d >= 0 && (!allowed || allowed[d])) passageScores.set(row.seq, row.score);
    }
  }

  const unmatchedSet = new Set(stats.filter((s) => s.pCount + s.nCount === 0).map((s) => s.term));
  const docTerms = new Map<number, Set<number>>();
  const passageIdf = new Map<number, number>();
  const addDocTerm = (c: number, termIdx: number) => {
    let set = docTerms.get(c);
    if (!set) {
      set = new Set();
      docTerms.set(c, set);
    }
    set.add(termIdx);
  };
  for (let i = 0; i < present.length; i += 1) {
    const stat = present[i];
    if (!stat) continue;
    let foundAny = false;
    const nameDocs = new Set<number>();
    if (stat.nCount > 0 && docIdList.length > 0) {
      for (const row of db.all<{ id: string }>(
        `SELECT document_id AS id FROM document_names_fts
         WHERE document_names_fts MATCH ?1 AND document_id IN (SELECT value FROM json_each(?2))`,
        [stat.quoted, idsJson],
      )) {
        const d = catalog.docIndex.get(row.id);
        if (d === undefined) continue;
        const c = canonical[d] ?? -1;
        if (c < 0) continue;
        foundAny = true;
        nameDocs.add(c);
        addDocTerm(c, i);
      }
    }
    if (stat.pCount > 0 && ranges.length > 0) {
      for (const row of db.all<{ seq: number }>(
        `WITH ranges(document_id, low, high) AS MATERIALIZED (
           SELECT json_extract(value, '$.d'), json_extract(value, '$.l'), json_extract(value, '$.h')
           FROM json_each(?2)
         )
         SELECT passages_own_fts.rowid AS seq
         FROM ranges r CROSS JOIN passages_own_fts
         WHERE passages_own_fts MATCH ?1 AND passages_own_fts.rowid BETWEEN r.low AND r.high`,
        [stat.quoted, rangesJson],
      )) {
        const d = catalog.docOfSeq[row.seq] ?? -1;
        if (d < 0 || (allowed && !allowed[d])) continue;
        const c = canonical[d] ?? -1;
        if (c < 0) continue;
        foundAny = true;
        addDocTerm(c, i);
        if (d === c && !nameDocs.has(c)) {
          passageIdf.set(row.seq, (passageIdf.get(row.seq) ?? 0) + stat.idf);
        }
      }
    }
    if (!foundAny) unmatchedSet.add(stat.term);
    for (const c of nameDocs) {
      for (const seq of passageScores.keys()) {
        if (catalog.docOfSeq[seq] === c) {
          passageIdf.set(seq, (passageIdf.get(seq) ?? 0) + stat.idf);
        }
      }
    }
  }

  const matchedByDoc = new Map<number, number>();
  const matchedDocs = new Set<number>();
  const allHits: { seq: number; c: number; score: number; pos: number; cov: number }[] = [];
  for (const [seq, score] of passageScores) {
    const d = catalog.docOfSeq[seq] ?? -1;
    const c = canonical[d] ?? -1;
    if (c < 0) continue;
    matchedDocs.add(c);
    if (d !== c) continue;
    matchedByDoc.set(c, (matchedByDoc.get(c) ?? 0) + 1);
    if (!skipSeqs.has(seq)) {
      allHits.push({
        seq,
        c,
        score: score + (nameScores.get(c) ?? 0),
        pos: catalog.posOfSeq[seq] ?? 0,
        cov: Math.round((passageIdf.get(seq) ?? 0) * IDF_SCALE),
      });
    }
  }
  for (const [d, nScore] of nameScores) {
    const c = canonical[d] ?? -1;
    if (c < 0 || matchedDocs.has(c)) continue;
    const firstSeq = catalog.firstSeqOfDoc[c] ?? -1;
    if (firstSeq < 0) continue;
    matchedDocs.add(c);
    if (!skipSeqs.has(firstSeq)) {
      allHits.push({
        seq: firstSeq,
        c,
        score: nScore,
        pos: catalog.posOfSeq[firstSeq] ?? 0,
        cov: 0,
      });
    }
  }

  allHits.sort(
    (a, b) =>
      (present.length >= 2 ? b.cov - a.cov : 0) ||
      a.score - b.score ||
      a.pos - b.pos ||
      a.seq - b.seq,
  );
  const unmatched = stats.map((s) => s.term).filter((t) => unmatchedSet.has(t));
  const totalPassages = [...matchedByDoc.values()].reduce((s, n) => s + n, 0);
  const allTermsCount =
    unmatched.length > 0
      ? 0
      : [...matchedDocs].filter((c) => (docTerms.get(c)?.size ?? 0) === stats.length).length;
  const hits: RankedHit[] = allHits
    .slice(options.offset, options.offset + options.count)
    .flatMap((each) => {
      const id = catalog.docIds[each.c];
      return id === undefined
        ? []
        : [{ seq: each.seq, documentId: id, matched: matchedByDoc.get(each.c) ?? 0 }];
    });

  return {
    hits,
    results: allHits.length,
    passages: totalPassages,
    documents: matchedDocs.size,
    allTermsCount,
    unmatched,
  };
}
