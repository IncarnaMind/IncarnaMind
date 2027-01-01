/**
 * Single sanitizer for everything copied or dragged out of a Note (#4059).
 *
 * Scope rule: words drawn from walled Passages by app machinery are withheld; the Note's own open
 * content (body, Answer prose, math, User-typed Comparison fields, User-typed links, open
 * footnotes, open Citations, open figures, open Charts, open Analysis tables) serializes
 * byte-identically to `main` even when an unrelated kept-inside Folder wall is active.
 *
 * When any kept-inside Folder wall is active (or Library state has not loaded yet):
 * - Default deny applies to anything drawn from a walled Passage, cross-referenced to a walled
 *   Document, malformed, unknown/future, or unproven when Library state has not loaded yet.
 * - Unknown / future node and mark types are dropped (`[]`), never flattened to rendered text.
 * - Blocked or walled containers (blocked Analysis `table`s, walled `comparisonRow`s and
 *   `comparisonCell`s, walled `footnote`s judged against their full node in `sourceDoc`, and
 *   unknown containers) are withheld whole, children included — for both whole and partial
 *   selections.
 * - Mixed `comparisonTable`s keep User-typed `title`, `instruction`, and `questions` and keep
 *   open rows and their cells whole; only walled rows lose their Document name and cells.
 * - Walled `calculatedFigure` nodes withhold walled workbook text figures with the Folder label
 *   (and drop malformed figures) and flatten walled numeric figures to their visible `shown` text
 *   with metadata stripped; same-Note copy/paste restores originals from in-memory state.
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
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  COMPARISON_CELL_NODE,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  type ComparisonQuestion,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  IMAGE_NODE,
  MISSING_NUMBER_NODE,
  NOTE_TAB_NODE,
  PAGE_BREAK_NODE,
  PICTURE_NODE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  QUESTION_BLOCK,
  type RetainedFigureAnalysis,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TABLE_OF_CONTENTS_NODE,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
} from "../../../core/api";
import {
  canShowPassage,
  gateCitation,
  isWallBlocked,
  type WallGate,
} from "../../../core/checkRecord/wallGate";
import { withheldDocumentLabel } from "../../../core/checkRecord/withheldLabel";
import type { Language } from "../../../core/language";
import type { NodeJSON } from "../../../shared/blockJson";
import {
  isWorkbookTextFigure,
  readCalculatedFigureAttributes,
} from "../../../shared/calculatedFigures";
import { type ChartAttributes, listedRows, readChart } from "../../../shared/charts";
import { chartHasBlockedValue, hasAnalysisValue } from "../../../shared/chartWall";
import { liveDocumentOf } from "../../../shared/citations";
import { boundTablesIn, calculatedFiguresIn, readTableBinding } from "../../../shared/figureRuns";
import { translate } from "../../../shared/i18n";
import { parseLocation, type Translate } from "../../../shared/locations";
import type { SourceDocument } from "../../../shared/sources";
import { checksInWithheldSentences, copiedCheckKey } from "./copiedCheckWall";

/**
 * Known Note prose, layout, math, and User/Word-imported nodes that never originate from a walled
 * Library Passage and therefore keep their exact attributes under an unrelated wall (#4059).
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
  NOTE_TAB_NODE,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
  IMAGE_NODE,
  PICTURE_NODE,
]);

/** Known formatting, link, comment, and proposal marks that never carry walled Passage text (#4059). */
const OPEN_CLIPBOARD_MARKS: ReadonlySet<string> = new Set([
  "bold",
  "italic",
  "strike",
  "underline",
  "highlight",
  "code",
  "link",
  SUPERSCRIPT_MARK,
  SUBSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  GENERATED_MARK,
  WORD_TAB_MARK,
  WORD_RUN_MARK,
  "citationGlue",
  COMMENT_MARK,
  PROPOSAL_INSERT_MARK,
  PROPOSAL_DELETE_MARK,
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

function positiveIntOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

/** Keeps only numeric/structural Location fields on cross-walled Citations. */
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

const objectOf = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * The quotes a verdict stands on beyond the one it shows, on a mark and on the verdict it keeps
 * while a scan's unsure quote holds it back (#4346).
 */
const verdictCites = (rec: Record<string, unknown>): unknown[] => [
  objectOf(rec.unsupported)?.quoted,
  ...listOf(objectOf(objectOf(rec.calculation)?.figure)?.inputs).map(
    (input) => objectOf(input)?.citation,
  ),
  ...listOf(objectOf(rec.correction)?.choices).map((choice) => objectOf(choice)?.evidence),
  ...listOf(rec.found),
  ...listOf(rec.scanQuotes),
];

/** Whether a `CLAIM_CHECK_MARK` holds a `kept-inside` reason on itself or any part (whose `detail` names the Folder). */
function hasKeptInsideCheckReason(raw: unknown): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  if (rec.reason === "kept-inside") return true;
  return (
    Array.isArray(rec.parts) &&
    rec.parts.some(
      (part) =>
        part &&
        typeof part === "object" &&
        (part as Record<string, unknown>).reason === "kept-inside",
    )
  );
}

/** Drops any `CLAIM_CHECK_MARK` or node `claimCheck` carrying a `kept-inside` reason even when no wall is active today. */
function stripKeptInsideCheckMarks(fragment: Fragment): Fragment {
  let changed = false;
  const out: ProseMirrorNode[] = [];
  for (let i = 0; i < fragment.content.length; i++) {
    const child = fragment.content[i];
    if (!child) continue;
    const marks = child.marks.filter(
      (mark) => !(mark.type.name === CLAIM_CHECK_MARK && hasKeptInsideCheckReason(mark.attrs)),
    );
    const dropCheck = hasKeptInsideCheckReason(child.attrs.claimCheck);
    const nextContent = child.isLeaf ? child.content : stripKeptInsideCheckMarks(child.content);
    if (marks.length === child.marks.length && !dropCheck && nextContent === child.content) {
      out.push(child);
      continue;
    }
    changed = true;
    const attrs = dropCheck ? { ...child.attrs, claimCheck: null } : child.attrs;
    out.push(child.isText ? child.mark(marks) : child.type.create(attrs, nextContent, marks));
  }
  return changed ? Fragment.fromArray(out) : fragment;
}

/** Whether a `claimCheck` mark or node attribute touches any walled Document (or is unproven). */
function isClaimCheckWalled(raw: unknown, gate: WallGate, libraryLoaded: boolean): boolean {
  if (!libraryLoaded) return true;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return true;
  if (hasKeptInsideCheckReason(raw)) return true;
  const rec = raw as Record<string, unknown>;
  const versions = Array.isArray(rec.versions) ? rec.versions : [];
  if (versions.length === 0) return true;
  const blockedId = (id: unknown): boolean =>
    typeof id === "string" && id !== "" && isWallBlocked(gate.checkId(id));
  if (blockedId(rec.detailDocumentId)) return true;
  const blockedCite = (value: unknown): boolean => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    return citationBlockedOrCrossWalled(value as Partial<CitationAttributes>, gate);
  };
  for (const version of versions) {
    if (!version || typeof version !== "object" || Array.isArray(version)) return true;
    const docId = (version as Record<string, unknown>).documentId;
    if (typeof docId !== "string" || docId === "" || blockedId(docId)) return true;
  }
  if (Array.isArray(rec.readBeyondEvidence) && rec.readBeyondEvidence.some(blockedId)) return true;
  if (blockedCite(rec.evidence)) return true;
  if (Array.isArray(rec.parts)) {
    for (const part of rec.parts) {
      if (!part || typeof part !== "object") continue;
      const partRec = part as Record<string, unknown>;
      if (partRec.reason === "kept-inside" || blockedId(partRec.detailDocumentId)) return true;
      const evidence = partRec.evidence;
      if (Array.isArray(evidence) ? evidence.some(blockedCite) : blockedCite(evidence)) return true;
    }
  }
  const given = objectOf(rec.given);
  if ([...verdictCites(rec), ...(given ? verdictCites(given) : [])].some(blockedCite)) return true;
  if (Array.isArray(rec.figures)) {
    for (const finding of rec.figures) {
      if (!finding || typeof finding !== "object") continue;
      const f = finding as Record<string, unknown>;
      if (blockedCite(f.source)) return true;
      if (f.sourceInput && typeof f.sourceInput === "object") {
        if (blockedCite((f.sourceInput as Record<string, unknown>).citation)) return true;
      }
    }
  }
  if (Array.isArray(rec.recordCites)) {
    for (const cite of rec.recordCites) {
      if (!cite || typeof cite !== "object") continue;
      const c = cite as Record<string, unknown>;
      if (blockedId(c.documentId)) return true;
      if (Array.isArray(c.candidates)) {
        for (const candidate of c.candidates) {
          if (
            candidate &&
            typeof candidate === "object" &&
            blockedId((candidate as Record<string, unknown>).id)
          ) {
            return true;
          }
        }
      }
    }
  }
  if (
    Array.isArray(rec.otherwise) &&
    rec.otherwise.some(
      (item) =>
        item && typeof item === "object" && blockedCite((item as Record<string, unknown>).citation),
    )
  ) {
    return true;
  }
  if (Array.isArray(rec.replaced) && rec.replaced.some(blockedCite)) return true;
  return false;
}

function sanitizeMarksUnderWall(
  marks: readonly Mark[],
  gate: WallGate,
  libraryLoaded: boolean,
): readonly Mark[] {
  if (marks.length === 0) return marks;
  let changed = false;
  const kept: Mark[] = [];
  for (const mark of marks) {
    const name = mark.type.name;
    if (OPEN_CLIPBOARD_MARKS.has(name)) {
      kept.push(mark);
      continue;
    }
    if (name === CLAIM_CHECK_MARK && !isClaimCheckWalled(mark.attrs, gate, libraryLoaded)) {
      kept.push(mark);
      continue;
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
  walledFolderIds?: ReadonlySet<string>;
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

function chartDataNamesWalled(value: unknown, gate: WallGate): boolean {
  if (value === null || value === undefined || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => chartDataNamesWalled(item, gate));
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
    if (gateCitation(cite, gate).ownBlocked || citationHasWalledVerdictRef(cite, gate)) return true;
  }
  return Object.values(record).some((child) => chartDataNamesWalled(child, gate));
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
  if (chartDataNamesWalled(rawData, gate)) return true;
  return chartHasBlockedValue(
    chart,
    (cite) => gateCitation(cite, gate).ownBlocked || citationHasWalledVerdictRef(cite, gate),
    (figure) => isFigureWallBlocked(figure, runsById, gate, libraryLoaded),
  );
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

export function comparisonRowWall(
  row: ProseMirrorNode,
  gate: WallGate,
  libraryLoaded: boolean,
  documents: readonly SourceDocument[] | null | undefined,
  t: Translate,
): { walled: boolean; label: string; openDoc: { id: string; name: string } | null } {
  const documentId = typeof row.attrs.documentId === "string" ? row.attrs.documentId : "";
  const outcome = documentId ? gate.checkId(documentId) : null;
  const openDoc =
    documentId !== ""
      ? resolveLiveOpenDocument(documentId, null, documents, gate, libraryLoaded)
      : null;
  if (!libraryLoaded || outcome === null || isWallBlocked(outcome) || openDoc === null) {
    return {
      walled: true,
      label: withheldDocumentLabel(t),
      openDoc: null,
    };
  }
  return { walled: false, label: openDoc.name, openDoc };
}

export function isFootnoteWalled(
  footnote: ProseMirrorNode,
  gate: WallGate,
  libraryLoaded: boolean,
): boolean {
  if (!libraryLoaded) return true;
  let walled = false;
  footnote.descendants((child) => {
    const childName = child.type.name;
    if (childName === "text" || childName === "hardBreak" || childName === WORD_ATOM_NODE) {
      return true;
    }
    walled =
      walled ||
      childName !== CITATION_NODE ||
      gateCitation(child.attrs as Partial<CitationAttributes>, gate).ownBlocked ||
      citationHasWalledVerdictRef(child.attrs, gate);
    return true;
  });
  return walled;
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
  NOTE_TAB_NODE,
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
  const { gate, libraryLoaded, language, documents } = ctx;
  if (gate.seesAllDocuments && libraryLoaded) return null;
  const { selection } = state;
  if (selection.empty) return null;

  const t: Translate = (key, params) => translate(language, key, params);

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
          return withheldDocumentLabel(t);
        }
      }
    }
    if (name === COMPARISON_ROW_NODE) {
      const rowWall = comparisonRowWall(ancestor, gate, libraryLoaded, documents, t);
      if (rowWall.walled) return rowWall.label;
    }
    if (name === FOOTNOTE_NODE) {
      if (isFootnoteWalled(ancestor, gate, libraryLoaded)) return withheldDocumentLabel(t);
    }
  }

  // Standalone comparisonCell ancestor without an enclosing open comparisonRow fails closed.
  if (
    ancestors.some((each) => each.type.name === COMPARISON_CELL_NODE) &&
    !ancestors.some((each) => each.type.name === COMPARISON_ROW_NODE)
  ) {
    return withheldDocumentLabel(t);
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
  const { schema, gate, libraryLoaded, language, documents } = ctx;
  const { runsById, blockedRunIds } = resolved;
  const unrestricted = gate.seesAllDocuments && libraryLoaded;
  // No-wall copy must equal `main` byte-for-byte (#4059), except marks carrying a historical
  // `kept-inside` reason whose `detail` names a Folder.
  if (unrestricted) {
    return {
      fragment: stripKeptInsideCheckMarks(fragment),
      replacedStartDepth: null,
      replacedEndDepth: null,
    };
  }

  const sourceFootnotes = resolveSourceFootnotes(ctx);
  const sourceResolved = ctx.sourceDoc ? resolveRuns(ctx.sourceDoc.content, ctx) : resolved;
  const sourceRuns = sourceResolved.runsById;
  const sourceBlockedRunIds = sourceResolved.blockedRunIds;
  const withheldChecks = ctx.sourceDoc
    ? checksInWithheldSentences(ctx.sourceDoc, (node) => {
        if (node.type.name === CALCULATED_FIGURE_NODE) {
          const attrs = readCalculatedFigureAttributes(node.attrs);
          return !attrs || isFigureWallBlocked(attrs, sourceRuns, gate, libraryLoaded);
        }
        if (node.type.name === DOCUMENT_CHIP_NODE || node.type.name === CITATION_NODE) {
          const id = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
          const hash =
            node.type.name === CITATION_NODE && typeof node.attrs.contentHash === "string"
              ? node.attrs.contentHash
              : null;
          return (
            !resolveLiveOpenDocument(id, hash, documents, gate, libraryLoaded) ||
            (node.type.name === CITATION_NODE && citationHasWalledVerdictRef(node.attrs, gate))
          );
        }
        return false;
      })
    : new Set<string>();
  let replacedStartDepth: number | null = null;
  let replacedEndDepth: number | null = null;

  const t: Translate = (key, params) => translate(language, key, params);
  const tableBlockIds = new Set<unknown>();
  const sourceTableBlockIds = new Set<unknown>();
  const blockedTableBlockIds = new Set<unknown>();
  fragment.descendants((node) => {
    if (node.type.name === "table" && node.attrs[BLOCK_ID_ATTRIBUTE]) {
      tableBlockIds.add(node.attrs[BLOCK_ID_ATTRIBUTE]);
    }
    return true;
  });
  (ctx.sourceDoc ?? fragment).descendants((node) => {
    if (node.type.name === "table" && node.attrs[BLOCK_ID_ATTRIBUTE]) {
      const id = node.attrs[BLOCK_ID_ATTRIBUTE];
      sourceTableBlockIds.add(id);
      const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
      if (binding !== null && (!libraryLoaded || sourceBlockedRunIds.has(binding.id))) {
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

  const questionHasWalledScope = (question: ProseMirrorNode): boolean => {
    if (!libraryLoaded) return true;
    const scopeFolders = Array.isArray(question.attrs.scopeFolderIds)
      ? question.attrs.scopeFolderIds
      : [];
    if (
      ctx.walledFolderIds &&
      scopeFolders.some((id) => typeof id === "string" && ctx.walledFolderIds?.has(id))
    ) {
      return true;
    }
    const scopeDocs = Array.isArray(question.attrs.scopeDocumentIds)
      ? question.attrs.scopeDocumentIds
      : [];
    if (
      scopeDocs.some((id) => typeof id === "string" && id !== "" && isWallBlocked(gate.checkId(id)))
    ) {
      return true;
    }
    return false;
  };

  const answerHasWalledMetadata = (answer: ProseMirrorNode): boolean => {
    if (!libraryLoaded) return true;
    if (
      answer.attrs.errorMessage !== null &&
      answer.attrs.errorMessage !== undefined &&
      answer.attrs.errorMessage !== ""
    ) {
      return true;
    }
    if (answer.attrs.citationSupport !== null && answer.attrs.citationSupport !== undefined) {
      return true;
    }
    if (answer.attrs.toolCalls !== null && answer.attrs.toolCalls !== undefined) {
      return true;
    }
    let walled = false;
    answer.descendants((child) => {
      if (walled) return false;
      const childName = child.type.name;
      if (childName === CITATION_NODE) {
        const gated = gateCitation(child.attrs as Partial<CitationAttributes>, gate);
        if (gated.ownBlocked || citationHasWalledVerdictRef(child.attrs, gate)) walled = true;
      } else if (childName === CALCULATED_FIGURE_NODE) {
        const attrs = readCalculatedFigureAttributes(child.attrs);
        if (!attrs || isFigureWallBlocked(attrs, runsById, gate, libraryLoaded)) walled = true;
      } else if (childName === DOCUMENT_CHIP_NODE) {
        const docId = typeof child.attrs.documentId === "string" ? child.attrs.documentId : "";
        if (!resolveLiveOpenDocument(docId, null, documents, gate, libraryLoaded)) walled = true;
      }
      return !walled;
    });
    return walled;
  };

  const sanitizeMarks = (marks: readonly Mark[]): readonly Mark[] => {
    const safe = sanitizeMarksUnderWall(marks, gate, libraryLoaded);
    const filtered = safe.filter((mark) => {
      const key = copiedCheckKey(mark.attrs);
      return mark.type.name !== CLAIM_CHECK_MARK || key === null || !withheldChecks.has(key);
    });
    return filtered.length === safe.length ? safe : filtered;
  };

  const withoutWalledClaimCheck = (node: ProseMirrorNode) =>
    node.attrs.claimCheck !== null &&
    node.attrs.claimCheck !== undefined &&
    (isClaimCheckWalled(node.attrs.claimCheck, gate, libraryLoaded) ||
      withheldChecks.has(copiedCheckKey(node.attrs.claimCheck) ?? ""))
      ? { ...node.attrs, claimCheck: null }
      : node.attrs;

  type ComparisonRowState = "open" | "walled" | null;
  type EdgePos = { atStart: boolean; atEnd: boolean; depth: number };

  const sanitizeChildren = (
    content: Fragment,
    rowState: ComparisonRowState,
    validQuestionIds: ReadonlySet<string> | null,
    edge: EdgePos,
  ): Fragment => {
    let changed = false;
    const out: ProseMirrorNode[] = [];
    for (let index = 0; index < content.content.length; index++) {
      const child = content.content[index];
      if (!child) continue;
      const next = sanitizeNode(child, rowState, validQuestionIds, {
        atStart: edge.atStart && index === 0,
        atEnd: edge.atEnd && index === content.content.length - 1,
        depth: edge.depth + 1,
      });
      if (next.length !== 1 || next[0] !== child) changed = true;
      out.push(...next);
    }
    return changed ? Fragment.fromArray(out) : content;
  };

  const sanitizeNode = (
    node: ProseMirrorNode,
    rowState: ComparisonRowState,
    validQuestionIds: ReadonlySet<string> | null,
    edge: EdgePos,
  ): ProseMirrorNode[] => {
    const name = node.type.name;
    const marks = sanitizeMarks(node.marks);

    if (PLAIN_CLIPBOARD_NODES.has(name)) {
      if ((name === "paragraph" || name === "heading") && hasBlockedAnalysisMarker(node)) {
        return [];
      }
      if (node.isText) {
        return [marks === node.marks ? node : node.mark(marks)];
      }
      const attrs = withoutWalledClaimCheck(node);
      const attrsChanged = attrs !== node.attrs;
      if (node.isLeaf) {
        return [
          !attrsChanged && marks === node.marks ? node : node.type.create(attrs, null, marks),
        ];
      }
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
      if (!attrsChanged && children === node.content && marks === node.marks) {
        return [node];
      }
      return [node.type.create(attrs, children, marks)];
    }

    if (name === FOOTNOTE_NODE) {
      // Judge a footnote by its full node in `sourceDoc` AND the sliced node itself, so a
      // selection crossing from open prose into a footnote whose walled Citation lies past the
      // selection's end (or a duplicate-id / un-ided sliced footnote) is still withheld. An open
      // footnote (including a Word-imported footnote with no walled Citations) stays unmodified so
      // copy and cut match `main` (#4059).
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
      if (candidates.some((each) => isFootnoteWalled(each, gate, libraryLoaded))) walled = true;
      if (walled) {
        if (edge.atStart) {
          replacedStartDepth =
            replacedStartDepth === null ? edge.depth : Math.min(replacedStartDepth, edge.depth);
        }
        if (edge.atEnd) {
          replacedEndDepth =
            replacedEndDepth === null ? edge.depth : Math.min(replacedEndDepth, edge.depth);
        }
        return [node.type.create({}, [schema.text(`[${withheldDocumentLabel(t)}]`)], marks)];
      }
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
      if (children === node.content && marks === node.marks) return [node];
      return [node.type.create(node.attrs, children, marks)];
    }

    if (name === CITATION_NODE) {
      const rawDocId = typeof node.attrs.documentId === "string" ? node.attrs.documentId : "";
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
      const gated = gateCitation(node.attrs as Partial<CitationAttributes>, gate);
      const liveOpenDoc = resolveLiveOpenDocument(
        rawDocId,
        rawHash,
        documents,
        gate,
        libraryLoaded,
      );
      if (!libraryLoaded || gated.ownBlocked || liveOpenDoc === null) {
        const label = withheldDocumentLabel(t);
        return [node.type.create({ ...walledBaseAttrs, documentName: label }, node.content, marks)];
      }
      // Cross-walled check verdict on an open Citation: strip check/verdict details and free-text
      // location/quote fields while keeping the verified open Document identity (#4059).
      const crossWalled = citationHasWalledVerdictRef(node.attrs, gate);
      if (crossWalled) {
        const openAttrs = {
          documentId: liveOpenDoc.id,
          documentName: liveOpenDoc.name,
          pageFrom: positiveIntOrNull(node.attrs.pageFrom),
          pageTo: positiveIntOrNull(node.attrs.pageTo),
          location: safeNumericLocation(node.attrs.location),
          check: "checking",
          id: undefined,
        };
        return [node.type.create(openAttrs, node.content, marks)];
      }
      // Clean open Citation: serialize as on `main` (resolving live open Document name if stale).
      if (
        node.attrs.documentId === liveOpenDoc.id &&
        node.attrs.documentName === liveOpenDoc.name &&
        marks === node.marks
      ) {
        return [node];
      }
      return [
        node.type.create(
          { ...node.attrs, documentId: liveOpenDoc.id, documentName: liveOpenDoc.name },
          node.content,
          marks,
        ),
      ];
    }

    if (name === QUESTION_BLOCK) {
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
      if (questionHasWalledScope(node)) {
        return [node.type.create({}, children, marks)];
      }
      if (children === node.content && marks === node.marks) return [node];
      return [node.type.create(node.attrs, children, marks)];
    }

    if (name === ANSWER_BLOCK) {
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
      if (answerHasWalledMetadata(node)) {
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
      if (children === node.content && marks === node.marks) return [node];
      return [node.type.create(node.attrs, children, marks)];
    }

    if (name === CALCULATED_FIGURE_NODE) {
      // Walled workbook text figures (and malformed figures) are withheld; walled numeric figures
      // flatten to `shown` with metadata stripped; open figures stay as on `main` (#4059).
      const attrs = readCalculatedFigureAttributes(node.attrs);
      if (!attrs) return [];
      if (isFigureWallBlocked(attrs, runsById, gate, libraryLoaded)) {
        if (isWorkbookTextFigure(attrs.figure)) {
          return [schema.text(withheldDocumentLabel(t), marks)];
        }
        return attrs.figure.shown !== "" ? [schema.text(attrs.figure.shown, marks)] : [];
      }
      const nextAttrs = withoutWalledClaimCheck(node);
      if (nextAttrs === node.attrs && marks === node.marks) return [node];
      return [node.type.create(nextAttrs, node.content, marks)];
    }

    if (name === CHART_NODE) {
      const chart = readChart(node.attrs);
      const blocked = isChartWallBlocked(node.attrs.data, chart, runsById, gate, libraryLoaded);
      const sourceTableBlocked =
        chart.source.kind === "table" &&
        (chart.source.blockId !== null && blockedTableBlockIds.has(chart.source.blockId)
          ? true
          : (chart.source.blockId === null || !sourceTableBlockIds.has(chart.source.blockId)) &&
            hasAnalysisValue(chart));
      if (blocked || sourceTableBlocked) {
        if (
          chart.source.kind === "table" &&
          chart.source.blockId !== null &&
          tableBlockIds.has(chart.source.blockId)
        ) {
          return [];
        }
        const paragraph = schema.nodes.paragraph;
        if (!paragraph) return [];
        return [paragraph.create(null, schema.text(withheldDocumentLabel(t)))];
      }
      const nextAttrs = withoutWalledClaimCheck(node);
      if (nextAttrs === node.attrs && marks === node.marks) return [node];
      return [node.type.create(nextAttrs, node.content, marks)];
    }

    if (name === "table") {
      const binding = readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]);
      if (binding !== null && (!libraryLoaded || blockedRunIds.has(binding.id))) {
        // Blocked Analysis table: withhold the entire container, children included (#4059).
        const paragraph = schema.nodes.paragraph;
        if (!paragraph) return [];
        return [paragraph.create(null, schema.text(withheldDocumentLabel(t)))];
      }
      const children = sanitizeChildren(node.content, rowState, validQuestionIds, edge);
      if (children === node.content && marks === node.marks) return [node];
      return [node.type.create(node.attrs, children, marks)];
    }

    if (name === ANALYSIS_TABLE_NODE) {
      if (isAnalysisMarkerBlocked(node)) return [];
      if (marks === node.marks) return [node];
      return [node.type.create(node.attrs, node.content, marks)];
    }

    if (name === COMPARISON_TABLE_NODE) {
      if (!libraryLoaded) {
        const children = sanitizeChildren(node.content, null, null, edge);
        return [node.type.create({}, children, marks)];
      }
      // Keep User-typed `title`, `instruction`, and `questions` for both open and mixed tables so
      // open rows retain their `questionId` mappings on paste and Markdown export (#4059).
      const questions = sanitizeComparisonQuestions(node.attrs.questions);
      const tableQuestionIds = questions ? new Set(questions.map((each) => each.id)) : null;
      const children = sanitizeChildren(node.content, null, tableQuestionIds, edge);
      if (children === node.content && marks === node.marks) return [node];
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
      const rowWall = comparisonRowWall(node, gate, libraryLoaded, documents, t);
      if (rowWall.walled || rowWall.openDoc === null) {
        const children = sanitizeChildren(node.content, "walled", null, edge);
        return [
          node.type.create({ documentId: null, documentName: rowWall.label }, children, marks),
        ];
      }
      const children = sanitizeChildren(node.content, "open", validQuestionIds, edge);
      if (
        node.attrs.documentId === rowWall.openDoc.id &&
        node.attrs.documentName === rowWall.openDoc.name &&
        children === node.content &&
        marks === node.marks
      ) {
        return [node];
      }
      return [
        node.type.create(
          { ...node.attrs, documentId: rowWall.openDoc.id, documentName: rowWall.openDoc.name },
          children,
          marks,
        ),
      ];
    }

    if (name === COMPARISON_CELL_NODE) {
      if (rowState === "open") {
        const children = sanitizeChildren(node.content, "open", validQuestionIds, edge);
        const rawQuestionId =
          typeof node.attrs.questionId === "string" ? node.attrs.questionId : null;
        const keepQuestionId =
          rawQuestionId === null ||
          validQuestionIds === null ||
          validQuestionIds.has(rawQuestionId);
        if (keepQuestionId && children === node.content && marks === node.marks) {
          return [node];
        }
        return [
          node.type.create(
            keepQuestionId ? node.attrs : { ...node.attrs, questionId: null },
            children,
            marks,
          ),
        ];
      }
      // Walled row cell or standalone cell without an enclosing open row: empty content and strip
      // free-text/system fields (`questionId`, `message`, `resetsAt`, `fillId`) (#4059).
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
      const cleanCellAttrs = {
        ...(safeStatus !== null && { status: safeStatus }),
        ...(safeEdited !== null && { edited: safeEdited }),
        ...(safeProblem !== null && { problem: safeProblem }),
      };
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
        const label = withheldDocumentLabel(t);
        return [schema.text(label, marks)];
      }
      if (
        node.attrs.documentId === openDoc.id &&
        node.attrs.name === openDoc.name &&
        marks === node.marks
      ) {
        return [node];
      }
      return [
        node.type.create(
          { ...node.attrs, documentId: openDoc.id, name: openDoc.name },
          node.content,
          marks,
        ),
      ];
    }

    // Default deny: any node type the sanitizer does not know is dropped, never flattened (#4059).
    return [];
  };

  let initialRowState: ComparisonRowState = null;
  let initialQuestionIds: ReadonlySet<string> | null = null;
  if (ctx.sourceDoc && ctx.selection) {
    const { from, to } = ctx.selection;
    if (from >= 0 && to <= ctx.sourceDoc.content.size && from <= to) {
      const $from = ctx.sourceDoc.resolve(from);
      const sharedDepth = $from.sharedDepth(to);
      for (let depth = sharedDepth; depth >= 1; depth--) {
        const ancestor = $from.node(depth);
        if (ancestor.type.name === COMPARISON_ROW_NODE && initialRowState === null) {
          const rowWall = comparisonRowWall(ancestor, gate, libraryLoaded, documents, t);
          initialRowState = rowWall.walled || rowWall.openDoc === null ? "walled" : "open";
        } else if (ancestor.type.name === COMPARISON_TABLE_NODE && initialQuestionIds === null) {
          const questions = sanitizeComparisonQuestions(ancestor.attrs.questions);
          initialQuestionIds = questions ? new Set(questions.map((each) => each.id)) : null;
        }
      }
    }
  }

  return {
    fragment: sanitizeChildren(fragment, initialRowState, initialQuestionIds, {
      atStart: true,
      atEnd: true,
      depth: 0,
    }),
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
  if (ctx.gate.seesAllDocuments && ctx.libraryLoaded) return stripKeptInsideCheckMarks(fragment);
  const resolved = resolveRuns(fragment, ctx);
  return sanitizeFragmentWithRuns(fragment, ctx, resolved).fragment;
}

export function sanitizeCopiedSlice(slice: Slice, ctx: SanitizeContext): Slice {
  if (ctx.gate.seesAllDocuments && ctx.libraryLoaded) {
    const content = stripKeptInsideCheckMarks(slice.content);
    return content === slice.content ? slice : new Slice(content, slice.openStart, slice.openEnd);
  }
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
