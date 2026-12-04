/**
 * Single allowlist sanitizer for everything copied or dragged out of a Note (#4059).
 *
 * A node keeps embedded structured data only when its type is on `PLAIN_CLIPBOARD_NODES`
 * (plain rich-text structure that carries no source or model metadata) or every Document/Passage
 * source inside it passes the shared `WallGate` with a loaded Library. For any walled node that
 * keeps its structural tag (`citation`, `comparisonRow`, `comparisonCell`, `question`, `answer`,
 * blocked `table`), attributes are filtered through a per-attribute allowlist so only attributes
 * that cannot hold text from a source or a model (plus the withheld Folder label) survive.
 * Blocked figures, Charts, Analysis tables, DocumentChips, and any unknown/future node type
 * are flattened to what is visibly on screen and readable.
 */
import {
  DOMSerializer,
  Fragment,
  type Mark,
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
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  IMAGE_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MISSING_NUMBER_NODE,
  NOTE_TAB_NODE,
  PAGE_BREAK_NODE,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
  QUESTION_BLOCK,
  type RetainedFigureAnalysis,
  TABLE_OF_CONTENTS_NODE,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
  WORD_LOOK_ATTRIBUTE,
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
 * Plain structural and text nodes that cannot embed Library Document, Passage, or model metadata.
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
]);

/**
 * Per-attribute allowlist for walled or restricted nodes that keep their structural node type
 * (#4059, R1). Only attributes that cannot hold text from a source Document or a model survive;
 * every other attribute is omitted so ProseMirror resets it to its schema default.
 */
export const WALLED_NODE_ATTRIBUTES: Readonly<Record<string, ReadonlySet<string>>> = {
  [CITATION_NODE]: new Set(["check", "pageChecked", "foundByCheck", "id", PROPOSAL_ATTRIBUTE]),
  [COMPARISON_ROW_NODE]: new Set(),
  [COMPARISON_CELL_NODE]: new Set(["questionId", "status", "edited", "problem"]),
  [QUESTION_BLOCK]: new Set([BLOCK_ID_ATTRIBUTE, "providerId", "modelId", "forcedSkill"]),
  [ANSWER_BLOCK]: new Set([
    BLOCK_ID_ATTRIBUTE,
    "questionId",
    "providerId",
    "modelId",
    "status",
    "errorKind",
    "generatedMarks",
  ]),
  table: new Set([
    BLOCK_ID_ATTRIBUTE,
    WORD_LOOK_ATTRIBUTE,
    INCLUDE_IN_CONTEXT_ATTRIBUTE,
    PROPOSAL_ATTRIBUTE,
  ]),
};

/**
 * Per-attribute allowlist for nodes whose own sources passed the wall gate while another wall
 * exists in the Library, stripping only `claimCheck` which may have read a walled Document.
 */
const OPEN_UNDER_WALL_ATTRIBUTES: Readonly<Record<string, ReadonlySet<string>>> = {
  [CALCULATED_FIGURE_NODE]: new Set([
    BLOCK_ID_ATTRIBUTE,
    "figure",
    "analysisId",
    PROPOSAL_ATTRIBUTE,
  ]),
  [CHART_NODE]: new Set([
    BLOCK_ID_ATTRIBUTE,
    "kind",
    "title",
    "drawn",
    "data",
    "source",
    INCLUDE_IN_CONTEXT_ATTRIBUTE,
    PROPOSAL_ATTRIBUTE,
  ]),
};

function allowAttributes(
  node: ProseMirrorNode,
  allowed: ReadonlySet<string>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const key of Object.keys(node.attrs)) {
    if (allowed.has(key)) next[key] = node.attrs[key];
  }
  return { ...next, ...overrides };
}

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

  const sanitizeMarks = (marks: readonly Mark[]): readonly Mark[] =>
    unrestricted || !marks.some((mark) => mark.type.name === CLAIM_CHECK_MARK)
      ? marks
      : marks.filter((mark) => mark.type.name !== CLAIM_CHECK_MARK);

  type ComparisonRowState = "open" | "walled" | null;

  const sanitizeChildren = (content: Fragment, rowState: ComparisonRowState): Fragment =>
    Fragment.fromArray(content.content.flatMap((child) => sanitizeNode(child, rowState)));

  const sanitizeNode = (node: ProseMirrorNode, rowState: ComparisonRowState): ProseMirrorNode[] => {
    const name = node.type.name;
    const marks = sanitizeMarks(node.marks);

    if (PLAIN_CLIPBOARD_NODES.has(name)) {
      if (node.isLeaf) return [marks === node.marks ? node : node.mark(marks)];
      const children = sanitizeChildren(node.content, rowState);
      return [node.type.create(node.attrs, children, marks)];
    }

    if (name === CITATION_NODE) {
      if (unrestricted) return [node];
      const rawDocId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
      const rawDocName = typeof node.attrs.documentName === "string" ? node.attrs.documentName : "";
      const citationAllowed = WALLED_NODE_ATTRIBUTES[CITATION_NODE] ?? new Set<string>();
      if (rawDocId === "" && validWithheldLabels.has(rawDocName)) {
        return [
          node.type.create(
            allowAttributes(node, citationAllowed, { documentName: rawDocName }),
            node.content,
            marks,
          ),
        ];
      }
      const gated = gateCitation(node.attrs as Partial<CitationAttributes>, gate);
      if (!libraryLoaded || gated.ownBlocked) {
        const label = withheldDocumentLabel(libraryLoaded ? (gated.own.walledFolder ?? "") : "", t);
        return [
          node.type.create(
            allowAttributes(node, citationAllowed, { documentName: label }),
            node.content,
            marks,
          ),
        ];
      }
      if (
        gated.verdict === null &&
        (node.attrs.verdict !== undefined || node.attrs.verdictDocuments !== undefined)
      ) {
        return [
          node.type.create(
            { ...node.attrs, verdict: undefined, verdictDocuments: undefined },
            node.content,
            marks,
          ),
        ];
      }
      return [marks === node.marks ? node : node.mark(marks)];
    }

    if (name === QUESTION_BLOCK) {
      const children = sanitizeChildren(node.content, rowState);
      if (unrestricted) return [node.copy(children)];
      const allowed = WALLED_NODE_ATTRIBUTES[QUESTION_BLOCK] ?? new Set<string>();
      return [node.type.create(allowAttributes(node, allowed), children, marks)];
    }

    if (name === ANSWER_BLOCK) {
      const children = sanitizeChildren(node.content, rowState);
      if (unrestricted) return [node.copy(children)];
      const allowed = WALLED_NODE_ATTRIBUTES[ANSWER_BLOCK] ?? new Set<string>();
      return [node.type.create(allowAttributes(node, allowed), children, marks)];
    }

    if (name === CALCULATED_FIGURE_NODE) {
      const attrs = readCalculatedFigureAttributes(node.attrs);
      if (!attrs) {
        const shown = readCalculatedFigureEvidence(node.attrs)?.figure.shown ?? "";
        return shown ? [schema.text(shown, marks)] : [];
      }
      if (!unrestricted && isFigureWallBlocked(attrs, runsById, gate, libraryLoaded)) {
        return [schema.text(attrs.figure.shown, marks)];
      }
      if (!unrestricted && node.attrs.claimCheck !== null && node.attrs.claimCheck !== undefined) {
        const allowed = OPEN_UNDER_WALL_ATTRIBUTES[CALCULATED_FIGURE_NODE] ?? new Set<string>();
        return [node.type.create(allowAttributes(node, allowed), node.content, marks)];
      }
      return [marks === node.marks ? node : node.mark(marks)];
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
        const allowed = OPEN_UNDER_WALL_ATTRIBUTES[CHART_NODE] ?? new Set<string>();
        return [node.type.create(allowAttributes(node, allowed), node.content, marks)];
      }
      return [marks === node.marks ? node : node.mark(marks)];
    }

    if (name === "table") {
      const children = sanitizeChildren(node.content, rowState);
      if (!unrestricted) {
        const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
        if (binding !== null && (!libraryLoaded || blockedRunIds.has(binding.id))) {
          const allowed = WALLED_NODE_ATTRIBUTES.table ?? new Set<string>();
          return [node.type.create(allowAttributes(node, allowed), children, marks)];
        }
      }
      return [node.type.create(node.attrs, children, marks)];
    }

    if (name === ANALYSIS_TABLE_NODE) {
      if (!unrestricted) {
        const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
        if (!libraryLoaded || (binding !== null && blockedRunIds.has(binding.id))) {
          return [];
        }
      }
      return [marks === node.marks ? node : node.mark(marks)];
    }

    if (name === COMPARISON_ROW_NODE) {
      if (unrestricted) {
        return [node.copy(sanitizeChildren(node.content, "open"))];
      }
      const rowAllowed = WALLED_NODE_ATTRIBUTES[COMPARISON_ROW_NODE] ?? new Set<string>();
      const documentId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
      const currentName =
        typeof node.attrs.documentName === "string" ? node.attrs.documentName : "";
      if (documentId === "" && validWithheldLabels.has(currentName)) {
        const children = sanitizeChildren(node.content, "walled");
        return [
          node.type.create(
            allowAttributes(node, rowAllowed, { documentId: null, documentName: currentName }),
            children,
            marks,
          ),
        ];
      }
      const outcome = documentId ? gate.checkId(documentId) : null;
      if (!libraryLoaded || outcome === null || isWallBlocked(outcome)) {
        const label = withheldDocumentLabel(libraryLoaded ? (outcome?.walledFolder ?? "") : "", t);
        const children = sanitizeChildren(node.content, "walled");
        return [
          node.type.create(
            allowAttributes(node, rowAllowed, { documentId: null, documentName: label }),
            children,
            marks,
          ),
        ];
      }
      return [node.type.create(node.attrs, sanitizeChildren(node.content, "open"), marks)];
    }

    if (name === COMPARISON_CELL_NODE) {
      const children = sanitizeChildren(node.content, rowState);
      if (unrestricted || rowState === "open") {
        return [node.type.create(node.attrs, children, marks)];
      }
      const cellAllowed = WALLED_NODE_ATTRIBUTES[COMPARISON_CELL_NODE] ?? new Set<string>();
      return [node.type.create(allowAttributes(node, cellAllowed), children, marks)];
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
          return [schema.text(label, marks)];
        }
      }
      return [marks === node.marks ? node : node.mark(marks)];
    }

    // Default: unknown or future node types never keep embedded structured data.
    return flattenUnknownNode(node, (content) => sanitizeChildren(content, rowState), schema);
  };

  return sanitizeChildren(fragment, null);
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
