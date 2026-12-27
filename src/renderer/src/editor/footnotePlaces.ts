/** The sentences a check reads in a Note's footnotes, each at its place in the document (#4978). */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { ANALYSIS_TABLE_ATTRIBUTE, BLOCK_ID_ATTRIBUTE, FOOTNOTE_NODE } from "../../../core/api";
import { checkedSentence, keptOn } from "../../../shared/claimChecks";
import { readTableBinding } from "../../../shared/figureRuns";
import { isSkippedLine } from "../../../shared/mindCheck";
import { changeOf } from "../../../shared/wordChanges";
import type { ShownClaim } from "./claimChecks";
import { claimOverlapping, claimsDisjoint } from "./claimLookup";
import type { SentenceInput, SentencePlace } from "./healthCounts";
import { sentencesOf } from "./paragraphSentences";

/** What no check reads the footnotes of, as the core finds them (`textBlocks`). */
const NOT_READ: ReadonlySet<string> = new Set(["question", "codeBlock", "blockMath"]);

export function footnotePlaces(
  doc: ProseMirrorNode,
  input: SentenceInput,
  claims: readonly ShownClaim[],
  skipped: ReadonlySet<string>,
  inUncheckedBlock: (pos: number, node: ProseMirrorNode) => boolean,
): SentencePlace[] {
  const places: SentencePlace[] = [];
  const disjoint = claimsDisjoint(claims);
  const visit = (node: ProseMirrorNode, pos: number, blockId: unknown, inTable: boolean) => {
    const id: unknown = node.attrs[BLOCK_ID_ATTRIBUTE];
    const sentences = sentencesOf(node, inTable ? "tableCell" : "text");
    for (const { from: start, to: end, text, hasFigures, cited, key } of sentences) {
      const [from, to] = [pos + start, pos + end];
      const claim = claimOverlapping(claims, disjoint, from, to);
      const left = isSkippedLine(skipped, typeof id === "string" ? id : "", key);
      const state = checkedSentence({
        text,
        hasFigures,
        check: claim?.shown ?? null,
        skipped: left || keptOn(input.omitted ?? [], { from, to, text }),
        kept: keptOn(input.kept ?? [], { from, to, text }),
        allLines: true,
      });
      places.push({
        from,
        to,
        text,
        claim,
        citations: cited.map((each) => ({ ...each, pos: pos + each.pos })),
        blockId,
        inTable,
        hasFigures,
        state,
        ...(inUncheckedBlock(pos, node) && { inUncheckedBlock: true }),
        ...(left && { skippedByCheck: true }),
      });
    }
  };
  doc.forEach((block, start) => {
    const blockId: unknown = block.attrs[BLOCK_ID_ATTRIBUTE];
    const walk = (node: ProseMirrorNode, pos: number, table: boolean): void => {
      if (node.isLeaf || NOT_READ.has(node.type.name) || changeOf(node) !== null) return;
      if (node.type.name === FOOTNOTE_NODE) {
        visit(node, pos, blockId, table);
        return;
      }
      const inTable = table || node.type.name === "table";
      if (
        readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]) &&
        (input.tableKept?.(node) ?? true)
      )
        return;
      node.forEach((child, offset) => {
        walk(child, pos + 1 + offset, inTable);
      });
    };
    walk(block, start, false);
  });
  return places;
}
