/**
 * Check-scoped keyword ranking (#4346): scores matching Passages of the Check's in-scope
 * Documents using term weights from those matching candidate Documents rather than the whole
 * Library, with mild Passage length normalization so short stubs do not crowd out full Passages
 * holding the sentence's figures and names before the Document cap is applied.
 */
import { normaliseText } from "../../shared/text";
import type { Database } from "../storage";
import { keywordQuery, keywordTerms, keywordText } from "./keywords";
import { DOCUMENT_NAME_WEIGHT } from "./search";
import { documentDataStamp, type PassageCatalog, passageCatalog } from "./searchCatalog";

/** Standard Okapi BM25 term-frequency saturation constant, matching SQLite FTS5. */
export const CHECK_BM25_K1 = 1.2;

/**
 * Mild length normalization chosen in the flat zero-miss stretch [0, 0.2] (far below FTS5's 0.75
 * whole-document default, which over-boosts short stubs against fixed-window Passages).
 */
export const CHECK_BM25_B = 0.2;

/** Distinct in-scope Documents compared before the Check Document cap is applied. */
const MAX_CANDIDATE_DOCUMENTS = 30;

/** Top matching Passages kept per candidate Document for scoring. */
const PASSAGES_PER_CANDIDATE_DOCUMENT = 6;

/** Bounded per-Database token cache for repeated Passages across a multi-sentence Check. */
const MAX_TOKEN_CACHE_ENTRIES = 512;

const NEEDS_SEGMENTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const COMBINING_MARKS = /\p{M}/gu;
const HAS_NON_ASCII = /[^\p{ASCII}]/u;
const TOKEN_RE = /[\p{L}\p{N}]+/gu;
const ASCII_WORD_RE = /[a-z0-9]+/g;

const tokenCaches = new WeakMap<
  Database,
  { stamp: string; entries: Map<number, readonly string[]> }
>();

function cachedTokens(
  db: Database,
  stamp: string,
  key: number,
  compute: () => readonly string[],
): readonly string[] {
  let bucket = tokenCaches.get(db);
  if (!bucket || bucket.stamp !== stamp) {
    bucket = { stamp, entries: new Map() };
    tokenCaches.set(db, bucket);
  }
  const hit = bucket.entries.get(key);
  if (hit !== undefined) {
    bucket.entries.delete(key);
    bucket.entries.set(key, hit);
    return hit;
  }
  const value = compute();
  if (bucket.entries.size >= MAX_TOKEN_CACHE_ENTRIES) {
    const oldest = bucket.entries.keys().next().value;
    if (oldest !== undefined) bucket.entries.delete(oldest);
  }
  bucket.entries.set(key, value);
  return value;
}

function foldWordTokens(text: string): string[] {
  if (!HAS_NON_ASCII.test(text)) return text.toLowerCase().match(ASCII_WORD_RE) ?? [];
  const folded = normaliseText(text).normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();
  return folded.match(HAS_NON_ASCII.test(folded) ? TOKEN_RE : ASCII_WORD_RE) ?? [];
}

function tokensFor(text: string): string[] {
  if (!NEEDS_SEGMENTER.test(text)) return foldWordTokens(text);
  const segmented = keywordText(text).normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();
  return segmented.match(TOKEN_RE) ?? [];
}

function countOccurrences(tokens: readonly string[], phrase: readonly string[]): number {
  const length = phrase.length;
  if (length === 0) return 0;
  if (length === 1) {
    const target = phrase[0];
    let count = 0;
    for (let i = 0; i < tokens.length; i += 1) if (tokens[i] === target) count += 1;
    return count;
  }
  let count = 0;
  for (let i = 0; i <= tokens.length - length; i += 1) {
    let matched = true;
    for (let j = 0; j < length; j += 1) {
      if (tokens[i + j] !== phrase[j]) {
        matched = false;
        break;
      }
    }
    if (matched) count += 1;
  }
  return count;
}

interface QueryTermTokens {
  readonly term: string;
  readonly tokens: readonly string[];
}

function bm25Sum(
  tokens: readonly string[],
  avgdl: number,
  terms: readonly QueryTermTokens[],
  idfByTerm: ReadonlyMap<string, number>,
): { score: number; matched: boolean } {
  let score = 0;
  let matched = false;
  const norm = 1 - CHECK_BM25_B + CHECK_BM25_B * (tokens.length / Math.max(1, avgdl));
  for (const { term, tokens: phrase } of terms) {
    const tf = countOccurrences(tokens, phrase);
    if (tf <= 0) continue;
    matched = true;
    const idf = idfByTerm.get(term) ?? 0;
    score += idf * ((tf * (CHECK_BM25_K1 + 1)) / (tf + CHECK_BM25_K1 * norm));
  }
  return { score, matched };
}

function smoothIdf(total: number, df: number): number {
  return Math.log(1 + (total - df + 0.5) / (df + 0.5));
}

interface CandidateHit {
  seq: number;
  score: number;
}

function insertBounded(list: CandidateHit[], seq: number, score: number): void {
  if (list.length < PASSAGES_PER_CANDIDATE_DOCUMENT) {
    list.push({ seq, score });
  } else {
    const tail = list[list.length - 1];
    if (!tail || score >= tail.score) return;
    list[list.length - 1] = { seq, score };
  }
  for (let i = list.length - 1; i > 0; i -= 1) {
    const cur = list[i];
    const prev = list[i - 1];
    if (!cur || !prev || cur.score >= prev.score) break;
    list[i - 1] = cur;
    list[i] = prev;
  }
}

function inScopeOwners(cat: PassageCatalog, scopeMask: Uint8Array | null): Int32Array | null {
  if (!cat.hasDuplicates) return null;
  const n = cat.docIds.length;
  const ownerOf = new Int32Array(n);
  const seenHash = new Map<string, number>();
  for (let d = 0; d < n; d += 1) {
    const usable = (scopeMask === null || scopeMask[d] !== 0) && (cat.firstSeqOfDoc[d] ?? -1) >= 0;
    const hash = usable ? cat.contentHashOfDoc[d] : null;
    if (!hash) {
      ownerOf[d] = d;
      continue;
    }
    const existing = seenHash.get(hash);
    ownerOf[d] = existing ?? d;
    if (existing === undefined) seenHash.set(hash, d);
  }
  return ownerOf;
}

function gatherCandidates(
  db: Database,
  match: string,
  cat: PassageCatalog,
  documentIds: readonly string[] | undefined,
): { docIds: string[]; seqs: number[] } {
  const n = cat.docIds.length;
  let scopeMask: Uint8Array | null = null;
  if (documentIds !== undefined) {
    scopeMask = new Uint8Array(n);
    for (const id of documentIds) {
      const idx = cat.docIndex.get(id);
      if (idx !== undefined) scopeMask[idx] = 1;
    }
  }
  // Deduplicate identical files within scope so copies neither inflate df nor consume candidate slots.
  const ownerOf = inScopeOwners(cat, scopeMask);
  const nameScore = new Float64Array(n);
  const nameTouched: number[] = [];
  const onName = (rowid: number, score: number): void => {
    const d = cat.docOfName(rowid);
    if (d < 0 || (scopeMask !== null && scopeMask[d] === 0)) return;
    const owner = ownerOf ? (ownerOf[d] ?? d) : d;
    const weighted = DOCUMENT_NAME_WEIGHT * score;
    const known = nameScore[owner] ?? 0;
    if (known === 0) nameTouched.push(owner);
    if (weighted < known) nameScore[owner] = weighted;
  };

  const bestDocScore = new Float64Array(n);
  const docSeen = new Uint8Array(n);
  const touchedDocs: number[] = [];
  const topByDoc = new Map<number, CandidateHit[]>();
  const record = (owner: number, seq: number, score: number): void => {
    if (docSeen[owner] === 0) {
      docSeen[owner] = 1;
      bestDocScore[owner] = score;
      touchedDocs.push(owner);
      topByDoc.set(owner, [{ seq, score }]);
      return;
    }
    if (score < (bestDocScore[owner] ?? 0)) bestDocScore[owner] = score;
    const list = topByDoc.get(owner);
    if (list) insertBounded(list, seq, score);
  };
  const onPassage = (seq: number, rawScore: number): void => {
    const d = cat.docOf(seq);
    if (d < 0 || (scopeMask !== null && scopeMask[d] === 0)) return;
    if (ownerOf && ownerOf[d] !== d) return;
    record(d, seq, rawScore + (nameScore[d] ?? 0));
  };

  const nameSql =
    "SELECT rowid, bm25(document_names_fts) AS score FROM document_names_fts WHERE document_names_fts MATCH ?";
  const passageSql =
    "SELECT rowid AS seq, bm25(passages_fts) AS score FROM passages_fts WHERE passages_fts MATCH ?";
  if (db.eachRow) {
    db.eachRow(nameSql, [match], (row) => onName(Number(row[0]), Number(row[1])));
    db.eachRow(passageSql, [match], (row) => onPassage(Number(row[0]), Number(row[1])));
  } else {
    for (const r of db.all<{ rowid: number; score: number }>(nameSql, [match]))
      onName(r.rowid, r.score);
    for (const r of db.all<{ seq: number; score: number }>(passageSql, [match]))
      onPassage(r.seq, r.score);
  }
  for (const owner of nameTouched) {
    if (docSeen[owner] !== 0) continue;
    const firstSeq = cat.firstSeqOfDoc[owner] ?? -1;
    if (firstSeq >= 0) record(owner, firstSeq, nameScore[owner] ?? 0);
  }

  touchedDocs.sort((a, b) => (bestDocScore[a] ?? 0) - (bestDocScore[b] ?? 0) || a - b);
  const docIds: string[] = [];
  const seqs: number[] = [];
  for (const d of touchedDocs.slice(0, MAX_CANDIDATE_DOCUMENTS)) {
    const id = cat.docIds[d];
    if (id === undefined) continue;
    docIds.push(id);
    for (const hit of topByDoc.get(d) ?? []) seqs.push(hit.seq);
  }
  return { docIds, seqs };
}

/**
 * Ranks live Passages for a Check sentence within `documentIds` (or the whole Library when
 * omitted) using one BM25 scoring function with weights from the matching in-scope candidate
 * Documents, returning up to `limit` Passage `seq`s best first.
 */
export function checkKeywordSearch(
  db: Database,
  query: string,
  limit: number,
  documentIds?: readonly string[],
): number[] {
  if (limit <= 0 || (documentIds !== undefined && documentIds.length === 0)) return [];
  const match = keywordQuery(query);
  const terms = keywordTerms(query);
  if (!match || terms.length === 0) return [];

  const stamp = documentDataStamp(db);
  const cat = passageCatalog(db, stamp);
  const { docIds, seqs } = gatherCandidates(db, match, cat, documentIds);
  if (docIds.length === 0 || seqs.length === 0) return [];

  const rows = db.all<{ seq: number; documentId: string; position: number; text: string }>(
    "SELECT seq, document_id AS documentId, position, text FROM passages WHERE seq IN (SELECT value FROM json_each(?))",
    [JSON.stringify(seqs)],
  );
  const nameRows = db.all<{ documentId: string; text: string }>(
    "SELECT document_id AS documentId, text FROM document_names_fts WHERE document_id IN (SELECT value FROM json_each(?))",
    [JSON.stringify(docIds)],
  );

  const termTokens: QueryTermTokens[] = terms.map((term) => ({
    term,
    tokens: tokensFor(term),
  }));
  const tokenized = rows.map((row) => ({
    ...row,
    tokens: cachedTokens(db, stamp, row.seq, () => tokensFor(row.text)),
  }));
  const byDoc = new Map<string, typeof tokenized>();
  let totalPassageTokens = 0;
  for (const passage of tokenized) {
    totalPassageTokens += passage.tokens.length;
    const list = byDoc.get(passage.documentId) ?? [];
    list.push(passage);
    byDoc.set(passage.documentId, list);
  }
  const avgdl = totalPassageTokens / Math.max(1, tokenized.length);

  const textIdf = new Map<string, number>();
  for (const { term, tokens } of termTokens) {
    let df = 0;
    for (const id of docIds) {
      if ((byDoc.get(id) ?? []).some((p) => countOccurrences(p.tokens, tokens) > 0)) df += 1;
    }
    textIdf.set(term, smoothIdf(docIds.length, df));
  }

  const tokenizedNames = nameRows.map((row) => ({
    documentId: row.documentId,
    tokens: foldWordTokens(row.text),
  }));
  const nameCount = Math.max(1, tokenizedNames.length);
  const avgNameLen = tokenizedNames.reduce((sum, each) => sum + each.tokens.length, 0) / nameCount;
  const nameIdf = new Map<string, number>();
  for (const { term, tokens } of termTokens) {
    let df = 0;
    for (const each of tokenizedNames) if (countOccurrences(each.tokens, tokens) > 0) df += 1;
    nameIdf.set(term, smoothIdf(nameCount, df));
  }
  const nameScores = new Map<string, number>();
  for (const each of tokenizedNames) {
    const { score } = bm25Sum(each.tokens, avgNameLen, termTokens, nameIdf);
    if (score > 0) nameScores.set(each.documentId, DOCUMENT_NAME_WEIGHT * score);
  }

  const scored: { seq: number; position: number; score: number }[] = [];
  for (const passage of tokenized) {
    const { score, matched } = bm25Sum(passage.tokens, avgdl, termTokens, textIdf);
    const nameBonus = nameScores.get(passage.documentId) ?? 0;
    if (matched || nameBonus > 0) {
      scored.push({ seq: passage.seq, position: passage.position, score: score + nameBonus });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.position - b.position || a.seq - b.seq);
  return scored.slice(0, limit).map((each) => each.seq);
}
