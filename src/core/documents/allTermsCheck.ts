import type { Database } from "../storage";
import { keywordTerms } from "./keywords";
import { type RankedPage, unmatchedTerms } from "./search";
import { hasLegacyOwnCached, type PassageCatalog, passageCatalog } from "./searchCatalog";
import { termDocCountsBatch } from "./searchVocab";

const quoteTerm = (term: string) => `"${term.replaceAll('"', '""')}"`;

/**
 * Maximum distinct candidate Documents checked when proving no single Document holds every query
 * word across its Passages and name (#3989). Past this cap the check stops and the note does not
 * make the split-match claim, so common-word question queries stay bounded.
 */
export const SPLIT_CHECK_MAX_DOCS = 100;
const SPLIT_CHECK_MAX_ROWS = SPLIT_CHECK_MAX_DOCS * 4;

function buildAllowed(
  catalog: PassageCatalog,
  documentIds: readonly string[] | undefined,
): Uint8Array | null {
  if (documentIds === undefined) return null;
  const allowed = new Uint8Array(catalog.docIds.length);
  for (const id of documentIds) {
    const idx = catalog.docIndex.get(id);
    if (idx !== undefined) allowed[idx] = 1;
  }
  return allowed;
}

/**
 * Fast exact check for query words held by no live in-scope Document (#3989).
 * Uses batched `fts5vocab` queries when unscoped with no deleted/missing rows; otherwise
 * checks each term against live in-scope rows via `PassageCatalog`.
 */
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
  docOf: (seq: number) => number,
  docIndex: number,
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
  for (const p of remaining) {
    const hits = db.all<{ rowid: number }>(
      "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ? AND rowid BETWEEN ? AND ?",
      [p.quoted, BigInt(low), BigInt(high)],
    );
    if (!hits.some((row) => docOf(row.rowid) === docIndex)) return false;
  }
  return true;
}

/**
 * Checks whether any live in-scope Document holds every query word across its Passages and name,
 * looking at no more than `SPLIT_CHECK_MAX_DOCS` candidate Documents (#3989). Returns `undefined`
 * past the cap so the search note never makes an unproven split-match claim or slows down
 * common-word question queries.
 */
function anyDocumentHoldsAllSplit(
  db: Database,
  terms: readonly string[],
  documentIds: readonly string[] | undefined,
  pageDocIds: readonly string[],
  knownCounts?: ReadonlyMap<string, { pCount: number; nCount: number }>,
  knownStamp?: string,
): boolean | undefined {
  const catalog = passageCatalog(db, knownStamp);
  if (catalog.docIds.length === 0) return false;
  const allowed = buildAllowed(catalog, documentIds);
  const pairs = terms.map((term) => ({ term, quoted: quoteTerm(term) }));
  const counts = knownCounts ?? termDocCountsBatch(db, pairs);

  const freqOf = (term: string) => {
    const c = counts.get(term);
    return c ? c.pCount + c.nCount : Number.POSITIVE_INFINITY;
  };
  const ordered = [...pairs].sort((a, b) => freqOf(a.term) - freqOf(b.term));
  const rarest = ordered[0];
  if (!rarest) return true;
  const rarestPCount = counts.get(rarest.term)?.pCount ?? Number.POSITIVE_INFINITY;
  const restPairs = ordered.slice(1);

  const checkDoc = (
    d: number,
    checkPairs: readonly { term: string; quoted: string }[],
  ): boolean => {
    const id = catalog.docIds[d];
    if (id === undefined || (catalog.firstSeqOfDoc[d] ?? -1) < 0) return false;
    const low = catalog.minSeqOfDoc[d] ?? 2_147_483_647;
    const high = catalog.maxSeqOfDoc[d] ?? -1;
    return docHoldsTerms(db, catalog.docOf, d, id, low, high, checkPairs);
  };
  const checked = new Set<number>();

  if (documentIds !== undefined && documentIds.length <= SPLIT_CHECK_MAX_DOCS) {
    for (const id of documentIds) {
      const d = catalog.docIndex.get(id);
      if (d === undefined || checked.has(d)) continue;
      checked.add(d);
      if (checkDoc(d, ordered)) return true;
    }
    return false;
  }

  for (const id of pageDocIds) {
    const d = catalog.docIndex.get(id);
    if (d !== undefined && (!allowed || allowed[d]) && !checked.has(d)) {
      checked.add(d);
      if (checkDoc(d, ordered)) return true;
    }
  }

  if (allowed === null && !catalog.hasNonLiveRows && rarestPCount > SPLIT_CHECK_MAX_ROWS) {
    return undefined;
  }

  const collectTermDocs = (quoted: string, maxNewDocs?: number): Set<number> | null => {
    const out = new Set<number>();
    const add = (d: number): boolean => {
      if (d < 0 || (allowed && !allowed[d]) || (catalog.firstSeqOfDoc[d] ?? -1) < 0) return true;
      if (maxNewDocs !== undefined) {
        if (checked.has(d) || out.has(d)) return true;
        if (checked.size + out.size >= maxNewDocs) return false;
      }
      out.add(d);
      return true;
    };
    const pRows = db.all<{ rowid: number }>(
      "SELECT rowid FROM passages_own_fts WHERE passages_own_fts MATCH ? LIMIT ?",
      [quoted, BigInt(SPLIT_CHECK_MAX_ROWS + 1)],
    );
    if (pRows.length > SPLIT_CHECK_MAX_ROWS) return null;
    for (const row of pRows) if (!add(catalog.docOf(row.rowid))) return null;
    const nRows = db.all<{ rowid: number }>(
      "SELECT rowid FROM document_names_fts WHERE document_names_fts MATCH ? LIMIT ?",
      [quoted, BigInt(SPLIT_CHECK_MAX_ROWS + 1)],
    );
    if (nRows.length > SPLIT_CHECK_MAX_ROWS) return null;
    for (const row of nRows) if (!add(catalog.docOfName(row.rowid))) return null;
    return out;
  };

  const candidates = collectTermDocs(rarest.quoted, SPLIT_CHECK_MAX_DOCS);
  if (candidates === null) return undefined;
  if (candidates.size === 0) return false;

  const hugePairs: { term: string; quoted: string }[] = [];
  for (const pair of restPairs) {
    const pairPCount = counts.get(pair.term)?.pCount ?? Number.POSITIVE_INFINITY;
    const held = pairPCount <= SPLIT_CHECK_MAX_ROWS ? collectTermDocs(pair.quoted) : null;
    if (held === null) {
      hugePairs.push(pair);
      continue;
    }
    for (const d of candidates) if (!held.has(d)) candidates.delete(d);
    if (candidates.size === 0) return false;
  }
  if (hugePairs.length === 0) return true;
  for (const d of candidates) if (checkDoc(d, hugePairs)) return true;
  return false;
}

/** Exact `unmatched` terms and bounded `allTermsCount` (0, 1+, or omitted when capped) for a `SearchPage` (#3989). */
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
  if (holdsAll === undefined) return { unmatched: computed.unmatched };
  return { unmatched: computed.unmatched, allTermsCount: holdsAll ? 1 : 0 };
}
