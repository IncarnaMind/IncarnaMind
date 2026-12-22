/**
 * What was said of a Citation's sentence, when the Citation comes back with a Word file (#4949): a
 * judgement stands only on the sentence, and the words of the Document, it was made on.
 */
import type { NodeJSON } from "../shared/blockJson";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  type CitationAttributes,
  type CitationCheck,
} from "./api";

/** The checks that say how a sentence and its evidence agree, not whether the quote is there. */
const JUDGES_SENTENCE: ReadonlySet<CitationCheck> = new Set([
  "unsupported",
  "contradicted",
  "not-checked",
]);

/**
 * The Citation as if its sentence had never been checked: one that said its evidence disagrees
 * waits to be checked, as finding its quote again wouldn't say the new sentence is right.
 */
export function withoutJudgement(citation: CitationAttributes): CitationAttributes {
  const {
    verdict: _verdict,
    verdictDocuments: _verdictDocuments,
    unsure: _unsure,
    foundByCheck: _foundByCheck,
    keptOver: _keptOver,
    quotedWords: _quotedWords,
    ...rest
  } = citation;
  const ofSentence =
    JUDGES_SENTENCE.has(citation.check) ||
    citation.check === "checking" ||
    citation.checkReason === "quoted-words-not-on-pages";
  return ofSentence ? { ...rest, check: "not-checked", checkReason: null } : rest;
}

/**
 * The Citation without a verdict that doesn't say which Documents it was written from, unless the
 * Note may read them all: it can hold the words of one kept inside a Folder. A check still running
 * when the file was saved never ended, so it reads as not made.
 */
export function withoutOldVerdict(
  citation: CitationAttributes,
  readsAll: boolean,
): CitationAttributes {
  const settled: CitationAttributes =
    citation.check === "checking"
      ? { ...citation, check: "not-checked", checkReason: null }
      : citation;
  if (readsAll || !settled.verdict || (settled.verdictDocuments ?? []).length > 0) return settled;
  const { verdict: _verdict, ...rest } = settled;
  return rest;
}

/** A Citation checked again as its file was opened, with the judgement it had where that stands. */
function judgedAsBefore(before: CitationAttributes, now: CitationAttributes): CitationAttributes {
  const quoteIsThere = now.check === "found" || now.checkReason === "unsure-word";
  if (quoteIsThere && now.contentHash === before.contentHash) {
    return JUDGES_SENTENCE.has(before.check)
      ? { ...now, check: before.check, checkReason: before.checkReason }
      : now;
  }
  const { verdict: _verdict, verdictDocuments: _verdictDocuments, ...rest } = now;
  return rest;
}

const citationsById = (blocks: readonly NodeJSON[]): Map<unknown, NodeJSON> => {
  const found = new Map<unknown, NodeJSON>();
  const visit = (node: NodeJSON) => {
    if (node.type === CITATION_NODE) found.set(node.attrs?.[BLOCK_ID_ATTRIBUTE], node);
    for (const child of node.content ?? []) visit(child);
  };
  blocks.forEach(visit);
  return found;
};

/** The Blocks `rechecked`, each Citation with the judgement it had in `blocks` where that stands. */
export function withStandingJudgements(
  blocks: readonly NodeJSON[],
  rechecked: readonly NodeJSON[],
): NodeJSON[] {
  const before = citationsById(blocks);
  const visit = (node: NodeJSON): NodeJSON => {
    if (node.type !== CITATION_NODE) {
      return node.content ? { ...node, content: node.content.map(visit) } : node;
    }
    const had = before.get(node.attrs?.[BLOCK_ID_ATTRIBUTE]);
    // The same node: it couldn't be checked again, and what was said stands as on any Citation.
    if (!had || had === node) return node;
    const attrs = judgedAsBefore(
      had.attrs as unknown as CitationAttributes,
      node.attrs as unknown as CitationAttributes,
    );
    return { ...node, attrs: { ...attrs } };
  };
  return rechecked.map(visit);
}
