import type { Database } from "../storage";
import { keywordTerms } from "./keywords";
import { type RankedPage, unmatchedTerms } from "./search";
import { hasLegacyOwnCached, passageCatalog } from "./searchCatalog";
import { buildAllowed } from "./searchFastHelpers";
import { termDocCountsBatch } from "./searchVocab";

const quoteTerm = (term: string) => `"${term.replaceAll('"', '""')}"`;

function unmatchedWithCounts(
  db: Database,
  terms: readonly string[],
  documentIds: readonly string[] | undefined,
  knownStamp?: string,
): { unmatched: string[]; counts: Map<string, { pCount: number; nCount: number }> } {
  if (terms.length === 0) return { unmatched: [], counts: new Map() };
  const catalog = passageCatalog(db, knownStamp);
  if (catalog.docIds.length === 0) return { unmatched: [...terms], counts: new Map() };
  const allowed = buildAllowed(catalog, documentIds);
  const pairs = terms.map((term) => ({ term, quoted: quoteTerm(term) }));
  const counts = termDocCountsBatch(db, pairs, allowed === null && !catalog.hasNonLiveRows);
  const missing: string[] = [];

  for (const { term, quoted } of pairs) {
    const { pCount, nCount } = counts.get(term) ?? { pCount: 0, nCount: 0 };
    if (pCount === 0 && nCount === 0) {
      missing.push(term);
      continue;
    }
    if (allowed === null && !catalog.hasNonLiveRows) continue;
    let held = false;
    if (pCount > 0) {
      for (const row of db.all<{ rowid: number }>(
        "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ?",
        [quoted],
      )) {
        const d = catalog.docOf(row.rowid);
        if (d >= 0 && (!allowed || allowed[d])) {
          held = true;
          break;
        }
      }
    }
    if (!held && nCount > 0) {
      for (const row of db.all<{ rowid: number }>(
        "SELECT rowid FROM document_names_fts WHERE document_names_fts MATCH ?",
        [quoted],
      )) {
        const d = catalog.docOfName(row.rowid);
        if (d >= 0 && (!allowed || allowed[d]) && (catalog.firstSeqOfDoc[d] ?? -1) >= 0) {
          held = true;
          break;
        }
      }
    }
    if (!held) missing.push(term);
  }
  return { unmatched: missing, counts };
}

/**
 * Fast exact check for query words held by no live in-scope Document (#3989).
 * Uses two batched `fts5vocab` queries when unscoped with no deleted/missing rows; otherwise
 * checks each term against live in-scope rows via `PassageCatalog`.
 */
export function unmatchedTermsFast(
  db: Database,
  query: string,
  documentIds: readonly string[] | undefined,
  knownStamp?: string,
): string[] {
  return unmatchedWithCounts(db, keywordTerms(query), documentIds, knownStamp).unmatched;
}

function singlePassageHoldsAll(
  db: Database,
  pairs: readonly { term: string; quoted: string }[],
  documentIds: readonly string[] | undefined,
  knownStamp?: string,
): boolean {
  const catalog = passageCatalog(db, knownStamp);
  if (catalog.docIds.length === 0) return false;
  const allowed = buildAllowed(catalog, documentIds);
  const andMatch = pairs.map((p) => p.quoted).join(" AND ");
  if (allowed === null && !catalog.hasNonLiveRows) {
    return (
      db.get<{ rowid: number }>(
        "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ? LIMIT 1",
        [andMatch],
      ) !== undefined
    );
  }
  for (const row of db.all<{ rowid: number }>(
    "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ?",
    [andMatch],
  )) {
    const d = catalog.docOf(row.rowid);
    if (d >= 0 && (!allowed || allowed[d])) return true;
  }
  return false;
}

function nameTokenSet(db: Database, docId: string): { text: string; tokens: Set<string> } {
  const text =
    db.get<{ text: string }>("SELECT text FROM document_names_fts WHERE document_id = ? LIMIT 1", [
      docId,
    ])?.text ?? "";
  return { text, tokens: new Set(text.split(" ").filter(Boolean)) };
}

function docHoldsTerms(
  db: Database,
  docId: string,
  low: number,
  high: number,
  pairs: readonly { term: string; quoted: string }[],
): boolean {
  const { text: nameText, tokens: nameTokens } = nameTokenSet(db, docId);
  const remaining: { term: string; quoted: string }[] = [];
  for (const p of pairs) {
    const inName = p.term.includes(" ")
      ? ` ${nameText} `.includes(` ${p.term} `)
      : nameTokens.has(p.term);
    if (!inName) remaining.push(p);
  }
  if (remaining.length === 0) return true;
  if (high < low) return false;
  if (remaining.length >= 2) {
    const allInOne = db.get<{ rowid: number }>(
      "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ? AND rowid BETWEEN ? AND ? LIMIT 1",
      [remaining.map((p) => p.quoted).join(" AND "), BigInt(low), BigInt(high)],
    );
    if (allInOne !== undefined) return true;
  }
  for (const p of remaining) {
    const inBody = db.get<{ rowid: number }>(
      "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ? AND rowid BETWEEN ? AND ? LIMIT 1",
      [p.quoted, BigInt(low), BigInt(high)],
    );
    if (inBody === undefined) return false;
  }
  return true;
}

function anyDocumentHoldsAllSplit(
  db: Database,
  terms: readonly string[],
  documentIds: readonly string[] | undefined,
  pageDocIds: readonly string[],
  knownCounts?: ReadonlyMap<string, { pCount: number; nCount: number }>,
  knownStamp?: string,
): boolean {
  const catalog = passageCatalog(db, knownStamp);
  if (catalog.docIds.length === 0) return false;
  const allowed = buildAllowed(catalog, documentIds);
  const pairs = terms.map((term) => ({ term, quoted: quoteTerm(term) }));
  const counts = knownCounts ?? termDocCountsBatch(db, pairs);

  let rarestIdx = 0;
  let rarestCount = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pairs.length; i += 1) {
    const c = counts.get(pairs[i]?.term ?? "");
    const freq = c ? c.pCount + c.nCount : Number.POSITIVE_INFINITY;
    if (freq < rarestCount) {
      rarestCount = freq;
      rarestIdx = i;
    }
  }

  const checkDoc = (
    d: number,
    checkPairs: readonly { term: string; quoted: string }[],
  ): boolean => {
    const id = catalog.docIds[d];
    if (id === undefined || (catalog.firstSeqOfDoc[d] ?? -1) < 0) return false;
    const low = catalog.minSeqOfDoc[d] ?? 2_147_483_647;
    const high = catalog.maxSeqOfDoc[d] ?? -1;
    return docHoldsTerms(db, id, low, high, checkPairs);
  };
  const checked = new Set<number>();

  // When the rarest term matches many Passages, check the current page's Docs first.
  if (rarestCount > 12) {
    for (const id of pageDocIds) {
      const d = catalog.docIndex.get(id);
      if (d !== undefined && (!allowed || allowed[d])) {
        checked.add(d);
        if (checkDoc(d, pairs)) return true;
      }
    }
  }

  const rarestQuoted = pairs[rarestIdx]?.quoted ?? "";
  const restPairs = pairs.filter((_, idx) => idx !== rarestIdx);
  const tryDoc = (d: number): boolean => {
    if (d < 0 || checked.has(d) || (allowed && !allowed[d])) return false;
    checked.add(d);
    return checkDoc(d, restPairs);
  };

  for (const row of db.all<{ rowid: number }>(
    "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ?",
    [rarestQuoted],
  )) {
    if (tryDoc(catalog.docOf(row.rowid))) return true;
  }
  for (const row of db.all<{ rowid: number }>(
    "SELECT rowid FROM document_names_fts WHERE document_names_fts MATCH ?",
    [rarestQuoted],
  )) {
    if (tryDoc(catalog.docOfName(row.rowid))) return true;
  }
  return false;
}

/**
 * Whether at least one live in-scope Document holds every distinct query word (across its own
 * Passages and name), for the Box 4 split-match note (#3989). Never counts deleted Documents.
 */
export function anyDocumentHoldsAll(
  db: Database,
  terms: readonly string[],
  documentIds: readonly string[] | undefined,
  pageDocIds: readonly string[],
  knownStamp?: string,
): boolean {
  if (terms.length < 2) return true;
  const pairs = terms.map((term) => ({ term, quoted: quoteTerm(term) }));
  if (singlePassageHoldsAll(db, pairs, documentIds, knownStamp)) return true;
  return anyDocumentHoldsAllSplit(db, terms, documentIds, pageDocIds, undefined, knownStamp);
}

/** Exact `unmatched` terms and `allTermsCount` (0 or 1+) for a `SearchPage` (#3989). */
export function searchPageFacts(
  db: Database,
  query: string,
  scope: readonly string[] | undefined,
  rest: Pick<RankedPage, "unmatched" | "allTermsCount" | "documents">,
  pagePassages: readonly { documentId: string }[],
  knownStamp?: string,
): { unmatched: string[]; allTermsCount?: number } {
  const queryTerms = keywordTerms(query);
  if (rest.unmatched !== undefined && rest.allTermsCount !== undefined) {
    return { unmatched: rest.unmatched, allTermsCount: rest.allTermsCount };
  }
  if (rest.documents === 0) {
    return {
      unmatched: rest.unmatched ?? queryTerms,
      ...(queryTerms.length >= 2 ? { allTermsCount: 0 } : {}),
    };
  }
  if (queryTerms.length <= 1) {
    return { unmatched: rest.unmatched ?? [] };
  }
  const legacy = hasLegacyOwnCached(db, knownStamp);
  if (legacy) {
    const unmatched = rest.unmatched ?? unmatchedTerms(db, query, scope);
    return unmatched.length > 0 ? { unmatched, allTermsCount: 0 } : { unmatched };
  }
  // Fast path (~0.05 ms): if one live in-scope Passage holds every term, both facts are proven.
  const pairs = queryTerms.map((term) => ({ term, quoted: quoteTerm(term) }));
  if (
    rest.unmatched === undefined &&
    rest.allTermsCount === undefined &&
    singlePassageHoldsAll(db, pairs, scope, knownStamp)
  ) {
    return { unmatched: [], allTermsCount: 1 };
  }
  const computed =
    rest.unmatched !== undefined
      ? { unmatched: rest.unmatched, counts: undefined }
      : unmatchedWithCounts(db, queryTerms, scope, knownStamp);
  if (rest.allTermsCount !== undefined) {
    return { unmatched: computed.unmatched, allTermsCount: rest.allTermsCount };
  }
  if (computed.unmatched.length > 0) return { unmatched: computed.unmatched, allTermsCount: 0 };
  const pageDocIds = [...new Set(pagePassages.map((p) => p.documentId))];
  const holdsAll =
    rest.unmatched !== undefined && singlePassageHoldsAll(db, pairs, scope, knownStamp)
      ? true
      : anyDocumentHoldsAllSplit(db, queryTerms, scope, pageDocIds, computed.counts, knownStamp);
  return { unmatched: computed.unmatched, allTermsCount: holdsAll ? 1 : 0 };
}
