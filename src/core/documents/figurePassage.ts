import { sentenceSpans } from "../../shared/sentences";
import { matchingTerms } from "../answers/citing";
import type { Database } from "../storage";
import { keywordTerms } from "./keywords";
import { ownTextAfter } from "./ownText";
import { queryTermSpecificity } from "./searchVocab";

/**
 * How many top matching Passages per Document `bestPassagesOf` inspects when looking for a
 * figure-bearing Passage that prose summaries outranked (#3989).
 */
export const FIGURE_CANDIDATE_POOL = 8;

const NUMBER_TOKEN = /\d+(?:[.,]\d+)*/g;
const HEADING_MARKER =
  /^(?:#+\s*)?(?:section|chapter|part|summary|executive\s+summary|slide|page|appendix|第)\s*\d+/i;
const LABEL_BEFORE_NUMBER =
  /(?:^|[\s([（【])(?:section|chapter|part|slide|page|appendix|ref|record|district|sector|branch|unit|division|region|zone|terminal|briefing|table|figure|fig\.?|item|step|phase|quarter|year|fy|line|route|depot|berth)\s*$/i;
const ZH_LABEL_BEFORE_NUMBER = /(?:分部|编号|附件|第)\s*$/;

/**
 * Whether `line` contains a numeric figure not already present as one of the query's own terms
 * and not an identifier/label like "Q4", "FY2025", "Ref 12-3", "Section 3", or "第3节".
 */
function hasAnswerFigure(line: string, queryNumbers: ReadonlySet<string>): boolean {
  const trimmed = line.trim();
  if (trimmed === "" || HEADING_MARKER.test(trimmed)) return false;
  for (const match of trimmed.matchAll(NUMBER_TOKEN)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const end = start + raw.length;
    const before = trimmed.slice(0, start);
    const after = trimmed.slice(end);
    // Reject alphanumeric codes (Q4, H2, FY25, v2) and hyphenated refs/dates (12-3, 2025-04-01).
    if (/[A-Za-z]$/.test(before) || /\d-$/.test(before) || /^-\d/.test(after)) continue;
    if (LABEL_BEFORE_NUMBER.test(before)) continue;
    if (/分部\s*$/.test(before)) continue;
    if (/第\s*$/.test(before) && /^\s*[章节页条期步季]/.test(after)) continue;
    if (ZH_LABEL_BEFORE_NUMBER.test(before) && /^\s*[章节页条期步季号批]/.test(after)) continue;
    const normalised = raw.replaceAll(",", "");
    if (!queryNumbers.has(raw) && !queryNumbers.has(normalised)) return true;
  }
  return false;
}

const ASCII_TERM = /^[a-z0-9]+$/;
const NON_ASCII = /[^\p{ASCII}]/u;

function lineMightMatch(line: string, terms: readonly string[], allAscii: boolean): boolean {
  if (!allAscii || NON_ASCII.test(line)) return true;
  const lower = line.toLowerCase();
  for (const term of terms) {
    if (lower.includes(term)) return true;
  }
  return false;
}

function fastMatchingTerms(terms: readonly string[], piece: string, allAscii: boolean): string[] {
  if (allAscii && !NON_ASCII.test(piece)) {
    const words = piece.toLowerCase().match(/[a-z0-9]+/g);
    if (!words) return [];
    const set = new Set(words);
    return terms.filter((term) => set.has(term));
  }
  return matchingTerms(terms, piece);
}

/**
 * Best eligible figure-bearing line/sentence of `text`: only lines holding at least `minCount`
 * query terms and (when non-empty) at least one exact word from `requiredTerms` compete, scored
 * by the sum of their query-word specificities.
 */
function bestFigureLineTerms(
  text: string,
  terms: readonly string[],
  queryNumbers: ReadonlySet<string>,
  allAscii: boolean,
  termIdf?: ReadonlyMap<string, number>,
  stopOnFirst = false,
  minCount = 0,
  requiredTerms?: ReadonlySet<string>,
): { score: number; count: number } {
  let best = { score: 0, count: 0 };
  const consider = (piece: string): boolean => {
    if (!hasAnswerFigure(piece, queryNumbers)) return false;
    if (!lineMightMatch(piece, terms, allAscii)) return false;
    const hit = fastMatchingTerms(terms, piece, allAscii);
    if (hit.length === 0 || hit.length < minCount) return false;
    if (requiredTerms && requiredTerms.size > 0 && !hit.some((term) => requiredTerms.has(term))) {
      return false;
    }
    let score = 0;
    for (const term of hit) score += termIdf?.get(term) ?? 1;
    if (score > best.score) best = { score, count: hit.length };
    return stopOnFirst;
  };
  for (const line of text.split(/\r?\n/)) {
    if (!hasAnswerFigure(line, queryNumbers)) continue;
    if (!lineMightMatch(line, terms, allAscii)) continue;
    if (line.includes("|") || line.includes("\t")) {
      if (consider(line)) return best;
      continue;
    }
    for (const span of sentenceSpans(line)) {
      if (consider(line.slice(span.from, span.to))) return best;
    }
  }
  return best;
}

function hasAnyNonQueryNumber(text: string, queryNumbers: ReadonlySet<string>): boolean {
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    const raw = match[0];
    if (!queryNumbers.has(raw) && !queryNumbers.has(raw.replaceAll(",", ""))) return true;
  }
  return false;
}

/** Raw Passage row passed from `bestPassagesOf` so `selectBestWithFigures` avoids re-querying `passages`. */
export interface RawPassageText {
  documentId: string;
  position: number;
  text: string;
}

/**
 * Given a Document's top matching Passage `seqs` (best BM25 first) and `most` slots (`>= 2`),
 * keeps slot 1 as the #1 ranked Passage. If none of the top `most` Passages holds a non-query
 * figure beside the query's terms, promotes the best figure-bearing Passage from `seqs.slice(most)`
 * into the last slot — only when its figure-bearing line/sentence still holds the most specific
 * query term of the displaced Passage, so generic-term numbers never evict exact matches (#3989).
 */
export function selectBestWithFigures(
  db: Database,
  query: string,
  candidatesByDoc: ReadonlyMap<string, readonly number[]>,
  most: number,
  preloadedOwnTexts?: ReadonlyMap<number, string>,
  termIdf?: ReadonlyMap<string, number> | (() => ReadonlyMap<string, number>),
  preloadedRaw?: ReadonlyMap<number, RawPassageText>,
): Map<string, number[]> {
  const selected = new Map<string, number[]>();
  const terms = keywordTerms(query);
  if (most < 2 || terms.length === 0) {
    for (const [docId, seqs] of candidatesByDoc) selected.set(docId, seqs.slice(0, most));
    return selected;
  }

  const needCheck: [string, readonly number[]][] = [];
  const topSeqsToLoad: number[] = [];
  for (const [docId, seqs] of candidatesByDoc) {
    if (seqs.length <= most) {
      selected.set(docId, seqs.slice(0, most));
    } else {
      needCheck.push([docId, seqs]);
      for (const seq of seqs.slice(0, most)) {
        if (!preloadedOwnTexts?.has(seq) && !preloadedRaw?.has(seq)) topSeqsToLoad.push(seq);
      }
    }
  }
  if (needCheck.length === 0) return selected;

  const queryNumbers = new Set(
    terms.flatMap((term) => [...term.matchAll(NUMBER_TOKEN)].map((m) => m[0].replaceAll(",", ""))),
  );
  const ownBySeq = new Map<number, string>(preloadedOwnTexts ?? []);
  const rawBySeq = new Map<number, RawPassageText>(preloadedRaw ?? []);
  const loadRows = (seqsToLoad: readonly number[]) => {
    if (seqsToLoad.length === 0) return;
    for (const row of db.all<{ seq: number; document_id: string; position: number; text: string }>(
      `SELECT seq, document_id, position, text FROM passages
       WHERE seq IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`,
      [JSON.stringify(seqsToLoad)],
    )) {
      rawBySeq.set(row.seq, {
        documentId: row.document_id,
        position: row.position,
        text: row.text,
      });
    }
  };
  const resolveOwn = (seqsToResolve: readonly number[]) => {
    const needPrev: { seq: number; raw: RawPassageText }[] = [];
    for (const seq of seqsToResolve) {
      if (ownBySeq.has(seq)) continue;
      const raw = rawBySeq.get(seq);
      if (!raw) continue;
      if (!hasAnyNonQueryNumber(raw.text, queryNumbers)) {
        ownBySeq.set(seq, "");
        continue;
      }
      if (raw.position <= 0) {
        ownBySeq.set(seq, raw.text);
      } else {
        needPrev.push({ seq, raw });
      }
    }
    if (needPrev.length === 0) return;
    const prevText = new Map<string, string>();
    for (const r of db.all<{ document_id: string; position: number; text: string }>(
      `WITH want(document_id, position) AS (
         SELECT json_extract(value, '$.d'), json_extract(value, '$.p') FROM json_each(?)
       )
       SELECT p.document_id, p.position, p.text
       FROM want w JOIN passages p
         ON p.document_id = w.document_id AND p.position = w.position AND p.deleted_at IS NULL`,
      [JSON.stringify(needPrev.map(({ raw }) => ({ d: raw.documentId, p: raw.position - 1 })))],
    )) {
      prevText.set(`${r.document_id}:${r.position}`, r.text);
    }
    for (const { seq, raw } of needPrev) {
      ownBySeq.set(
        seq,
        ownTextAfter(prevText.get(`${raw.documentId}:${raw.position - 1}`), raw.text),
      );
    }
  };

  loadRows(topSeqsToLoad);

  const allAscii = terms.every((t) => ASCII_TERM.test(t));
  const textOf = (seq: number) => ownBySeq.get(seq) ?? rawBySeq.get(seq)?.text ?? "";
  const minLineTerms = Math.min(2, terms.length);

  // Lazy second phase: only inspect `seqs.slice(most)` for Docs whose `top` lacks a figure,
  // and only strip overlap (`prev` Passage) for Passages that hold a non-query digit.
  const needExtra: [string, readonly number[]][] = [];
  const extraSeqsToLoad: number[] = [];
  const extraSeqsToResolve: number[] = [];
  for (const [docId, seqs] of needCheck) {
    const top = seqs.slice(0, most);
    if (
      top.some((seq) => {
        const text = textOf(seq);
        return (
          text !== "" &&
          bestFigureLineTerms(text, terms, queryNumbers, allAscii, undefined, true).score > 0
        );
      })
    ) {
      selected.set(docId, top);
      continue;
    }
    needExtra.push([docId, seqs]);
    for (const seq of seqs.slice(most)) {
      if (!ownBySeq.has(seq)) {
        if (!rawBySeq.has(seq)) extraSeqsToLoad.push(seq);
        extraSeqsToResolve.push(seq);
      }
    }
  }
  if (needExtra.length === 0) return selected;

  loadRows(extraSeqsToLoad);
  resolveOwn(extraSeqsToResolve);

  const idfMap =
    typeof termIdf === "function" ? termIdf() : (termIdf ?? queryTermSpecificity(db, terms));
  const mostSpecificTermsOf = (seq: number): Set<string> => {
    const text = textOf(seq);
    if (!text) return new Set();
    const held = fastMatchingTerms(terms, text, allAscii);
    if (held.length === 0) return new Set();
    let maxIdf = Number.NEGATIVE_INFINITY;
    for (const term of held) {
      const idf = idfMap.get(term) ?? 1;
      if (idf > maxIdf) maxIdf = idf;
    }
    const specific = new Set<string>();
    for (const term of held) {
      if ((idfMap.get(term) ?? 1) >= maxIdf - 1e-6) specific.add(term);
    }
    return specific;
  };

  for (const [docId, seqs] of needExtra) {
    const top = seqs.slice(0, most);
    const displaced = top[most - 1];
    const requiredTerms =
      displaced !== undefined ? mostSpecificTermsOf(displaced) : new Set<string>();
    let bestExtraSeq: number | null = null;
    let bestExtraScore = 0;
    for (const seq of seqs.slice(most)) {
      const text = textOf(seq);
      if (!text) continue;
      const m = bestFigureLineTerms(
        text,
        terms,
        queryNumbers,
        allAscii,
        idfMap,
        false,
        minLineTerms,
        requiredTerms,
      );
      if (m.score > bestExtraScore) {
        bestExtraScore = m.score;
        bestExtraSeq = seq;
      }
    }
    selected.set(docId, bestExtraSeq === null ? top : [...top.slice(0, most - 1), bestExtraSeq]);
  }
  return selected;
}
