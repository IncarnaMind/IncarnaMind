import { sentenceSpans } from "../../shared/sentences";
import { matchingTerms } from "../answers/citing";
import type { Database } from "../storage";
import { keywordTerms } from "./keywords";
import { ownTextAfter } from "./ownText";

/**
 * How many top matching Passages per Document `bestPassagesOf` inspects when looking for a
 * figure-bearing Passage that prose summaries outranked (#3989).
 */
export const FIGURE_CANDIDATE_POOL = 8;

const NUMBER_TOKEN = /\d+(?:[.,]\d+)*/g;
const HEADING_MARKER =
  /^(?:#+\s*)?(?:section|chapter|part|summary|executive\s+summary|slide|page|appendix|第)\s*\d+/i;
const LABEL_BEFORE_NUMBER =
  /(?:^|[\s([（【])(?:section|chapter|part|slide|page|appendix|ref|record|district|table|figure|fig\.?|item|step|phase|quarter|year|fy|line|route|depot|berth)\s*$/i;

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
    if (/第\s*$/.test(before) && /^\s*[章节页条期步]/.test(after)) continue;
    const normalised = raw.replaceAll(",", "");
    if (!queryNumbers.has(raw) && !queryNumbers.has(normalised)) return true;
  }
  return false;
}

/**
 * Best figure-bearing line/sentence of `text`: returns its matching query terms, prioritizing the
 * line with the highest IDF sum (or most distinct matched terms when IDFs are omitted).
 */
function bestFigureLineTerms(
  text: string,
  terms: readonly string[],
  queryNumbers: ReadonlySet<string>,
  termIdf?: ReadonlyMap<string, number>,
): { score: number; maxIdf: number; count: number } {
  let best = { score: 0, maxIdf: 0, count: 0 };
  const consider = (piece: string) => {
    if (!hasAnswerFigure(piece, queryNumbers)) return;
    const hit = matchingTerms(terms, piece);
    if (hit.length === 0) return;
    let score = 0;
    let maxIdf = 0;
    for (const term of hit) {
      const idf = termIdf?.get(term) ?? 1;
      score += idf;
      if (idf > maxIdf) maxIdf = idf;
    }
    if (score > best.score) best = { score, maxIdf, count: hit.length };
  };
  for (const line of text.split(/\r?\n/)) {
    if (!hasAnswerFigure(line, queryNumbers)) continue;
    if (matchingTerms(terms, line).length === 0) continue;
    if (line.includes("|") || line.includes("\t")) {
      consider(line);
      continue;
    }
    for (const span of sentenceSpans(line)) {
      consider(line.slice(span.from, span.to));
    }
  }
  return best;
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
  termIdf?: ReadonlyMap<string, number>,
): Map<string, number[]> {
  const selected = new Map<string, number[]>();
  const terms = keywordTerms(query);
  if (most < 2 || terms.length === 0) {
    for (const [docId, seqs] of candidatesByDoc) selected.set(docId, seqs.slice(0, most));
    return selected;
  }

  const needCheck: [string, readonly number[]][] = [];
  const seqsToLoad: number[] = [];
  for (const [docId, seqs] of candidatesByDoc) {
    if (seqs.length <= most) {
      selected.set(docId, seqs.slice(0, most));
    } else {
      needCheck.push([docId, seqs]);
      for (const seq of seqs) {
        if (!preloadedOwnTexts?.has(seq)) seqsToLoad.push(seq);
      }
    }
  }
  if (needCheck.length === 0) return selected;

  const queryNumbers = new Set(
    terms.flatMap((term) => [...term.matchAll(NUMBER_TOKEN)].map((m) => m[0].replaceAll(",", ""))),
  );
  const ownBySeq = new Map<number, string>(preloadedOwnTexts ?? []);
  if (seqsToLoad.length > 0) {
    const rows = db.all<{ seq: number; document_id: string; position: number; text: string }>(
      `SELECT seq, document_id, position, text FROM passages
       WHERE seq IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`,
      [JSON.stringify(seqsToLoad)],
    );
    const prevKeys = rows.filter((row) => row.position > 0);
    const prevText = new Map<string, string>();
    if (prevKeys.length > 0) {
      const prevRows = db.all<{ document_id: string; position: number; text: string }>(
        `WITH want(document_id, position) AS (
           SELECT json_extract(value, '$.d'), json_extract(value, '$.p') FROM json_each(?)
         )
         SELECT p.document_id, p.position, p.text
         FROM want w JOIN passages p
           ON p.document_id = w.document_id AND p.position = w.position AND p.deleted_at IS NULL`,
        [JSON.stringify(prevKeys.map((r) => ({ d: r.document_id, p: r.position - 1 })))],
      );
      for (const r of prevRows) prevText.set(`${r.document_id}:${r.position}`, r.text);
    }
    for (const row of rows) {
      const prev =
        row.position > 0 ? prevText.get(`${row.document_id}:${row.position - 1}`) : undefined;
      ownBySeq.set(row.seq, ownTextAfter(prev, row.text));
    }
  }

  const figureMatch = (seq: number) => {
    const own = ownBySeq.get(seq);
    return own
      ? bestFigureLineTerms(own, terms, queryNumbers, termIdf)
      : { score: 0, maxIdf: 0, count: 0 };
  };
  const maxTermIdfOf = (seq: number): number => {
    const own = ownBySeq.get(seq);
    if (!own) return 0;
    let best = 0;
    for (const term of matchingTerms(terms, own)) {
      const idf = termIdf?.get(term) ?? 1;
      if (idf > best) best = idf;
    }
    return best;
  };
  const minLineTerms = Math.min(2, terms.length);

  for (const [docId, seqs] of needCheck) {
    const top = seqs.slice(0, most);
    if (top.some((seq) => figureMatch(seq).score > 0)) {
      selected.set(docId, top);
      continue;
    }
    const displaced = top[most - 1];
    const requiredMaxIdf = displaced !== undefined ? maxTermIdfOf(displaced) : 0;
    let bestExtraSeq: number | null = null;
    let bestExtraScore = 0;
    for (const seq of seqs.slice(most)) {
      const m = figureMatch(seq);
      if (m.count < minLineTerms || m.maxIdf < requiredMaxIdf - 1e-6) continue;
      if (m.score > bestExtraScore) {
        bestExtraScore = m.score;
        bestExtraSeq = seq;
      }
    }
    selected.set(docId, bestExtraSeq === null ? top : [...top.slice(0, most - 1), bestExtraSeq]);
  }
  return selected;
}
