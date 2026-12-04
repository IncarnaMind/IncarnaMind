/**
 * Single allowlist sanitizer for everything copied or dragged out of a Note (#4059).
 *
 * A node keeps embedded structured data only when its type is on `PLAIN_CLIPBOARD_NODES`
 * (plain rich-text structure that carries no source metadata) or every Document/Passage
 * source inside it passes the shared `WallGate` with a loaded Library. Every other node —
 * blocked figures, Charts, Analysis tables, DocumentChips, Comparison rows, and any
 * unknown/future node type — is flattened to what is visibly on screen and readable.
 */
import {
  DOMSerializer,
  Fragment,
  type Node as ProseMirrorNode,
  type Schema,
  Slice,
} from "@tiptap/pm/model";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  ANSWER_BLOCK,
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  type CalculatedFigure,
  type CalculatedFigureAttributes,
  CHART_NODE,
  CITATION_NODE,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  IMAGE_NODE,
  MISSING_NUMBER_NODE,
  NOTE_TAB_NODE,
  PAGE_BREAK_NODE,
  PICTURE_NODE,
  QUESTION_BLOCK,
  type RetainedFigureAnalysis,
  TABLE_OF_CONTENTS_NODE,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
} from "../../../core/api";
import {
  canShowPassage,
  gateCitation,
  isWallBlocked,
  type WallGate,
  withheldDocumentLabel,
} from "../../../core/checkRecord/wallGate";
import type { Language } from "../../../core/language";
import type { NodeJSON } from "../../../shared/blockJson";
import {
  readCalculatedFigureAttributes,
  readCalculatedFigureEvidence,
} from "../../../shared/calculatedFigures";
import {
  type ChartAttributes,
  chosenSeries,
  listedRows,
  readChart,
  valueCitations,
} from "../../../shared/charts";
import { boundTablesIn, calculatedFiguresIn, readTableBinding } from "../../../shared/figureRuns";
import { translate } from "../../../shared/i18n";
import type { Translate } from "../../../shared/locations";

/**
 * Plain structural and text nodes that cannot embed Library Document or Passage source data.
 * Container nodes in this set keep their type and recursively sanitize their children.
 * Any node outside this set and the verified handlers below is flattened by default.
 */
export const PLAIN_CLIPBOARD_NODES: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "text",
  "heading",
  "blockquote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "horizontalRule",
  "hardBreak",
  "tableRow",
  "tableCell",
  "tableHeader",
  "blockMath",
  "inlineMath",
  PAGE_BREAK_NODE,
  TABLE_OF_CONTENTS_NODE,
  NOTE_TAB_NODE,
  MISSING_NUMBER_NODE,
  PICTURE_NODE,
  IMAGE_NODE,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
  FOOTNOTE_NODE,
  COMPARISON_TABLE_NODE,
  COMPARISON_CELL_NODE,
]);

export interface SanitizeContext {
  schema: Schema;
  gate: WallGate;
  libraryLoaded: boolean;
  walledFolderNames?: ReadonlySet<string>;
  language: Language;
  figureRuns: (blocks: readonly NodeJSON[]) => readonly RetainedFigureAnalysis[];
}

export function isRunWallBlocked(
  run: RetainedFigureAnalysis,
  gate: WallGate,
  libraryLoaded: boolean,
): boolean {
  if (!libraryLoaded) return true;
  if (gate.seesAllDocuments) return false;
  for (const input of run.inputs) {
    if (input.kind === "figure") {
      if (!canShowPassage(input.input.citation, gate)) return true;
      if (input.input.unitStatement && !canShowPassage(input.input.unitStatement.citation, gate)) {
        return true;
      }
    } else if (!canShowPassage(input.citation, gate)) {
      return true;
    }
  }
  return false;
}

export function isFigureDataWallBlocked(
  figure: CalculatedFigure,
  analysisId: string | null,
  runsById: ReadonlyMap<string, RetainedFigureAnalysis>,
  gate: WallGate,
  libraryLoaded: boolean,
): boolean {
  if (!libraryLoaded) return true;
  if (gate.seesAllDocuments) return false;
  for (const input of figure.inputs) {
    if (!canShowPassage(input.citation, gate)) return true;
    if (input.unitStatement && !canShowPassage(input.unitStatement.citation, gate)) return true;
  }
  if (figure.workbook) {
    const cellInput = figure.workbook.cell.input;
    const textCite = figure.workbook.text?.citation ?? null;
    if (cellInput) {
      if (!canShowPassage(cellInput.citation, gate)) return true;
      if (cellInput.unitStatement && !canShowPassage(cellInput.unitStatement.citation, gate)) {
        return true;
      }
    }
    if (textCite && !canShowPassage(textCite, gate)) return true;
    if (figure.inputs.length === 0 && !cellInput && !textCite) return true;
  }
  if (figure.analysis) {
    const run = analysisId !== null ? runsById.get(analysisId) : undefined;
    if (!run || isRunWallBlocked(run, gate, libraryLoaded)) return true;
  }
  return false;
}

export function isFigureWallBlocked(
  attrs: CalculatedFigureAttributes,
  runsById: ReadonlyMap<string, RetainedFigureAnalysis>,
  gate: WallGate,
  libraryLoaded: boolean,
): boolean {
  return isFigureDataWallBlocked(attrs.figure, attrs.analysisId, runsById, gate, libraryLoaded);
}

function rawChartDataHasBlockedSource(value: unknown, gate: WallGate): boolean {
  if (value === null || value === undefined || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => rawChartDataHasBlockedSource(item, gate));
  }
  const record = value as Record<string, unknown>;
  const hasCiteFields =
    typeof record.documentId === "string" ||
    typeof record.contentHash === "string" ||
    Array.isArray(record.verdictDocuments);
  if (hasCiteFields) {
    const cite = {
      ...(typeof record.documentId === "string" ? { documentId: record.documentId } : {}),
      ...(typeof record.contentHash === "string" ? { contentHash: record.contentHash } : {}),
      ...(typeof record.documentName === "string" ? { documentName: record.documentName } : {}),
      ...(typeof record.verdict === "string" ? { verdict: record.verdict } : {}),
      ...(Array.isArray(record.verdictDocuments)
        ? {
            verdictDocuments: record.verdictDocuments.filter(
              (id): id is string => typeof id === "string",
            ),
          }
        : {}),
    };
    const gated = gateCitation(cite, gate);
    if (gated.ownBlocked) return true;
    if (record.verdict !== undefined && record.verdict !== null && gated.verdict === null) {
      return true;
    }
  }
  for (const child of Object.values(record)) {
    if (rawChartDataHasBlockedSource(child, gate)) return true;
  }
  return false;
}

function isChartWallBlocked(
  rawData: unknown,
  chart: ChartAttributes,
  runsById: ReadonlyMap<string, RetainedFigureAnalysis>,
  gate: WallGate,
  libraryLoaded: boolean,
): boolean {
  if (!libraryLoaded) return true;
  if (gate.seesAllDocuments) return false;
  if (rawChartDataHasBlockedSource(rawData, gate)) return true;
  for (const row of listedRows(chart.data)) {
    for (const value of row.values) {
      if (!value) continue;
      const allCites = [
        ...valueCitations(value),
        ...(value.inputs ?? []),
        ...(value.citation ? [value.citation] : []),
        ...(value.citations ?? []),
      ];
      for (const cite of allCites) {
        const gated = gateCitation(cite, gate);
        if (gated.ownBlocked) return true;
        if (cite.verdict !== undefined && cite.verdict !== null && gated.verdict === null) {
          return true;
        }
      }
      if (value.figure && isFigureWallBlocked(value.figure, runsById, gate, libraryLoaded)) {
        return true;
      }
    }
  }
  return false;
}

function flattenChartToNodes(chart: ChartAttributes, schema: Schema): ProseMirrorNode[] {
  const drawn = chosenSeries(chart);
  const paragraph = schema.nodes.paragraph;
  const table = schema.nodes.table;
  const tableRow = schema.nodes.tableRow;
  const tableHeader = schema.nodes.tableHeader;
  const tableCell = schema.nodes.tableCell;
  const out: ProseMirrorNode[] = [];

  const cell = (type: typeof tableHeader | typeof tableCell, text: string) => {
    const content =
      text && paragraph ? paragraph.create(null, schema.text(text)) : paragraph?.create();
    return type && content ? type.create(null, content) : null;
  };

  if (chart.title.trim() !== "" && paragraph) {
    out.push(paragraph.create(null, schema.text(chart.title)));
  }

  if (table && tableRow && tableHeader && tableCell && paragraph) {
    const headerCells = [
      cell(tableHeader, chart.data.labelHeading),
      ...drawn.map((series) => cell(tableHeader, chart.data.series[series] ?? "")),
    ].filter((node): node is ProseMirrorNode => node !== null);

    const rows: ProseMirrorNode[] = [];
    if (headerCells.length > 0) rows.push(tableRow.create(null, headerCells));
    for (const row of chart.data.rows) {
      const dataCells = [
        cell(tableCell, row.label),
        ...drawn.map((series) => cell(tableCell, row.values[series]?.shown ?? "")),
      ].filter((node): node is ProseMirrorNode => node !== null);
      if (dataCells.length > 0) rows.push(tableRow.create(null, dataCells));
    }
    if (rows.length > 0) out.push(table.create(null, rows));
    return out;
  }

  if (paragraph) {
    const lines = [
      [chart.data.labelHeading, ...drawn.map((series) => chart.data.series[series] ?? "")].join(
        "\t",
      ),
      ...chart.data.rows.map((row) =>
        [row.label, ...drawn.map((series) => row.values[series]?.shown ?? "")].join("\t"),
      ),
    ];
    for (const line of lines) {
      if (line.trim() !== "") out.push(paragraph.create(null, schema.text(line)));
    }
  }
  return out;
}

function visibleLeafText(node: ProseMirrorNode, schema: Schema): string {
  try {
    const doc = typeof document !== "undefined" ? document : undefined;
    if (doc) {
      const dom = DOMSerializer.fromSchema(schema).serializeNode(node, { document: doc });
      const text = (dom.textContent ?? "").trim();
      if (text !== "") return text;
    }
  } catch {
    // Fall back to ProseMirror textContent if DOM serialization is unavailable.
  }
  return node.textContent.trim();
}

function flattenUnknownNode(
  node: ProseMirrorNode,
  sanitizeChildren: (content: Fragment) => Fragment,
  schema: Schema,
): ProseMirrorNode[] {
  if (!node.isLeaf) {
    const children = sanitizeChildren(node.content);
    if (children.childCount === 0) return [];
    if (node.isInline) {
      return children.content.filter((child) => child.isInline);
    }
    const allBlock = children.content.every((child) => child.isBlock);
    if (allBlock) return [...children.content];
    const inline = children.content.filter((child) => child.isInline);
    if (inline.length > 0 && schema.nodes.paragraph) {
      return [schema.nodes.paragraph.create(null, inline)];
    }
    return [];
  }

  const visible = visibleLeafText(node, schema);
  if (visible === "") return [];
  if (node.isInline) return [schema.text(visible, node.marks)];
  if (schema.nodes.paragraph) {
    return [schema.nodes.paragraph.create(null, schema.text(visible))];
  }
  return [];
}

interface ResolvedRuns {
  runsById: Map<string, RetainedFigureAnalysis>;
  blockedRunIds: Set<string>;
}

function resolveRuns(fragment: Fragment, ctx: SanitizeContext): ResolvedRuns {
  const runsById = new Map<string, RetainedFigureAnalysis>();
  const blockedRunIds = new Set<string>();
  if (ctx.gate.seesAllDocuments && ctx.libraryLoaded) {
    return { runsById, blockedRunIds };
  }
  const rawBlocks = fragment.content.map((node) => node.toJSON() as NodeJSON);
  const chartFigureBlocks: NodeJSON[] = [];
  let hasFigureNode = false;
  fragment.descendants((node) => {
    if (node.type.name === CALCULATED_FIGURE_NODE) hasFigureNode = true;
    if (node.type.name === CHART_NODE) {
      for (const row of listedRows(readChart(node.attrs).data)) {
        for (const val of row.values) {
          if (val?.figure?.figure.analysis) {
            chartFigureBlocks.push({
              type: CALCULATED_FIGURE_NODE,
              attrs: val.figure as unknown as Record<string, unknown>,
            });
          }
        }
      }
    }
    return true;
  });
  let hasFigures = hasFigureNode || chartFigureBlocks.length > 0;
  if (!hasFigures) {
    try {
      hasFigures = calculatedFiguresIn(rawBlocks).length > 0;
    } catch {
      hasFigures = true;
    }
  }
  const rawBoundTables = boundTablesIn(rawBlocks);
  if (hasFigures || rawBoundTables.length > 0) {
    let availableRuns: readonly RetainedFigureAnalysis[] = [];
    try {
      availableRuns = ctx.figureRuns(
        chartFigureBlocks.length > 0 ? [...rawBlocks, ...chartFigureBlocks] : rawBlocks,
      );
    } catch {
      availableRuns = [];
    }
    for (const run of availableRuns) {
      runsById.set(run.id, run);
      if (isRunWallBlocked(run, ctx.gate, ctx.libraryLoaded)) blockedRunIds.add(run.id);
    }
    for (const bound of rawBoundTables) {
      const run = runsById.get(bound.id);
      if (!run || isRunWallBlocked(run, ctx.gate, ctx.libraryLoaded)) {
        blockedRunIds.add(bound.id);
      }
    }
  }
  return { runsById, blockedRunIds };
}

function sanitizeFragmentWithRuns(
  fragment: Fragment,
  ctx: SanitizeContext,
  resolved: ResolvedRuns,
): Fragment {
  const { schema, gate, libraryLoaded, language, walledFolderNames } = ctx;
  const { runsById, blockedRunIds } = resolved;
  const unrestricted = gate.seesAllDocuments && libraryLoaded;
  const t: Translate = (key, params) => translate(language, key, params);
  const validWithheldLabels = new Set<string>(
    libraryLoaded
      ? [...(walledFolderNames ?? [])].map((folder) => withheldDocumentLabel(folder, t))
      : [],
  );
  const tableBlockIds = new Set<unknown>();
  fragment.descendants((node) => {
    if (node.type.name === "table" && node.attrs[BLOCK_ID_ATTRIBUTE]) {
      tableBlockIds.add(node.attrs[BLOCK_ID_ATTRIBUTE]);
    }
    return true;
  });

  const sanitizeChildren = (content: Fragment): Fragment =>
    Fragment.fromArray(content.content.flatMap(sanitizeNode));

  const sanitizeNode = (node: ProseMirrorNode): ProseMirrorNode[] => {
    const name = node.type.name;

    if (PLAIN_CLIPBOARD_NODES.has(name)) {
      return [node.isLeaf ? node : node.copy(sanitizeChildren(node.content))];
    }

    if (name === CITATION_NODE) {
      return [node];
    }

    if (name === QUESTION_BLOCK) {
      const children = sanitizeChildren(node.content);
      if (unrestricted) return [node.copy(children)];
      return [
        node.type.create(
          {
            ...node.attrs,
            scopeFolderIds: null,
            scopeTagIds: null,
            scopeDocumentIds: null,
          },
          children,
          node.marks,
        ),
      ];
    }

    if (name === ANSWER_BLOCK) {
      const children = sanitizeChildren(node.content);
      if (unrestricted) return [node.copy(children)];
      return [
        node.type.create(
          {
            ...node.attrs,
            toolCalls: null,
            errorMessage: null,
          },
          children,
          node.marks,
        ),
      ];
    }

    if (name === CALCULATED_FIGURE_NODE) {
      const attrs = readCalculatedFigureAttributes(node.attrs);
      if (!attrs) {
        const shown = readCalculatedFigureEvidence(node.attrs)?.figure.shown ?? "";
        return shown ? [schema.text(shown, node.marks)] : [];
      }
      if (!unrestricted && isFigureWallBlocked(attrs, runsById, gate, libraryLoaded)) {
        return [schema.text(attrs.figure.shown, node.marks)];
      }
      return [node];
    }

    if (name === CHART_NODE) {
      const chart = readChart(node.attrs);
      if (
        !unrestricted &&
        isChartWallBlocked(node.attrs.data, chart, runsById, gate, libraryLoaded)
      ) {
        if (
          chart.source.kind === "table" &&
          chart.source.blockId !== null &&
          tableBlockIds.has(chart.source.blockId)
        ) {
          return [];
        }
        return flattenChartToNodes(chart, schema);
      }
      if (!unrestricted && node.attrs.claimCheck !== null && node.attrs.claimCheck !== undefined) {
        return [node.type.create({ ...node.attrs, claimCheck: null }, node.content, node.marks)];
      }
      return [node];
    }

    if (name === "table") {
      const children = sanitizeChildren(node.content);
      if (!unrestricted) {
        const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
        if (binding !== null && (!libraryLoaded || blockedRunIds.has(binding.id))) {
          return [
            node.type.create(
              { ...node.attrs, [ANALYSIS_TABLE_ATTRIBUTE]: null },
              children,
              node.marks,
            ),
          ];
        }
      }
      return [node.copy(children)];
    }

    if (name === ANALYSIS_TABLE_NODE) {
      if (!unrestricted) {
        const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
        if (!libraryLoaded || (binding !== null && blockedRunIds.has(binding.id))) {
          return [];
        }
      }
      return [node];
    }

    if (name === COMPARISON_ROW_NODE) {
      const children = sanitizeChildren(node.content);
      if (!unrestricted) {
        const documentId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
        const currentName =
          typeof node.attrs.documentName === "string" ? node.attrs.documentName : "";
        if (documentId === "" && validWithheldLabels.has(currentName)) {
          return [
            node.type.create(
              { ...node.attrs, documentId: null, documentName: currentName },
              children,
              node.marks,
            ),
          ];
        }
        const outcome = documentId ? gate.checkId(documentId) : null;
        if (!libraryLoaded || outcome === null || isWallBlocked(outcome)) {
          const label = withheldDocumentLabel(
            libraryLoaded ? (outcome?.walledFolder ?? "") : "",
            t,
          );
          return [
            node.type.create(
              { ...node.attrs, documentId: null, documentName: label },
              children,
              node.marks,
            ),
          ];
        }
      }
      return [node.copy(children)];
    }

    if (name === DOCUMENT_CHIP_NODE) {
      if (!unrestricted) {
        const documentId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
        const outcome = documentId ? gate.checkId(documentId) : null;
        if (!libraryLoaded || outcome === null || isWallBlocked(outcome)) {
          const label = withheldDocumentLabel(
            libraryLoaded ? (outcome?.walledFolder ?? "") : "",
            t,
          );
          return [schema.text(label, node.marks)];
        }
      }
      return [node];
    }

    // Default: unknown or future node types never keep embedded structured data.
    return flattenUnknownNode(node, sanitizeChildren, schema);
  };

  return sanitizeChildren(fragment);
}

function maxEdgeDepth(fragment: Fragment, side: "start" | "end"): number {
  let depth = 0;
  let current = fragment;
  while (current.childCount > 0) {
    const edge = side === "start" ? current.firstChild : current.lastChild;
    if (!edge || edge.isLeaf) break;
    depth += 1;
    current = edge.content;
  }
  return depth;
}

export function sanitizeCopiedFragment(fragment: Fragment, ctx: SanitizeContext): Fragment {
  const resolved = resolveRuns(fragment, ctx);
  return sanitizeFragmentWithRuns(fragment, ctx, resolved);
}

export function sanitizeCopiedSlice(slice: Slice, ctx: SanitizeContext): Slice {
  const content = sanitizeCopiedFragment(slice.content, ctx);
  const openStart = Math.min(slice.openStart, maxEdgeDepth(content, "start"));
  const openEnd = Math.min(slice.openEnd, maxEdgeDepth(content, "end"));
  return new Slice(content, openStart, openEnd);
}
