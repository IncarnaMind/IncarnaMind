/** The references a check looks up in a Mind's Blocks, as ../../shared/referenceEntries sends them. */
import * as Y from "yjs";
import { answerKeysIn, standingAnswers } from "../../shared/formAnswers";
import { projectInlineText } from "../../shared/inlineText";
import { keptBlockOf } from "../../shared/keptList";
import { perElement, perNote } from "../../shared/memo";
import { mindCheckOf, skippedNow } from "../../shared/mindCheck";
import {
  blockTextKeysOf,
  readReferenceAnswers,
  referenceCandidatesOf,
  referenceProposalOf,
  referencesToSend,
  standingBlocks,
} from "../../shared/referenceEntries";
import type { ListBlock, ListedReference } from "../../shared/referenceList";
import { isRowSkipKey } from "../../shared/rowResults";
import { INLINE_NODE } from "../../shared/sentences";
import { ALL_LINES_READS, recutKeysOf, withRecuts } from "../../shared/skippedRecuts";
import { formLinesOf, opensNumbered } from "../answers/checks/formLines";
import { inlinePieces } from "../answers/checks/inlinePieces";
import { textOf } from "../answers/checks/readText";
import { BLOCK_ID_ATTRIBUTE, WORD_BLOCK_NODE } from "../api";
import { textBlocks, textBlocksOf } from "../proposals/write";

const textLinesOf = (block: Y.XmlElement): ListBlock[] =>
  textBlocksOf(block).flatMap(({ element }) => {
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    return typeof id === "string"
      ? [
          {
            id,
            heading: element.nodeName === "heading",
            text: textOf(element).replaceAll(INLINE_NODE, " "),
            ...(opensNumbered(element) && { numbered: true }),
          },
        ]
      : [];
  });

const isKept = (each: unknown) => each instanceof Y.XmlElement && each.nodeName === WORD_BLOCK_NODE;

const linesOf = (block: unknown): ListBlock[] => {
  if (!(block instanceof Y.XmlElement)) return [];
  if (isKept(block)) {
    const kept = keptBlockOf(block.nodeName, block.getAttributes());
    return kept ? [kept] : [];
  }
  const holdsKept = block.createTreeWalker(isKept).next().done === false;
  return holdsKept ? block.toArray().flatMap(linesOf) : textLinesOf(block);
};

/** A Mind's Blocks as the reference list reads them. */
export const listBlocksOf = (blocks: Y.XmlFragment): ListBlock[] =>
  blocks.toArray().flatMap(linesOf);

/** The entries a Mind's model named, or its shape confirms where the model wasn't asked (#4382). */
export const referenceList = (blocks: Y.XmlFragment): ListedReference[] =>
  referencesToSend(referenceCandidatesOf(listBlocksOf(blocks)), readReferenceAnswers(blocks.doc))
    .references;

/** The Blocks of a Mind's reference list code reads as entries now (#4244). */
export const proposalIn = perNote((blocks) => referenceProposalOf(listBlocksOf(blocks)));

const recutKeysIn = perElement((element) =>
  recutKeysOf(projectInlineText(inlinePieces(element)).text),
);
const allRecutKeysIn = perElement((element) =>
  recutKeysOf(projectInlineText(inlinePieces(element)).text, true),
);

/** `skipped` with the lines of a Mind cut from those it holds (#5013). */
export const withRecutsIn = (blocks: Y.XmlFragment, skipped: ReadonlySet<string>): Set<string> =>
  withRecuts(
    skipped,
    textBlocks(blocks, { notes: true }).map(({ element }) => ({
      blockId: element.getAttribute(BLOCK_ID_ATTRIBUTE) ?? "",
      keys: () =>
        blocks.doc && (mindCheckOf(blocks.doc)?.reads ?? 0) >= ALL_LINES_READS
          ? allRecutKeysIn(element)
          : recutKeysIn(element),
    })),
  );

/**
 * What a Mind's last check left out, as it stands now (#4244): a line left out with its Block only
 * while code still reads that Block as a reference entry and it still says what the model named, or
 * while it still answers the same question.
 */
export const skippedIn = (blocks: Y.XmlFragment): Set<string> => {
  const skipped = (blocks.doc && mindCheckOf(blocks.doc)?.skipped) ?? [];
  if (skipped.length === 0) return new Set();
  return withRecutsIn(
    blocks,
    skippedNow(
      skipped,
      () =>
        new Set([
          ...standingBlocks(proposalIn(blocks), skipped),
          ...standingAnswers(() => formLinesOf(blocks), skipped),
        ]),
    ),
  );
};

/**
 * `keys` with the `blockTextKey` of each reference Block and answer as it reads now (#4244): what a check that
 * rewrites its record keeps, so a Block left out that still says the same stays left out, as a table row does (#4956).
 */
export const withBlockTextKeys = (blocks: Y.XmlFragment, keys: Iterable<string>): Set<string> => {
  const rows = ((blocks.doc && mindCheckOf(blocks.doc)?.skipped) ?? []).filter(isRowSkipKey);
  const answers = answerKeysIn(formLinesOf(blocks));
  return new Set([...keys, ...rows, ...blockTextKeysOf(proposalIn(blocks)), ...answers]);
};
