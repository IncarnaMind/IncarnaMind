import * as Y from "yjs";
import type { translate } from "../../shared/i18n";
import { type InlineTextPiece, projectInlineText } from "../../shared/inlineText";
import { comparableSentence } from "../../shared/sentences";
import { workbookCellLines } from "../../shared/workbookCell";
import { inlinePieces } from "../answers/checks/inlinePieces";
import type { checkedSentences, everySentence } from "../answers/checks/sentences";
import { cellAround, cellTree } from "../answers/checks/workbookCellTree";
import { CHART_NODE, CITATION_NODE, type CitationAttributes } from "../api";
import { enclosingWalledAnalysisTable, walledDetailOfSpan } from "../checkRecord/analysisWall";
import { canShowPassage, type WallGate } from "../checkRecord/wallGate";
import { keptInsideLabel, withheldDocumentLabel } from "../checkRecord/withheldLabel";

type Current =
  | ReturnType<typeof checkedSentences>[number]
  | ReturnType<typeof everySentence>[number];
type Say = (
  key: Parameters<typeof translate>[1],
  params?: Parameters<typeof translate>[2],
) => string;

export function gatedSentenceText(
  current:
    | Current
    | { element: Y.XmlElement; from: number; to: number; citations: Partial<CitationAttributes>[] },
  gate: WallGate,
  t: Say,
  documentChipWords = false,
) {
  const span = "sentences" in current ? current.sentences : current;
  const { element } = current;
  if (enclosingWalledAnalysisTable(element, gate)) {
    return { text: withheldDocumentLabel(t), withheld: true };
  }
  if (element.nodeName === CHART_NODE) {
    const detail = walledDetailOfSpan(element, span.from, span.to, gate);
    if (detail !== null) {
      return { text: keptInsideLabel(detail, t), withheld: true };
    }
  }
  const nodes = new Map<number, Y.XmlElement>();
  let at = 0;
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) at += child.length;
    else if (child instanceof Y.XmlElement) {
      nodes.set(at, child);
      at += 1;
    }
  }
  let withheld = false;
  let withheldCitation = false;
  const parts = inlinePieces(element, { documentChipWords }).flatMap((piece): InlineTextPiece[] => {
    if (piece.from >= span.to || piece.to <= span.from || piece.kind === "removed") return [];
    const node = nodes.get(piece.from);
    if (node) {
      const detail =
        node.nodeName === CITATION_NODE
          ? gate.checkCitation(node.getAttributes()).walledFolder
          : walledDetailOfSpan(element, piece.from, piece.to, gate);
      const outside =
        node.nodeName === CITATION_NODE && !canShowPassage(node.getAttributes(), gate);
      if (detail !== null || outside) {
        withheld = true;
        if (node.nodeName === CITATION_NODE) withheldCitation = true;
        return [
          {
            kind: "text",
            text: keptInsideLabel(detail ?? "", t),
            from: piece.from,
            to: piece.to,
          },
        ];
      }
    }
    if (piece.kind === "text") {
      const start = Math.max(0, span.from - piece.from);
      const end = Math.min(piece.text.length, span.to - piece.from);
      return [
        {
          ...piece,
          text: piece.text.slice(start, end),
          ...(piece.said && { said: piece.said.slice(start, end) }),
        },
      ];
    }
    return [piece];
  });
  if (!withheldCitation) {
    const citation = current.citations.find((each) => !canShowPassage(each, gate));
    if (citation) {
      withheld = true;
      parts.push({
        kind: "text",
        text: keptInsideLabel(gate.checkCitation(citation).walledFolder ?? "", t),
        from: span.to,
        to: span.to + 1,
      });
    }
  }
  return { text: projectInlineText(parts).said.trim(), withheld };
}

export function gatedFileRow(
  current: ReturnType<typeof checkedSentences>[number],
  gate: WallGate,
  t: Say,
) {
  if (current.check.judgedWith?.file === undefined) return null;
  const cell = cellAround(current.element);
  const row = cell?.parent;
  const table = row?.parent;
  if (
    !(cell instanceof Y.XmlElement) ||
    !(row instanceof Y.XmlElement) ||
    row.nodeName !== "tableRow" ||
    !(table instanceof Y.XmlElement)
  )
    return null;
  const rows = table.toArray().filter((node): node is Y.XmlElement => node instanceof Y.XmlElement);
  if (
    rows.every(
      (node) => node.toArray().filter((child) => child instanceof Y.XmlElement).length === 1,
    )
  )
    return null;
  const cells = row.toArray().filter((node): node is Y.XmlElement => node instanceof Y.XmlElement);
  if (cells.find((node) => workbookCellLines(node, cellTree).text !== "") !== cell) return null;
  let withheld = false;
  const tree = {
    ...cellTree,
    words: (element: Y.XmlElement) => {
      const result = gatedSentenceText(
        { element, from: 0, to: Number.POSITIVE_INFINITY, citations: [] },
        gate,
        t,
      );
      withheld ||= result.withheld;
      return result.text;
    },
  };
  const words = cells.map((node) => workbookCellLines(node, tree).text);
  return {
    text: comparableSentence(
      words.slice(0, words.findLastIndex((word) => word !== "") + 1).join(" | "),
    ),
    withheld,
  };
}
