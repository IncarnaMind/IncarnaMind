import type * as Y from "yjs";
import { wordFileOf } from "../../shared/wordFiles";
import { type CitationAttributes, MIND_CONTENT_FIELD } from "../api";
import { withheldAnalysisTableText } from "../checkRecord/analysisWall";
import { gateCitation, type WallGate } from "../checkRecord/wallGate";
import {
  type WallWording,
  withheldChipText,
  withheldComparisonRowName,
} from "../checkRecord/wallWording";
import { replaceWalledChartsFor, withholdWalledTextFigures } from "../exports/chartWall";
import { withheldFootnoteText } from "../exports/figures";
import {
  type Block,
  type Footnote,
  type ReadOptions,
  type ReviewReading,
  theirChangesReading,
} from "../mindText";

export type ContextWall = WallWording & { gate: WallGate };

export function withheldContextCitation(
  attributes: Record<string, unknown>,
  wall?: ContextWall,
): Footnote | null {
  return wall && gateCitation(attributes as Partial<CitationAttributes>, wall.gate).ownBlocked
    ? { source: wall.withheldLabel(""), unverified: false }
    : null;
}

export function contextReadOptions(
  element: Y.XmlElement,
  naming: { missingNumber?: string; isGiven?: boolean; wall?: ContextWall },
  review: ReviewReading | undefined,
  footnote: ReadOptions["footnote"],
): ReadOptions {
  const { wall } = naming;
  const options: ReadOptions = {
    includeQuestions: true,
    footnote,
    trimBeforeCitation: false,
    ...(naming.missingNumber && { missingNumber: naming.missingNumber }),
    ...(naming.isGiven && { leftOutText: () => "" }),
    ...(wall && {
      withheldDocumentChip: (node: Y.XmlElement) => withheldChipText(node, wall.gate, wall),
      withheldAnalysisTable: (node: Y.XmlElement) =>
        withheldAnalysisTableText(node, wall.gate, wall),
      withheldFootnote: (node: Y.XmlElement) => withheldFootnoteText(node, wall),
      comparisonRowName: (id: string) => withheldComparisonRowName(id, wall.gate, wall),
    }),
  };
  if (review) return { ...options, review };
  const { doc } = element;
  return doc && wordFileOf(doc) ? { ...options, review: theirChangesReading(doc) } : options;
}

export function gatedContextBlocks(
  blocks: Block[],
  element: Y.XmlElement,
  wall?: ContextWall,
): Block[] {
  if (!wall) return blocks;
  const doc = element.doc;
  const fragment = doc?.getXmlFragment(MIND_CONTENT_FIELD) ?? null;
  return replaceWalledChartsFor(
    withholdWalledTextFigures(blocks, wall, true, doc, fragment),
    wall,
    doc,
    fragment,
  );
}
