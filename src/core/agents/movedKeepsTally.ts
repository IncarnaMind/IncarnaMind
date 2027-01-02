import * as Y from "yjs";
import { sentenceSpans } from "../../shared/sentences";
import { type CitingNodes, citationKey, citingKey, tally, tallyCiting } from "../proposals/placed";
import type { Selection } from "../proposals/write";

export interface KeptSelection {
  citations: Record<string, unknown>[];
  footnotes: Y.XmlElement[];
  figures: Y.XmlElement[];
  plain?: string;
  segments?: readonly {
    tokens: readonly { key: string; text?: string }[];
  }[];
}

const WORD_CHUNK = /[\p{L}\p{N}]+/gu;
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;
const NON_CJK_RUN = /[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;

/**
 * Extracts comparable tokens for handle matching: lowercase words (`>= 2` chars) for spaced
 * scripts and overlapping 2-character pairs for Chinese/Japanese scripts without word spaces.
 */
export function wordSetOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const chunkMatch of text.toLowerCase().matchAll(WORD_CHUNK)) {
    const chunk = chunkMatch[0];
    for (const cjk of chunk.matchAll(CJK_RUN)) {
      const run = cjk[0];
      if (run.length === 1) out.add(run);
      else for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
    }
    for (const non of chunk.matchAll(NON_CJK_RUN)) {
      if (non[0].length >= 2) out.add(non[0]);
    }
  }
  return out;
}

/** Share (`0..1`) of `candidateWords` that appear in `contextWords`. */
export function matchShare(
  candidateWords: ReadonlySet<string>,
  contextWords: ReadonlySet<string>,
): number {
  if (candidateWords.size === 0 || contextWords.size === 0) return 0;
  let shared = 0;
  for (const w of candidateWords) if (contextWords.has(w)) shared += 1;
  return shared / candidateWords.size;
}

/** Returns the text from the start of the last sentence in `text` to the end of `text`. */
export function sentenceBefore(text: string): string {
  const line = text.slice(text.lastIndexOf("\n") + 1).trim();
  if (line === "") return "";
  const spans = sentenceSpans(line);
  const last = spans.at(-1);
  return last ? line.slice(last.from, last.to).trim() : line;
}

/** Returns the rewritten sentence from its start up to the handle at `at`. */
export function handleContext(part: string, at: number): string {
  const before = sentenceBefore(part.slice(0, at));
  if (before !== "") return before;
  const afterLine = part.slice(at).split("\n")[0]?.trim() ?? "";
  const first = sentenceSpans(afterLine)[0];
  return first ? afterLine.slice(first.from, first.to).trim() : afterLine;
}

/** Extracts the candidate's own sentence leading up to its Citation, footnote, or figure node. */
export function candidateSentence(
  selection: KeptSelection,
  kind: "note" | "kept" | "figure",
  n: number,
  fallbackPlain?: string,
): string {
  const targetKey =
    kind === "note" ? `\u0000f${n}` : kind === "figure" ? `\u0000g${n}` : `\u0000c${n}`;
  if (selection.segments) {
    let before = "";
    let after = "";
    let found = false;
    for (const seg of selection.segments) {
      for (const tok of seg.tokens) {
        if (!found && tok.key === targetKey) {
          found = true;
          continue;
        }
        if (tok.text !== undefined) {
          if (found) after += tok.text;
          else before += tok.text;
        }
      }
      if (found) break;
      before += "\n";
    }
    if (found) {
      const sent = sentenceBefore(before);
      if (sent !== "") return sent;
      const trimmed = after.trim();
      const first = sentenceSpans(trimmed)[0];
      return first ? trimmed.slice(first.from, first.to).trim() : trimmed;
    }
  }
  return sentenceBefore(selection.plain ?? fallbackPlain ?? "");
}

/** Looks up a 0-based citation index from `selection.movedCitations` or `selection.citations`. */
export const keptCitationAt = (selection: Selection, index: number): Record<string, unknown>[] => {
  const cit = selection.movedCitations?.get(index + 1) ?? selection.citations[index];
  return cit ? [cit] : [];
};

/** Puts what a change keeps by handle into `placed`. */
export function tallyBack(placed: CitingNodes, kept: KeptSelection, request: string, by = 1): void {
  for (const footnote of kept.footnotes) {
    tally(placed, citingKey(footnote), by);
    tallyCiting(placed, footnote, request, by);
  }
  for (const citation of kept.citations) tally(placed, citationKey(citation), by);
  for (const figure of kept.figures) tally(placed, citingKey(figure), by);
}

/** Takes the citing nodes of what a change rewrites out of `placed`, and puts what it keeps back in. */
export function tallyKept(
  placed: CitingNodes,
  rewritten: Y.XmlElement | KeptSelection,
  request: string,
  kept: KeptSelection,
): void {
  if (rewritten instanceof Y.XmlElement) tallyCiting(placed, rewritten, request, -1);
  else tallyBack(placed, rewritten, request, -1);
  tallyBack(placed, kept, request);
}

/** Queued single-paragraph rewrite resolved once every removal in the call has populated `removedPool`. */
export interface PendingRewrite<P, K> {
  at: number;
  element: Y.XmlElement;
  part: P;
  selection: Selection;
  keeps: K;
  name: string;
  text: string;
  inAnyTable: boolean;
  remove: boolean;
}
