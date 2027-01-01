import type * as Y from "yjs";
import { isWorkbookTextFigure } from "../../shared/calculatedFigures";
import { chosenSeries } from "../../shared/charts";
import { sourceTableWalledFolder } from "../checkRecord/analysisWall";
import { isChartBehindWall, withheldChartValue } from "../checkRecord/wallWording";
import { type Block, type Inline, NO_MARKS, type TableCell } from "../mindText";
import { type FigureWriting, figureWithheldText } from "./figures";
import { mapInlines } from "./inlineRuns";

/** Replaces walled chart cell values in `block.table` with their withheld Folder label, and charts drawn from a walled Analysis table whole. */
function withholdChartBlocks(
  blocks: readonly Block[],
  writing: Pick<FigureWriting, "gate" | "withheldLabel" | "partsSeparator">,
  doc: Y.Doc | null = null,
  fragment: Y.XmlFragment | null = null,
): Block[] {
  const { gate, withheldLabel, partsSeparator } = writing;
  if (!gate || gate.seesAllDocuments || !withheldLabel) return [...blocks];
  const wording = { withheldLabel, partsSeparator };
  const gateBlock = (block: Block): Block => {
    if (block.kind === "list")
      return { ...block, items: block.items.map((item) => item.map(gateBlock)) };
    if (block.kind === "quote") return { ...block, content: block.content.map(gateBlock) };
    if (block.kind === "table")
      return {
        ...block,
        rows: block.rows.map((row) =>
          row.map((cell) => ({ ...cell, content: cell.content.map(gateBlock) })),
        ),
      };
    if (block.kind !== "chart") return block;
    const sourceFolder = sourceTableWalledFolder(block.chart, gate, fragment);
    if (sourceFolder !== null) {
      return {
        kind: "paragraph",
        ...(block.blockId !== undefined && { blockId: block.blockId }),
        content: [{ kind: "text", text: withheldLabel(sourceFolder), marks: NO_MARKS }],
      };
    }
    const drawn = chosenSeries(block.chart);
    const table = block.table.map((row, rowIndex) => {
      if (rowIndex === 0) return row;
      const dataRow = block.chart.data.rows[rowIndex - 1];
      if (!dataRow) return row;
      return row.map((cell, colIndex): TableCell => {
        const series = colIndex === 0 ? undefined : drawn[colIndex - 1];
        const withheld =
          series === undefined
            ? null
            : withheldChartValue(dataRow.values[series], gate, wording, doc);
        return withheld === null
          ? cell
          : {
              ...cell,
              content: [
                {
                  kind: "paragraph",
                  content: [{ kind: "text", text: withheld, marks: NO_MARKS }],
                },
              ],
            };
      });
    });
    return { ...block, table };
  };
  return blocks.map(gateBlock);
}

/** Replaces walled workbook text figures (or all walled figures and chart values when `allFigures` is set) with their withheld Folder label (#4059, #4915). */
export function withholdWalledTextFigures(
  blocks: readonly Block[],
  writing: Pick<FigureWriting, "gate" | "withheldLabel" | "partsSeparator">,
  allFigures = false,
  doc: Y.Doc | null = null,
  fragment: Y.XmlFragment | null = null,
): Block[] {
  if (!writing.gate || writing.gate.seesAllDocuments || !writing.withheldLabel) return [...blocks];
  const rewriteInline = (inline: Inline): Inline => {
    if (inline.kind === "figure" && (allFigures || isWorkbookTextFigure(inline.figure))) {
      const withheld =
        figureWithheldText(inline, writing) ??
        (allFigures && inline.figure.analysis && inline.sources === null
          ? (writing.withheldLabel?.("") ?? null)
          : null);
      if (withheld !== null) {
        return {
          kind: "text",
          text: withheld,
          marks: NO_MARKS,
          ...(inline.inserted && { inserted: inline.inserted }),
          ...(inline.deleted && { deleted: inline.deleted }),
        };
      }
    }
    return inline.kind === "footnote"
      ? { ...inline, content: inline.content.map(rewriteInline) }
      : inline;
  };
  const rewritten = mapInlines(blocks, (content) => content.map(rewriteInline));
  return allFigures ? withholdChartBlocks(rewritten, writing, doc, fragment) : rewritten;
}

/**
 * Replaces every chart behind `gate` (or drawn from a walled Analysis table) with a single plain
 * paragraph holding `label`, before any picture is drawn or citation is collected.
 */
export function replaceWalledCharts(
  blocks: Block[],
  gate: FigureWriting["gate"],
  label: string,
  doc: Y.Doc | null,
  fragment: Y.XmlFragment | null = null,
): Block[] {
  if (!gate || gate.seesAllDocuments) return blocks;
  const walk = (list: Block[]): Block[] =>
    list.map((block) => {
      if (block.kind === "chart" && isChartBehindWall(block.chart, gate, doc, fragment)) {
        return {
          kind: "paragraph",
          ...(block.blockId !== undefined && { blockId: block.blockId }),
          content: [{ kind: "text", text: label, marks: NO_MARKS }],
        };
      }
      if (block.kind === "list") return { ...block, items: block.items.map(walk) };
      if (block.kind === "quote") return { ...block, content: walk(block.content) };
      if (block.kind === "table") {
        return {
          ...block,
          rows: block.rows.map((row) =>
            row.map((cell) => ({ ...cell, content: walk(cell.content) })),
          ),
        };
      }
      return block;
    });
  return walk(blocks);
}

/** `replaceWalledCharts` taking `FigureWriting`, for callers that already hold one. */
export const replaceWalledChartsFor = (
  blocks: Block[],
  writing: Pick<FigureWriting, "gate" | "withheldLabel">,
  doc: Y.Doc | null,
  fragment: Y.XmlFragment | null = null,
): Block[] =>
  writing.withheldLabel
    ? replaceWalledCharts(blocks, writing.gate, writing.withheldLabel(""), doc, fragment)
    : blocks;
