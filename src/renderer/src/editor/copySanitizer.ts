/**
 * Single allowlist sanitizer for everything copied or dragged out of a Note (#4059).
 *
 * When any kept-inside Folder wall is active (or Library state has not loaded yet):
 * - No node blindly keeps `node.attrs`: every kept node passes through a strict per-attribute
 *   allowlist validating enums, booleans, bounded numbers, or validated formatting objects so no
 *   arbitrary string attribute from a withheld Document or model can survive.
 * - Every mark passes through a strict per-mark allowlist (stripping `link`, `claimCheck`,
 *   `proposalInsert`, `proposalDelete`, `comment`, `wordRun`, `textFont`, and invalid formatting
 *   values).
 * - Walled or unproven nodes and their text slots are dropped or replaced by the withheld Folder
 *   label: blocked Charts (including title/labels/values), blocked Analysis table markers and
 *   their caption paragraphs, walled ComparisonRow / ComparisonCell attributes and cell text,
 *   ComparisonTable title/instruction/questions whenever any row is walled (or Library is
 *   unloaded), footnotes citing a walled Document (keeping plain User footnotes readable),
 *   imported Word atoms/blocks (`wordAtom`, `wordBlock`), unproven images (`image`, `picture`),
 *   `noteTab`, walled `documentChip`, and unknown/future nodes.
 * - Walled `calculatedFigure` keeps only its visible `shown` value as plain text (matching Word
 *   and shared-page exports) and strips all embedded figure metadata.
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
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  IMAGE_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MISSING_NUMBER_NODE,
  NOTE_TAB_NODE,
  PAGE_BREAK_NODE,
  PARAGRAPH_FORMAT_ATTRIBUTE,
  PICTURE_NODE,
  QUESTION_BLOCK,
  type RetainedFigureAnalysis,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TABLE_OF_CONTENTS_NODE,
  TEXT_COLOR_MARK,
  TEXT_SIZE_MARK,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
  WORD_TAB_MARK,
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
  listedRows,
  readChart,
  valueCitations,
} from "../../../shared/charts";
import { boundTablesIn, calculatedFiguresIn, readTableBinding } from "../../../shared/figureRuns";
import { translate } from "../../../shared/i18n";
import type { Translate } from "../../../shared/locations";
import { isNumberingScheme } from "../../../shared/numbering";
import { readTextColor, readTextSize, storedFormat } from "../../../shared/paragraphFormat";
import { lowlight } from "./codeLanguages";
import { CONTINUES_ATTRIBUTE, NUMBERING_ATTRIBUTE, START_LEVEL_ATTRIBUTE } from "./numbering";

/**
 * Plain prose and layout nodes that keep their node type under a wall while having every attribute
 * validated through `sanitizePlainNodeAttrs` (no raw `node.attrs` pass-through).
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
  MISSING_NUMBER_NODE,
]);

/**
 * Unproven non-prose nodes with no per-Document provenance (`documentId`) that can carry text or
 * payloads from an imported Word file or Analysis plot: dropped under a wall (#4059, R1).
 */
const DROPPED_UNDER_WALL_NODES: ReadonlySet<string> = new Set([
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
  PICTURE_NODE,
  IMAGE_NODE,
  NOTE_TAB_NODE,
]);

const KNOWN_CLIPBOARD_NODES: ReadonlySet<string> = new Set([
  ...PLAIN_CLIPBOARD_NODES,
  ...DROPPED_UNDER_WALL_NODES,
  FOOTNOTE_NODE,
  CITATION_NODE,
  QUESTION_BLOCK,
  ANSWER_BLOCK,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  "table",
  ANALYSIS_TABLE_NODE,
  COMPARISON_TABLE_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_CELL_NODE,
  DOCUMENT_CHIP_NODE,
]);

/** Attr-less formatting marks that cannot carry text from a source or a model. */
const SAFE_PLAIN_MARKS: ReadonlySet<string> = new Set([
  "bold",
  "italic",
  "strike",
  "underline",
  "highlight",
  "code",
  SUPERSCRIPT_MARK,
  SUBSCRIPT_MARK,
  GENERATED_MARK,
  WORD_TAB_MARK,
]);

const KNOWN_CITATION_CHECKS: ReadonlySet<string> = new Set([
  "checking",
  "found",
  "not-found",
  "cant-check",
  "changed",
  "contradicted",
  "unsupported",
]);

const KNOWN_CELL_STATUSES: ReadonlySet<string> = new Set(["waiting", "writing", "done", "failed"]);

const KNOWN_CELL_PROBLEMS: ReadonlySet<string> = new Set([
  "not-found",
  "scale-changed",
  "nothing-to-search",
  "source-removed",
  "left-out",
  "not-cited",
  "cost-cap",
  "plan-limit",
  "auth",
  "network",
  "rate-limit",
  "out-of-credit",
  "provider",
  "invalid-request",
  "overloaded",
  "context-length",
  "timeout",
  "unknown",
]);

const KNOWN_ANSWER_STATUSES: ReadonlySet<string> = new Set([
  "streaming",
  "done",
  "error",
  "stopped",
]);

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : fallback;
}

function nonNegativeIntOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function validFigureRole(value: unknown): "total" | "detail" | null {
  return value === "total" || value === "detail" ? value : null;
}

function validColWidth(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const nums = value.filter(
    (entry): entry is number => typeof entry === "number" && Number.isFinite(entry) && entry > 0,
  );
  return nums.length === value.length ? nums : null;
}

function validCodeLanguage(value: unknown): string | null {
  if (typeof value !== "string" || value === "") return null;
  return lowlight.registered(value) ? value : null;
}

function sanitizePlainNodeAttrs(node: ProseMirrorNode): Record<string, unknown> {
  const name = node.type.name;
  const attrs = node.attrs;
  if (name === "paragraph") {
    const format = storedFormat(attrs[PARAGRAPH_FORMAT_ATTRIBUTE]);
    return {
      ...(format !== null && { [PARAGRAPH_FORMAT_ATTRIBUTE]: format }),
      ...(attrs[INCLUDE_IN_CONTEXT_ATTRIBUTE] === false && {
        [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false,
      }),
    };
  }
  if (name === "heading") {
    const level =
      typeof attrs.level === "number" &&
      Number.isInteger(attrs.level) &&
      attrs.level >= 1 &&
      attrs.level <= 6
        ? attrs.level
        : 1;
    const format = storedFormat(attrs[PARAGRAPH_FORMAT_ATTRIBUTE]);
    return {
      level,
      ...(format !== null && { [PARAGRAPH_FORMAT_ATTRIBUTE]: format }),
      ...(attrs[INCLUDE_IN_CONTEXT_ATTRIBUTE] === false && {
        [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false,
      }),
    };
  }
  if (name === "codeBlock") {
    return { language: validCodeLanguage(attrs.language) };
  }
  if (name === "orderedList") {
    return {
      start: positiveInt(attrs.start, 1),
      type: null,
      [NUMBERING_ATTRIBUTE]: isNumberingScheme(attrs[NUMBERING_ATTRIBUTE])
        ? attrs[NUMBERING_ATTRIBUTE]
        : null,
      [START_LEVEL_ATTRIBUTE]: nonNegativeIntOrNull(attrs[START_LEVEL_ATTRIBUTE]),
      [CONTINUES_ATTRIBUTE]: attrs[CONTINUES_ATTRIBUTE] === true ? true : null,
    };
  }
  if (name === "taskItem") {
    return { checked: attrs.checked === true };
  }
  if (name === "tableRow") {
    return { figureRowRole: validFigureRole(attrs.figureRowRole) };
  }
  if (name === "tableCell" || name === "tableHeader") {
    return {
      colspan: positiveInt(attrs.colspan, 1),
      rowspan: positiveInt(attrs.rowspan, 1),
      colwidth: validColWidth(attrs.colwidth),
      figureColumnRole: validFigureRole(attrs.figureColumnRole),
    };
  }
  if (name === "blockMath" || name === "inlineMath") {
    return { latex: typeof attrs.latex === "string" ? attrs.latex : "" };
  }
  return {};
}

function sanitizeMarksUnderWall(marks: readonly Mark[]): readonly Mark[] {
  if (marks.length === 0) return marks;
  let changed = false;
  const kept: Mark[] = [];
  for (const mark of marks) {
    const name = mark.type.name;
    if (SAFE_PLAIN_MARKS.has(name)) {
      kept.push(mark);
      continue;
    }
    if (name === TEXT_COLOR_MARK) {
      const color = readTextColor(mark.attrs.color);
      if (color !== null) {
        kept.push(color === mark.attrs.color ? mark : mark.type.create({ color }));
        if (color !== mark.attrs.color) changed = true;
        continue;
      }
    } else if (name === TEXT_SIZE_MARK) {
      const size = readTextSize(mark.attrs.size);
      if (size !== null) {
        kept.push(size === mark.attrs.size ? mark : mark.type.create({ size }));
        if (size !== mark.attrs.size) changed = true;
        continue;
      }
    }
    changed = true;
  }
  return changed ? kept : marks;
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

function collectRawChartBlockedFolders(
  value: unknown,
  gate: WallGate,
  folders: Set<string>,
): boolean {
  if (value === null || value === undefined || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    let blocked = false;
    for (const item of value) {
      if (collectRawChartBlockedFolders(item, gate, folders)) blocked = true;
    }
    return blocked;
  }
  const record = value as Record<string, unknown>;
  let blocked = false;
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
    if (gated.ownBlocked) {
      blocked = true;
      if (gated.own.walledFolder) folders.add(gated.own.walledFolder.trim());
    }
    if (record.verdict !== undefined && record.verdict !== null && gated.verdict === null) {
      blocked = true;
      for (const id of cite.verdictDocuments ?? []) {
        const out = gate.checkId(id);
        if (out.walledFolder) folders.add(out.walledFolder.trim());
      }
    }
  }
  for (const child of Object.values(record)) {
    if (collectRawChartBlockedFolders(child, gate, folders)) blocked = true;
  }
  return blocked;
}

function collectFigureBlockedFolders(
  figure: CalculatedFigure,
  analysisId: string | null,
  runsById: ReadonlyMap<string, RetainedFigureAnalysis>,
  gate: WallGate,
  folders: Set<string>,
): void {
  const checkCite = (cite: Partial<CitationAttributes> | null | undefined) => {
    if (!cite) return;
    const out = gate.checkCitation(cite);
    if (out.walledFolder) folders.add(out.walledFolder.trim());
  };
  for (const input of figure.inputs) {
    checkCite(input.citation);
    checkCite(input.unitStatement?.citation);
  }
  if (figure.workbook) {
    checkCite(figure.workbook.cell.input?.citation);
    checkCite(figure.workbook.cell.input?.unitStatement?.citation);
    checkCite(figure.workbook.text?.citation);
  }
  if (figure.analysis && analysisId !== null) {
    const run = runsById.get(analysisId);
    for (const input of run?.inputs ?? []) {
      if (input.kind === "figure") {
        checkCite(input.input.citation);
        checkCite(input.input.unitStatement?.citation);
      } else {
        checkCite(input.citation);
      }
    }
  }
}

function inspectChartWall(
  rawData: unknown,
  chart: ChartAttributes,
  runsById: ReadonlyMap<string, RetainedFigureAnalysis>,
  gate: WallGate,
  libraryLoaded: boolean,
): { blocked: boolean; folders: Set<string> } {
  const folders = new Set<string>();
  if (!libraryLoaded) return { blocked: true, folders };
  if (gate.seesAllDocuments) return { blocked: false, folders };
  let blocked = collectRawChartBlockedFolders(rawData, gate, folders);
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
        if (gated.ownBlocked) {
          blocked = true;
          if (gated.own.walledFolder) folders.add(gated.own.walledFolder.trim());
        }
        if (cite.verdict !== undefined && cite.verdict !== null && gated.verdict === null) {
          blocked = true;
        }
      }
      if (value.figure && isFigureWallBlocked(value.figure, runsById, gate, libraryLoaded)) {
        blocked = true;
        collectFigureBlockedFolders(
          value.figure.figure,
          value.figure.analysisId,
          runsById,
          gate,
          folders,
        );
      }
    }
  }
  return { blocked, folders };
}

function formatWithheldLabels(folders: ReadonlySet<string>, t: Translate): string {
  const named = [...folders].filter((folder) => folder.trim() !== "");
  if (named.length === 0) return withheldDocumentLabel("", t);
  return named.map((folder) => withheldDocumentLabel(folder, t)).join(t("export.parts.separator"));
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
  marks: readonly Mark[],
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
  if (node.isInline) return [schema.text(visible, marks)];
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

function comparisonRowWall(
  row: ProseMirrorNode,
  gate: WallGate,
  libraryLoaded: boolean,
  validWithheldLabels: ReadonlySet<string>,
  t: Translate,
): { walled: boolean; label: string } {
  const documentId = typeof row.attrs.documentId === "string" ? row.attrs.documentId : "";
  const currentName = typeof row.attrs.documentName === "string" ? row.attrs.documentName : "";
  if (documentId === "" && validWithheldLabels.has(currentName)) {
    return { walled: true, label: currentName };
  }
  const outcome = documentId ? gate.checkId(documentId) : null;
  if (!libraryLoaded || outcome === null || isWallBlocked(outcome)) {
    return {
      walled: true,
      label: withheldDocumentLabel(libraryLoaded ? (outcome?.walledFolder ?? "") : "", t),
    };
  }
  return { walled: false, label: currentName };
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
  const blockedTableBlockIds = new Set<unknown>();
  fragment.descendants((node) => {
    if (node.type.name === "table" && node.attrs[BLOCK_ID_ATTRIBUTE]) {
      const id = node.attrs[BLOCK_ID_ATTRIBUTE];
      tableBlockIds.add(id);
      const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
      if (binding !== null && (!libraryLoaded || blockedRunIds.has(binding.id))) {
        blockedTableBlockIds.add(id);
      }
    }
    return true;
  });

  const isAnalysisMarkerBlocked = (node: ProseMirrorNode): boolean => {
    if (node.type.name !== ANALYSIS_TABLE_NODE) return false;
    const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
    return !libraryLoaded || binding === null || blockedRunIds.has(binding.id);
  };

  const hasBlockedAnalysisMarker = (node: ProseMirrorNode): boolean => {
    let blocked = false;
    node.forEach((child) => {
      if (!blocked && isAnalysisMarkerBlocked(child)) blocked = true;
    });
    return blocked;
  };

  const inspectFootnoteWall = (
    footnote: ProseMirrorNode,
  ): { walled: boolean; labels: Set<string> } => {
    const labels = new Set<string>();
    if (!libraryLoaded) return { walled: true, labels };
    let walled =
      (typeof footnote.attrs.source === "string" && footnote.attrs.source !== "") ||
      footnote.attrs.endnote === true;
    footnote.descendants((child) => {
      if (child.type.name === CITATION_NODE) {
        const rawDocId = typeof child.attrs.documentId === "string" ? child.attrs.documentId : "";
        const rawDocName =
          typeof child.attrs.documentName === "string" ? child.attrs.documentName : "";
        if (rawDocId === "" && validWithheldLabels.has(rawDocName)) {
          walled = true;
          labels.add(rawDocName);
          return true;
        }
        const gated = gateCitation(child.attrs as Partial<CitationAttributes>, gate);
        if (gated.ownBlocked) {
          walled = true;
          labels.add(withheldDocumentLabel(gated.own.walledFolder ?? "", t));
        }
      } else if (child.type.name === WORD_ATOM_NODE) {
        walled = true;
      }
      return true;
    });
    return { walled, labels };
  };

  const sanitizeMarks = (marks: readonly Mark[]): readonly Mark[] =>
    unrestricted ? marks : sanitizeMarksUnderWall(marks);

  type ComparisonRowState = "open" | "walled" | null;

  const sanitizeChildren = (content: Fragment, rowState: ComparisonRowState): Fragment =>
    Fragment.fromArray(content.content.flatMap((child) => sanitizeNode(child, rowState)));

  const sanitizeNode = (node: ProseMirrorNode, rowState: ComparisonRowState): ProseMirrorNode[] => {
    const name = node.type.name;
    const marks = sanitizeMarks(node.marks);

    if (unrestricted) {
      if (KNOWN_CLIPBOARD_NODES.has(name)) {
        return [node.isLeaf ? node : node.copy(sanitizeChildren(node.content, "open"))];
      }
      return flattenUnknownNode(
        node,
        (content) => sanitizeChildren(content, "open"),
        marks,
        schema,
      );
    }

    if (DROPPED_UNDER_WALL_NODES.has(name)) {
      return [];
    }

    if (PLAIN_CLIPBOARD_NODES.has(name)) {
      if ((name === "paragraph" || name === "heading") && hasBlockedAnalysisMarker(node)) {
        return [];
      }
      if (node.isText) {
        return [marks === node.marks ? node : node.mark(marks)];
      }
      const cleanAttrs = sanitizePlainNodeAttrs(node);
      if (node.isLeaf) {
        return [node.type.create(cleanAttrs, null, marks)];
      }
      const children = sanitizeChildren(node.content, rowState);
      return [node.type.create(cleanAttrs, children, marks)];
    }

    if (name === FOOTNOTE_NODE) {
      // Strip `source` and `endnote` too so `noteCopies.transformCopied` never re-tags copied
      // footnotes with a Word file hash under a wall (#4059, R1).
      const wall = inspectFootnoteWall(node);
      if (wall.walled) {
        const labelText =
          wall.labels.size > 0
            ? [...wall.labels].join(t("export.parts.separator"))
            : withheldDocumentLabel("", t);
        return [node.type.create({}, [schema.text(`[${labelText}]`)], marks)];
      }
      const children = sanitizeChildren(node.content, rowState);
      return [node.type.create({}, children, marks)];
    }

    if (name === CITATION_NODE) {
      const rawDocId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
      const rawDocName = typeof node.attrs.documentName === "string" ? node.attrs.documentName : "";
      const safeCheck =
        typeof node.attrs.check === "string" && KNOWN_CITATION_CHECKS.has(node.attrs.check)
          ? node.attrs.check
          : "checking";
      const walledBaseAttrs = {
        check: safeCheck,
        ...(node.attrs.pageChecked === true && { pageChecked: true }),
        ...(node.attrs.foundByCheck === true && { foundByCheck: true }),
      };
      if (rawDocId === "" && validWithheldLabels.has(rawDocName)) {
        return [
          node.type.create({ ...walledBaseAttrs, documentName: rawDocName }, node.content, marks),
        ];
      }
      const gated = gateCitation(node.attrs as Partial<CitationAttributes>, gate);
      if (!libraryLoaded || gated.ownBlocked) {
        const label = withheldDocumentLabel(libraryLoaded ? (gated.own.walledFolder ?? "") : "", t);
        return [node.type.create({ ...walledBaseAttrs, documentName: label }, node.content, marks)];
      }
      const rawVerdictDocs = Array.isArray(node.attrs.verdictDocuments)
        ? (node.attrs.verdictDocuments as unknown[]).filter(
            (id): id is string => typeof id === "string" && id !== "",
          )
        : undefined;
      const verdictBlocked =
        gated.verdict === null ||
        rawVerdictDocs?.some((id) => isWallBlocked(gate.checkId(id))) === true;
      const openAttrs = {
        passageId: node.attrs.passageId ?? null,
        documentId: node.attrs.documentId ?? null,
        documentName: node.attrs.documentName ?? null,
        contentHash: node.attrs.contentHash ?? null,
        pageFrom: node.attrs.pageFrom ?? null,
        pageTo: node.attrs.pageTo ?? null,
        location: node.attrs.location ?? null,
        quote: node.attrs.quote ?? null,
        yourNoteAt: node.attrs.yourNoteAt ?? null,
        check: safeCheck,
        checkReason: node.attrs.checkReason ?? null,
        unsure: node.attrs.unsure,
        pageChecked: node.attrs.pageChecked === true ? true : undefined,
        verdict: verdictBlocked ? undefined : node.attrs.verdict,
        verdictDocuments: verdictBlocked ? undefined : rawVerdictDocs,
        quotedWords: node.attrs.quotedWords,
        keptOver: node.attrs.keptOver,
        foundByCheck: node.attrs.foundByCheck === true ? true : undefined,
        id: undefined,
      };
      return [node.type.create(openAttrs, node.content, marks)];
    }

    if (name === QUESTION_BLOCK) {
      const children = sanitizeChildren(node.content, rowState);
      return [node.type.create({}, children, marks)];
    }

    if (name === ANSWER_BLOCK) {
      const children = sanitizeChildren(node.content, rowState);
      const safeStatus =
        typeof node.attrs.status === "string" && KNOWN_ANSWER_STATUSES.has(node.attrs.status)
          ? node.attrs.status
          : "done";
      return [
        node.type.create(
          {
            status: safeStatus,
            ...(node.attrs.generatedMarks === true && { generatedMarks: true }),
          },
          children,
          marks,
        ),
      ];
    }

    if (name === CALCULATED_FIGURE_NODE) {
      const attrs = readCalculatedFigureAttributes(node.attrs);
      if (!attrs) {
        const shown = readCalculatedFigureEvidence(node.attrs)?.figure.shown ?? "";
        return shown ? [schema.text(shown, marks)] : [];
      }
      if (isFigureWallBlocked(attrs, runsById, gate, libraryLoaded)) {
        return [schema.text(attrs.figure.shown, marks)];
      }
      return [
        node.type.create(
          {
            [BLOCK_ID_ATTRIBUTE]: attrs.id,
            figure: attrs.figure,
            analysisId: attrs.analysisId,
          },
          node.content,
          marks,
        ),
      ];
    }

    if (name === CHART_NODE) {
      const chart = readChart(node.attrs);
      const inspected = inspectChartWall(node.attrs.data, chart, runsById, gate, libraryLoaded);
      const sourceTableBlocked =
        chart.source.kind === "table" &&
        chart.source.blockId !== null &&
        blockedTableBlockIds.has(chart.source.blockId);
      if (inspected.blocked || sourceTableBlocked) {
        if (
          chart.source.kind === "table" &&
          chart.source.blockId !== null &&
          tableBlockIds.has(chart.source.blockId)
        ) {
          return [];
        }
        const paragraph = schema.nodes.paragraph;
        if (!paragraph) return [];
        const label = formatWithheldLabels(inspected.folders, t);
        return [paragraph.create(null, schema.text(label))];
      }
      return [
        node.type.create(
          {
            kind: chart.kind,
            title: chart.title,
            drawn: chart.drawn,
            data: node.attrs.data,
            source: node.attrs.source,
          },
          node.content,
          marks,
        ),
      ];
    }

    if (name === "table") {
      const children = sanitizeChildren(node.content, rowState);
      const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
      const keepBinding =
        binding !== null && libraryLoaded && !blockedRunIds.has(binding.id) ? binding : null;
      return [
        node.type.create(
          {
            ...(keepBinding !== null && { [ANALYSIS_TABLE_ATTRIBUTE]: keepBinding }),
            ...(node.attrs[INCLUDE_IN_CONTEXT_ATTRIBUTE] === false && {
              [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false,
            }),
          },
          children,
          marks,
        ),
      ];
    }

    if (name === ANALYSIS_TABLE_NODE) {
      if (isAnalysisMarkerBlocked(node)) return [];
      const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
      return [node.type.create({ [ANALYSIS_TABLE_ATTRIBUTE]: binding }, node.content, marks)];
    }

    if (name === COMPARISON_TABLE_NODE) {
      let anyWalledRow = !libraryLoaded;
      if (!anyWalledRow) {
        node.forEach((child) => {
          if (
            !anyWalledRow &&
            child.type.name === COMPARISON_ROW_NODE &&
            comparisonRowWall(child, gate, libraryLoaded, validWithheldLabels, t).walled
          ) {
            anyWalledRow = true;
          }
        });
      }
      const children = sanitizeChildren(node.content, anyWalledRow ? null : "open");
      if (anyWalledRow) {
        return [node.type.create({}, children, marks)];
      }
      return [
        node.type.create(
          {
            title: node.attrs.title ?? null,
            questions: node.attrs.questions ?? null,
            providerId: node.attrs.providerId ?? null,
            modelId: node.attrs.modelId ?? null,
            instruction: node.attrs.instruction ?? null,
          },
          children,
          marks,
        ),
      ];
    }

    if (name === COMPARISON_ROW_NODE) {
      const rowWall = comparisonRowWall(node, gate, libraryLoaded, validWithheldLabels, t);
      if (rowWall.walled) {
        const children = sanitizeChildren(node.content, "walled");
        return [
          node.type.create({ documentId: null, documentName: rowWall.label }, children, marks),
        ];
      }
      return [
        node.type.create(
          { documentId: node.attrs.documentId, documentName: node.attrs.documentName },
          sanitizeChildren(node.content, "open"),
          marks,
        ),
      ];
    }

    if (name === COMPARISON_CELL_NODE) {
      if (rowState === "open") {
        return [
          node.type.create(
            {
              questionId: node.attrs.questionId ?? null,
              status: node.attrs.status ?? null,
              edited: node.attrs.edited ?? null,
              fillId: node.attrs.fillId ?? null,
              problem: node.attrs.problem ?? null,
              message: node.attrs.message ?? null,
              resetsAt: node.attrs.resetsAt ?? null,
            },
            sanitizeChildren(node.content, "open"),
            marks,
          ),
        ];
      }
      const safeStatus =
        typeof node.attrs.status === "string" && KNOWN_CELL_STATUSES.has(node.attrs.status)
          ? node.attrs.status
          : null;
      const safeProblem =
        typeof node.attrs.problem === "string" && KNOWN_CELL_PROBLEMS.has(node.attrs.problem)
          ? node.attrs.problem
          : null;
      const safeEdited = typeof node.attrs.edited === "boolean" ? node.attrs.edited : null;
      const emptyParagraph = schema.nodes.paragraph?.create();
      return [
        node.type.create(
          {
            ...(safeStatus !== null && { status: safeStatus }),
            ...(safeEdited !== null && { edited: safeEdited }),
            ...(safeProblem !== null && { problem: safeProblem }),
          },
          emptyParagraph ? [emptyParagraph] : [],
          marks,
        ),
      ];
    }

    if (name === DOCUMENT_CHIP_NODE) {
      const documentId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
      const outcome = documentId ? gate.checkId(documentId) : null;
      if (!libraryLoaded || outcome === null || isWallBlocked(outcome)) {
        const label = withheldDocumentLabel(libraryLoaded ? (outcome?.walledFolder ?? "") : "", t);
        return [schema.text(label, marks)];
      }
      return [
        node.type.create(
          { documentId: node.attrs.documentId, name: node.attrs.name },
          node.content,
          marks,
        ),
      ];
    }

    // Default: unknown or future node types never keep embedded structured data.
    return flattenUnknownNode(
      node,
      (content) => sanitizeChildren(content, rowState),
      marks,
      schema,
    );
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
