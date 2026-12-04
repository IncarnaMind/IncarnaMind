/**
 * Single default-deny sanitizer for everything copied or dragged out of a Note (#4059).
 *
 * When any kept-inside Folder wall is active (or Library state has not loaded yet):
 * - Default deny: only what is proven to be the User's own words or formatting leaves; anything
 *   unproven, walled, or unknown is dropped or replaced by the withheld Folder label.
 * - Any unknown / future node type is dropped (`[]`), never flattened to its rendered text.
 * - Every free-text attribute (check reasons, messages, titles, captions, quotes, names, etc.) is
 *   dropped on every node under a wall — open or walled — unless it is listed in
 *   `USER_AUTHORED_NODE_FIELDS` (User-typed math `latex`, and open `comparisonTable` title /
 *   instruction / questions when Library is loaded and every row and descendant is open). Open
 *   Document references (`citation`, `documentChip`, `comparisonRow`) take their Document name
 *   strictly from the verified live open Library Document, never from raw node attributes.
 * - Every mark passes through a strict allowlist (keeping only attr-less formatting/provenance
 *   marks, 6-hex-digit `textColor`, and bounded numeric `textSize`).
 * - Blocked or walled containers (blocked Analysis `table`s, walled `comparisonRow`s and
 *   `comparisonCell`s, walled/imported `footnote`s judged against their full node in `sourceDoc`,
 *   and dropped containers) are withheld whole, children included — for both whole and partial
 *   selections. Open `comparisonTable` rows and cells keep verified `questionId` mappings so
 *   edited open cells survive paste and export.
 * - `calculatedFigure` nodes withhold walled workbook text figures with the Folder label (and drop
 *   malformed figures); other figures keep only their visible `shown` value as plain text under a
 *   wall with all embedded figure metadata and run carriers stripped; same-Note copy/paste restores
 *   originals strictly from in-memory state (`copyCitations`).
 */
import {
  Fragment,
  type Mark,
  type Node as ProseMirrorNode,
  type Schema,
  Slice,
} from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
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
  type CitationLocation,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  type ComparisonQuestion,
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
  isWorkbookTextFigure,
  readCalculatedFigureAttributes,
} from "../../../shared/calculatedFigures";
import {
  type ChartAttributes,
  listedRows,
  readChart,
  valueCitations,
} from "../../../shared/charts";
import { liveDocumentOf } from "../../../shared/citations";
import { boundTablesIn, calculatedFiguresIn, readTableBinding } from "../../../shared/figureRuns";
import { translate } from "../../../shared/i18n";
import { parseLocation, type Translate } from "../../../shared/locations";
import { isNumberingScheme } from "../../../shared/numbering";
import { readTextColor, readTextSize, storedFormat } from "../../../shared/paragraphFormat";
import type { SourceDocument } from "../../../shared/sources";
import { lowlight } from "./codeLanguages";
import { CONTINUES_ATTRIBUTE, NUMBERING_ATTRIBUTE, START_LEVEL_ATTRIBUTE } from "./numbering";

/**
 * Explicit allowlist of User-authored free-text node attributes that may survive under a wall
 * (#4059). Every other free-text attribute on any node (open or walled) is dropped by default.
 */
export const USER_AUTHORED_NODE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  blockMath: ["latex"],
  inlineMath: ["latex"],
  // Kept only when Library is loaded and every row and descendant in the table is open.
  [COMPARISON_TABLE_NODE]: ["title", "instruction", "questions"],
};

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

function positiveIntOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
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

/** Keeps only numeric/structural Location fields under a wall — strips free-text heading/sheet/printed. */
function safeNumericLocation(raw: unknown): CitationLocation | null {
  const parsed = parseLocation(raw);
  if (!parsed) return null;
  if (parsed.kind === "page") return { kind: "page", from: parsed.from, to: parsed.to };
  if (parsed.kind === "slide") return { kind: "slide", from: parsed.from, to: parsed.to };
  if (parsed.kind === "rows")
    return { kind: "rows", sheet: null, from: parsed.from, to: parsed.to };
  return null;
}

function sanitizeComparisonQuestions(raw: unknown): ComparisonQuestion[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: ComparisonQuestion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || rec.id === "" || seen.has(rec.id)) continue;
    if (typeof rec.text !== "string") continue;
    seen.add(rec.id);
    const width = typeof rec.width === "number" ? rec.width : Number.NaN;
    out.push({
      id: rec.id,
      text: rec.text,
      ...(typeof rec.label === "string" && { label: rec.label }),
      ...(Number.isFinite(width) && width > 0 && { width }),
      ...(typeof rec.hidden === "boolean" && { hidden: rec.hidden }),
    });
  }
  return out;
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
  documents?: readonly SourceDocument[] | null;
  walledFolderNames?: ReadonlySet<string>;
  language: Language;
  figureRuns: (blocks: readonly NodeJSON[]) => readonly RetainedFigureAnalysis[];
  sourceDoc?: ProseMirrorNode;
  selection?: { from: number; to: number } | null;
}

function citationHasWalledVerdictRef(
  cite: Partial<CitationAttributes> | Readonly<Record<string, unknown>>,
  gate: WallGate,
): boolean {
  const verdictDocs = Array.isArray(cite.verdictDocuments) ? cite.verdictDocuments : [];
  for (const id of verdictDocs) {
    if (typeof id === "string" && id !== "" && isWallBlocked(gate.checkId(id))) return true;
  }
  const gated = gateCitation(cite as Partial<CitationAttributes>, gate);
  if (typeof cite.verdict === "string" && cite.verdict !== "" && gated.verdict === null) {
    return true;
  }
  return false;
}

function citationBlockedOrCrossWalled(cite: Partial<CitationAttributes>, gate: WallGate): boolean {
  return !canShowPassage(cite, gate) || citationHasWalledVerdictRef(cite, gate);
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
      if (citationBlockedOrCrossWalled(input.input.citation, gate)) return true;
      if (
        input.input.unitStatement &&
        citationBlockedOrCrossWalled(input.input.unitStatement.citation, gate)
      ) {
        return true;
      }
    } else if (citationBlockedOrCrossWalled(input.citation, gate)) {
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
    if (citationBlockedOrCrossWalled(input.citation, gate)) return true;
    if (input.unitStatement && citationBlockedOrCrossWalled(input.unitStatement.citation, gate)) {
      return true;
    }
  }
  if (figure.workbook) {
    const cellInput = figure.workbook.cell.input;
    const textCite = figure.workbook.text?.citation ?? null;
    if (cellInput) {
      if (citationBlockedOrCrossWalled(cellInput.citation, gate)) return true;
      if (
        cellInput.unitStatement &&
        citationBlockedOrCrossWalled(cellInput.unitStatement.citation, gate)
      ) {
        return true;
      }
    }
    if (textCite && citationBlockedOrCrossWalled(textCite, gate)) return true;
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

function collectRunBlockedFolders(
  run: RetainedFigureAnalysis | undefined,
  gate: WallGate,
  folders: Set<string>,
): void {
  if (!run) return;
  const checkCite = (cite: Partial<CitationAttributes> | null | undefined) => {
    if (!cite) return;
    const out = gate.checkCitation(cite);
    if (out.walledFolder) folders.add(out.walledFolder.trim());
    for (const id of cite.verdictDocuments ?? []) {
      const ref = gate.checkId(id);
      if (ref.walledFolder) folders.add(ref.walledFolder.trim());
    }
  };
  for (const input of run.inputs) {
    if (input.kind === "figure") {
      checkCite(input.input.citation);
      checkCite(input.input.unitStatement?.citation);
    } else {
      checkCite(input.citation);
    }
  }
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
    if (citationHasWalledVerdictRef(cite, gate)) {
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
    for (const id of cite.verdictDocuments ?? []) {
      const ref = gate.checkId(id);
      if (ref.walledFolder) folders.add(ref.walledFolder.trim());
    }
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
    collectRunBlockedFolders(runsById.get(analysisId), gate, folders);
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
        if (citationHasWalledVerdictRef(cite, gate)) {
          blocked = true;
          for (const id of cite.verdictDocuments ?? []) {
            const out = gate.checkId(id);
            if (out.walledFolder) folders.add(out.walledFolder.trim());
          }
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

interface ResolvedRuns {
  runsById: Map<string, RetainedFigureAnalysis>;
  blockedRunIds: Set<string>;
}

function resolveRunsForBlocks(
  rawBlocks: readonly NodeJSON[],
  chartFigureBlocks: readonly NodeJSON[],
  hasFigureNode: boolean,
  ctx: SanitizeContext,
): ResolvedRuns {
  const runsById = new Map<string, RetainedFigureAnalysis>();
  const blockedRunIds = new Set<string>();
  if (ctx.gate.seesAllDocuments && ctx.libraryLoaded) {
    return { runsById, blockedRunIds };
  }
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

function resolveRuns(fragment: Fragment, ctx: SanitizeContext): ResolvedRuns {
  if (ctx.gate.seesAllDocuments && ctx.libraryLoaded) {
    return { runsById: new Map(), blockedRunIds: new Set() };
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
  return resolveRunsForBlocks(rawBlocks, chartFigureBlocks, hasFigureNode, ctx);
}

/**
 * Resolves a verified live open Document from `documents` + `gate` (#4059).
 * Returns null if Library is unloaded, the Document is blocked/gone, or it is not in `documents`,
 * so callers never trust free-text `name`/`documentName` attributes on nodes under a wall.
 */
function resolveLiveOpenDocument(
  documentId: string,
  contentHash: string | null,
  documents: readonly SourceDocument[] | null | undefined,
  gate: WallGate,
  libraryLoaded: boolean,
): { id: string; name: string; contentHash: string } | null {
  if (!libraryLoaded || !documents) return null;
  const live = liveDocumentOf(
    {
      ...(documentId !== "" && { documentId }),
      ...(contentHash !== null && contentHash !== "" && { contentHash }),
    },
    documents,
  );
  if (!live) return null;
  if (isWallBlocked(gate.checkId(live.id, live.contentHash))) return null;
  const name = (live.name ?? live.title ?? "").trim();
  if (name === "") return null;
  return { id: live.id, name, contentHash: live.contentHash };
}

function comparisonRowWall(
  row: ProseMirrorNode,
  gate: WallGate,
  libraryLoaded: boolean,
  documents: readonly SourceDocument[] | null | undefined,
  validWithheldLabels: ReadonlySet<string>,
  t: Translate,
): { walled: boolean; label: string; openDoc: { id: string; name: string } | null } {
  const documentId = typeof row.attrs.documentId === "string" ? row.attrs.documentId : "";
  const currentName = typeof row.attrs.documentName === "string" ? row.attrs.documentName : "";
  if (documentId === "" && validWithheldLabels.has(currentName)) {
    return { walled: true, label: currentName, openDoc: null };
  }
  const outcome = documentId ? gate.checkId(documentId) : null;
  const openDoc =
    documentId !== ""
      ? resolveLiveOpenDocument(documentId, null, documents, gate, libraryLoaded)
      : null;
  if (!libraryLoaded || outcome === null || isWallBlocked(outcome) || openDoc === null) {
    return {
      walled: true,
      label: withheldDocumentLabel(libraryLoaded ? (outcome?.walledFolder ?? "") : "", t),
      openDoc: null,
    };
  }
  return { walled: false, label: openDoc.name, openDoc };
}

export function inspectFootnoteWall(
  footnote: ProseMirrorNode,
  gate: WallGate,
  libraryLoaded: boolean,
  validWithheldLabels: ReadonlySet<string>,
  t: Translate,
): { walled: boolean; labels: Set<string> } {
  const labels = new Set<string>();
  if (!libraryLoaded) return { walled: true, labels };
  let walled =
    (typeof footnote.attrs.source === "string" && footnote.attrs.source !== "") ||
    footnote.attrs.endnote === true;
  footnote.descendants((child) => {
    const childName = child.type.name;
    if (childName === "text" || childName === "hardBreak") {
      return true;
    }
    if (childName === CITATION_NODE) {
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
      } else if (citationHasWalledVerdictRef(child.attrs, gate)) {
        walled = true;
        for (const id of (child.attrs.verdictDocuments as unknown[]) ?? []) {
          if (typeof id === "string" && id !== "") {
            const ref = gate.checkId(id);
            if (ref.walledFolder) labels.add(withheldDocumentLabel(ref.walledFolder, t));
          }
        }
      }
      return true;
    }
    walled = true;
    return true;
  });
  return { walled, labels };
}

interface SourceFootnotes {
  all: readonly ProseMirrorNode[];
  byId: ReadonlyMap<string, ProseMirrorNode[]>;
  startEdge: ProseMirrorNode | null;
  endEdge: ProseMirrorNode | null;
}

function enclosingFootnote(doc: ProseMirrorNode, pos: number): ProseMirrorNode | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth >= 1; depth--) {
    const node = $pos.node(depth);
    if (node.type.name === FOOTNOTE_NODE) return node;
  }
  return null;
}

function resolveSourceFootnotes(ctx: SanitizeContext): SourceFootnotes {
  const all: ProseMirrorNode[] = [];
  const byId = new Map<string, ProseMirrorNode[]>();
  const doc = ctx.sourceDoc;
  if (!doc) return { all, byId, startEdge: null, endEdge: null };
  doc.descendants((node) => {
    if (node.type.name === FOOTNOTE_NODE) {
      all.push(node);
      const id = node.attrs[BLOCK_ID_ATTRIBUTE];
      if (typeof id === "string" && id !== "") {
        const list = byId.get(id);
        if (list) list.push(node);
        else byId.set(id, [node]);
      }
      return false;
    }
    return !node.isLeaf;
  });
  const sel = ctx.selection;
  return {
    all,
    byId,
    startEdge: sel ? enclosingFootnote(doc, sel.from) : null,
    endEdge: sel ? enclosingFootnote(doc, sel.to) : null,
  };
}

/**
 * Known container node types that may hold User prose under a wall (subject to per-container wall
 * checks below). Any other container ancestor (including dropped and unknown/future nodes) is
 * denied by default on partial selections (#4059).
 */
const ALLOWED_CONTAINER_NODES: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
  QUESTION_BLOCK,
  ANSWER_BLOCK,
  FOOTNOTE_NODE,
  COMPARISON_TABLE_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_CELL_NODE,
]);

/**
 * Checks whether `state.selection` sits inside a blocked or walled container (such as a partial
 * text or cell selection inside a blocked Analysis `table`, a walled `comparisonRow` or
 * `comparisonCell`, a walled `footnote`, or a dropped/unknown container) (#4059).
 *
 * Returns `null` when no ancestor container is blocked; returns `""` when the enclosing container
 * is dropped outright; returns the withheld Folder label when the enclosing container is walled.
 */
export function blockedSelectionLabel(state: EditorState, ctx: SanitizeContext): string | null {
  const { gate, libraryLoaded, language, walledFolderNames, documents } = ctx;
  if (gate.seesAllDocuments && libraryLoaded) return null;
  const { selection } = state;
  if (selection.empty) return null;

  const t: Translate = (key, params) => translate(language, key, params);
  const validWithheldLabels = new Set<string>(
    libraryLoaded
      ? [...(walledFolderNames ?? [])].map((folder) => withheldDocumentLabel(folder, t))
      : [],
  );

  const ancestors: ProseMirrorNode[] = [];
  if (selection instanceof CellSelection) {
    const table = selection.$anchorCell.node(-1);
    if (table) ancestors.push(table);
  } else {
    const sharedDepth = selection.$from.sharedDepth(selection.$to.pos);
    for (let depth = sharedDepth; depth >= 1; depth--) {
      ancestors.push(selection.$from.node(depth));
    }
  }

  for (const ancestor of ancestors) {
    const name = ancestor.type.name;
    if (!ALLOWED_CONTAINER_NODES.has(name)) {
      return "";
    }
    if (name === "table") {
      const binding = readTableBinding(ancestor.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
      if (binding !== null) {
        const resolved = resolveRunsForBlocks([ancestor.toJSON() as NodeJSON], [], false, ctx);
        if (!libraryLoaded || resolved.blockedRunIds.has(binding.id)) {
          const folders = new Set<string>();
          if (libraryLoaded)
            collectRunBlockedFolders(resolved.runsById.get(binding.id), gate, folders);
          return formatWithheldLabels(folders, t);
        }
      }
    }
    if (name === COMPARISON_ROW_NODE) {
      const rowWall = comparisonRowWall(
        ancestor,
        gate,
        libraryLoaded,
        documents,
        validWithheldLabels,
        t,
      );
      if (rowWall.walled) return rowWall.label;
    }
    if (name === FOOTNOTE_NODE) {
      const wall = inspectFootnoteWall(ancestor, gate, libraryLoaded, validWithheldLabels, t);
      if (wall.walled) {
        return wall.labels.size > 0
          ? [...wall.labels].join(t("export.parts.separator"))
          : withheldDocumentLabel("", t);
      }
    }
  }

  // Standalone comparisonCell ancestor without an enclosing open comparisonRow fails closed.
  if (
    ancestors.some((each) => each.type.name === COMPARISON_CELL_NODE) &&
    !ancestors.some((each) => each.type.name === COMPARISON_ROW_NODE)
  ) {
    return withheldDocumentLabel("", t);
  }
  return null;
}

interface SanitizedFragmentResult {
  fragment: Fragment;
  replacedStartDepth: number | null;
  replacedEndDepth: number | null;
}

function sanitizeFragmentWithRuns(
  fragment: Fragment,
  ctx: SanitizeContext,
  resolved: ResolvedRuns,
  sliceOpen: { start: number; end: number } = { start: 0, end: 0 },
): SanitizedFragmentResult {
  const { schema, gate, libraryLoaded, language, walledFolderNames, documents } = ctx;
  const { runsById, blockedRunIds } = resolved;
  const unrestricted = gate.seesAllDocuments && libraryLoaded;
  // No-wall copy must equal `main` byte-for-byte (#4059).
  if (unrestricted) {
    return { fragment, replacedStartDepth: null, replacedEndDepth: null };
  }

  const sourceFootnotes = resolveSourceFootnotes(ctx);
  let replacedStartDepth: number | null = null;
  let replacedEndDepth: number | null = null;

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

  const comparisonTableHasWalledContent = (table: ProseMirrorNode): boolean => {
    if (!libraryLoaded) return true;
    let walled = false;
    table.descendants((child) => {
      if (walled) return false;
      const childName = child.type.name;
      if (childName === COMPARISON_ROW_NODE) {
        if (
          comparisonRowWall(child, gate, libraryLoaded, documents, validWithheldLabels, t).walled
        ) {
          walled = true;
          return false;
        }
      } else if (childName === CITATION_NODE) {
        const gated = gateCitation(child.attrs as Partial<CitationAttributes>, gate);
        if (gated.ownBlocked || citationHasWalledVerdictRef(child.attrs, gate)) {
          walled = true;
          return false;
        }
      } else if (childName === CALCULATED_FIGURE_NODE) {
        const attrs = readCalculatedFigureAttributes(child.attrs);
        if (!attrs || isFigureWallBlocked(attrs, runsById, gate, libraryLoaded)) {
          walled = true;
          return false;
        }
      } else if (childName === DOCUMENT_CHIP_NODE) {
        const docId = typeof child.attrs.documentId === "string" ? child.attrs.documentId : "";
        if (!resolveLiveOpenDocument(docId, null, documents, gate, libraryLoaded)) {
          walled = true;
          return false;
        }
      } else if (DROPPED_UNDER_WALL_NODES.has(childName)) {
        walled = true;
        return false;
      }
      return true;
    });
    return walled;
  };

  const sanitizeMarks = (marks: readonly Mark[]): readonly Mark[] => sanitizeMarksUnderWall(marks);

  type ComparisonRowState = "open" | "walled" | null;
  type EdgePos = { atStart: boolean; atEnd: boolean; depth: number };

  const sanitizeChildren = (
    content: Fragment,
    rowState: ComparisonRowState,
    validQuestionIds: ReadonlySet<string> | null,
    edge: EdgePos,
  ): Fragment =>
    Fragment.fromArray(
      content.content.flatMap((child, index) =>
        sanitizeNode(child, rowState, validQuestionIds, {
          atStart: edge.atStart && index === 0,
          atEnd: edge.atEnd && index === content.content.length - 1,
          depth: edge.depth + 1,
        }),
      ),
    );

  const sanitizeNode = (
    node: ProseMirrorNode,
    rowState: ComparisonRowState,
    validQuestionIds: ReadonlySet<string> | null,
    edge: EdgePos,
  ): ProseMirrorNode[] => {
    const name = node.type.name;
    const marks = sanitizeMarks(node.marks);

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
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
      return [node.type.create(cleanAttrs, children, marks)];
    }

    if (name === FOOTNOTE_NODE) {
      // Judge a footnote by its full node in `sourceDoc` AND the sliced node itself, so a
      // selection crossing from open prose into a footnote whose walled Citation lies past the
      // selection's end (or a duplicate-id / un-ided sliced footnote) is still withheld. Strip
      // `source` and `endnote` too so `noteCopies.transformCopied` never re-tags copied footnotes
      // (#4059).
      const rawId = node.attrs[BLOCK_ID_ATTRIBUTE];
      const candidates: ProseMirrorNode[] = [node];
      if (typeof rawId === "string" && rawId !== "") {
        const matched = sourceFootnotes.byId.get(rawId);
        if (matched) candidates.push(...matched);
      }
      if (edge.atStart && sourceFootnotes.startEdge) candidates.push(sourceFootnotes.startEdge);
      if (edge.atEnd && sourceFootnotes.endEdge) candidates.push(sourceFootnotes.endEdge);
      const slicedStart = edge.atStart && sliceOpen.start >= edge.depth;
      const slicedEnd = edge.atEnd && sliceOpen.end >= edge.depth;
      let walled = false;
      if ((slicedStart || slicedEnd) && candidates.length === 1) {
        if (!ctx.sourceDoc) {
          walled = true;
        } else {
          const text = node.textContent;
          const matching = sourceFootnotes.all.filter((full) => {
            if (text === "") return true;
            if (slicedStart && slicedEnd) return full.textContent.includes(text);
            if (slicedEnd) return full.textContent.startsWith(text);
            return full.textContent.endsWith(text);
          });
          if (matching.length === 0) walled = true;
          else candidates.push(...matching);
        }
      }
      const labels = new Set<string>();
      for (const candidate of candidates) {
        const inspected = inspectFootnoteWall(
          candidate,
          gate,
          libraryLoaded,
          validWithheldLabels,
          t,
        );
        if (inspected.walled) {
          walled = true;
          for (const label of inspected.labels) labels.add(label);
        }
      }
      if (walled) {
        if (edge.atStart) {
          replacedStartDepth =
            replacedStartDepth === null ? edge.depth : Math.min(replacedStartDepth, edge.depth);
        }
        if (edge.atEnd) {
          replacedEndDepth =
            replacedEndDepth === null ? edge.depth : Math.min(replacedEndDepth, edge.depth);
        }
        const labelText =
          labels.size > 0
            ? [...labels].join(t("export.parts.separator"))
            : withheldDocumentLabel("", t);
        return [node.type.create({}, [schema.text(`[${labelText}]`)], marks)];
      }
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
      return [node.type.create({}, children, marks)];
    }

    if (name === CITATION_NODE) {
      const rawDocId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
      const rawDocName = typeof node.attrs.documentName === "string" ? node.attrs.documentName : "";
      const rawHash = typeof node.attrs.contentHash === "string" ? node.attrs.contentHash : null;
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
      const liveOpenDoc = resolveLiveOpenDocument(
        rawDocId,
        rawHash,
        documents,
        gate,
        libraryLoaded,
      );
      if (!libraryLoaded || gated.ownBlocked || liveOpenDoc === null) {
        const label = withheldDocumentLabel(libraryLoaded ? (gated.own.walledFolder ?? "") : "", t);
        return [node.type.create({ ...walledBaseAttrs, documentName: label }, node.content, marks)];
      }
      // Even on an open Citation under a wall, drop every free-text / check-detail attribute
      // (`quote`, `yourNoteAt`, `checkReason`, `verdict`, `verdictDocuments`, `unsure`,
      // `quotedWords`, `keptOver`, `passageId`, `contentHash`, `id`, `proposal`, and free-text
      // location fields). When any check field cross-references a walled Document, also clear the
      // check verdict badge state (#4059).
      const crossWalled = citationHasWalledVerdictRef(node.attrs, gate);
      const openAttrs = {
        documentId: liveOpenDoc.id,
        documentName: liveOpenDoc.name,
        pageFrom: positiveIntOrNull(node.attrs.pageFrom),
        pageTo: positiveIntOrNull(node.attrs.pageTo),
        location: safeNumericLocation(node.attrs.location),
        check: crossWalled ? "checking" : safeCheck,
        ...(!crossWalled && node.attrs.pageChecked === true && { pageChecked: true }),
        ...(!crossWalled && node.attrs.foundByCheck === true && { foundByCheck: true }),
        id: undefined,
      };
      return [node.type.create(openAttrs, node.content, marks)];
    }

    if (name === QUESTION_BLOCK) {
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
      return [node.type.create({}, children, marks)];
    }

    if (name === ANSWER_BLOCK) {
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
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
      // A text figure showing a walled workbook's cell text (or an unverified/malformed figure)
      // must never leak cell words as plain prose on copy or drag (#4059).
      const attrs = readCalculatedFigureAttributes(node.attrs);
      if (!attrs) return [];
      if (
        isWorkbookTextFigure(attrs.figure) &&
        isFigureWallBlocked(attrs, runsById, gate, libraryLoaded)
      ) {
        const folders = new Set<string>();
        if (libraryLoaded) {
          collectFigureBlockedFolders(attrs.figure, attrs.analysisId, runsById, gate, folders);
        }
        return [schema.text(formatWithheldLabels(folders, t), marks)];
      }
      return attrs.figure.shown !== "" ? [schema.text(attrs.figure.shown, marks)] : [];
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
      // Non-blocked charts under a wall still carry non-User-authored free-text (`title`, axis /
      // series / row labels, embedded citations/figures, `source`): drop by default (#4059).
      return [];
    }

    if (name === "table") {
      const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
      if (binding !== null && (!libraryLoaded || blockedRunIds.has(binding.id))) {
        // Blocked Analysis table: withhold the entire container, children included (#4059).
        const paragraph = schema.nodes.paragraph;
        if (!paragraph) return [];
        const folders = new Set<string>();
        if (libraryLoaded) collectRunBlockedFolders(runsById.get(binding.id), gate, folders);
        return [paragraph.create(null, schema.text(formatWithheldLabels(folders, t)))];
      }
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
      return [
        node.type.create(
          {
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
      // Never leak run IDs or result names under a wall; blocked captions were dropped above.
      return [];
    }

    if (name === COMPARISON_TABLE_NODE) {
      const anyWalled = comparisonTableHasWalledContent(node);
      if (anyWalled) {
        const children = sanitizeChildren(node.content, null, null, edge);
        return [node.type.create({}, children, marks)];
      }
      // Open comparison table while Library is loaded: keep explicit User-authored fields and
      // preserve question-to-cell mapping (`questionId`) on its open rows and cells (#4059).
      const questions = sanitizeComparisonQuestions(node.attrs.questions);
      const tableQuestionIds = questions ? new Set(questions.map((each) => each.id)) : null;
      const children = sanitizeChildren(node.content, "open", tableQuestionIds, edge);
      return [
        node.type.create(
          {
            title: typeof node.attrs.title === "string" ? node.attrs.title : null,
            questions,
            instruction: typeof node.attrs.instruction === "string" ? node.attrs.instruction : null,
          },
          children,
          marks,
        ),
      ];
    }

    if (name === COMPARISON_ROW_NODE) {
      const rowWall = comparisonRowWall(
        node,
        gate,
        libraryLoaded,
        documents,
        validWithheldLabels,
        t,
      );
      if (rowWall.walled || rowWall.openDoc === null) {
        const children = sanitizeChildren(node.content, "walled", null, edge);
        return [
          node.type.create({ documentId: null, documentName: rowWall.label }, children, marks),
        ];
      }
      return [
        node.type.create(
          { documentId: rowWall.openDoc.id, documentName: rowWall.openDoc.name },
          sanitizeChildren(node.content, "open", validQuestionIds, edge),
          marks,
        ),
      ];
    }

    if (name === COMPARISON_CELL_NODE) {
      // Keep structural cell state and verified `questionId` on open cells so pasted open tables
      // keep their question-to-cell mapping (`mindText.ts`), while dropping free-text/system fields
      // (`message`, `resetsAt`, `fillId`) and any unmapped `questionId` (#4059).
      const safeStatus =
        typeof node.attrs.status === "string" && KNOWN_CELL_STATUSES.has(node.attrs.status)
          ? node.attrs.status
          : null;
      const safeProblem =
        typeof node.attrs.problem === "string" && KNOWN_CELL_PROBLEMS.has(node.attrs.problem)
          ? node.attrs.problem
          : null;
      const safeEdited =
        node.attrs.edited === true || node.attrs.edited === "true"
          ? true
          : node.attrs.edited === false || node.attrs.edited === "false"
            ? false
            : null;
      const rawQuestionId =
        typeof node.attrs.questionId === "string" ? node.attrs.questionId : null;
      const safeQuestionId =
        rowState === "open" && rawQuestionId !== null && validQuestionIds?.has(rawQuestionId)
          ? rawQuestionId
          : null;
      const cleanCellAttrs = {
        ...(safeQuestionId !== null && { questionId: safeQuestionId }),
        ...(safeStatus !== null && { status: safeStatus }),
        ...(safeEdited !== null && { edited: safeEdited }),
        ...(safeProblem !== null && { problem: safeProblem }),
      };
      if (rowState === "open") {
        return [
          node.type.create(
            cleanCellAttrs,
            sanitizeChildren(node.content, "open", validQuestionIds, edge),
            marks,
          ),
        ];
      }
      const emptyParagraph = schema.nodes.paragraph?.create();
      return [node.type.create(cleanCellAttrs, emptyParagraph ? [emptyParagraph] : [], marks)];
    }

    if (name === DOCUMENT_CHIP_NODE) {
      const documentId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
      const outcome = documentId ? gate.checkId(documentId) : null;
      const openDoc =
        documentId !== ""
          ? resolveLiveOpenDocument(documentId, null, documents, gate, libraryLoaded)
          : null;
      if (!libraryLoaded || outcome === null || isWallBlocked(outcome) || openDoc === null) {
        const label = withheldDocumentLabel(libraryLoaded ? (outcome?.walledFolder ?? "") : "", t);
        return [schema.text(label, marks)];
      }
      return [
        node.type.create({ documentId: openDoc.id, name: openDoc.name }, node.content, marks),
      ];
    }

    // Default deny: any node type the sanitizer does not know is dropped, never flattened (#4059).
    return [];
  };

  return {
    fragment: sanitizeChildren(fragment, null, null, { atStart: true, atEnd: true, depth: 0 }),
    replacedStartDepth,
    replacedEndDepth,
  };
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
  if (ctx.gate.seesAllDocuments && ctx.libraryLoaded) return fragment;
  const resolved = resolveRuns(fragment, ctx);
  return sanitizeFragmentWithRuns(fragment, ctx, resolved).fragment;
}

export function sanitizeCopiedSlice(slice: Slice, ctx: SanitizeContext): Slice {
  if (ctx.gate.seesAllDocuments && ctx.libraryLoaded) return slice;
  const resolved = resolveRuns(slice.content, ctx);
  const {
    fragment: content,
    replacedStartDepth,
    replacedEndDepth,
  } = sanitizeFragmentWithRuns(slice.content, ctx, resolved, {
    start: slice.openStart,
    end: slice.openEnd,
  });
  let openStart = Math.min(slice.openStart, maxEdgeDepth(content, "start"));
  let openEnd = Math.min(slice.openEnd, maxEdgeDepth(content, "end"));
  if (replacedStartDepth !== null) openStart = Math.min(openStart, replacedStartDepth - 1);
  if (replacedEndDepth !== null) openEnd = Math.min(openEnd, replacedEndDepth - 1);
  return new Slice(content, openStart, openEnd);
}
