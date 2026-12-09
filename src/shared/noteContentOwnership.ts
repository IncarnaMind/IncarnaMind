/**
 * Schema-level ownership classification for every mark and node attribute in a Note's ProseMirror /
 * Yjs document (`MIND_CONTENT_FIELD`):
 * - `"user"`: content or formatting a person can author or edit (including across windows).
 * - `"app"`: metadata IncarnaMind maintains automatically (Proposals, Check verdicts, AI-origin
 *   marks, Citation resolution state, block/citation UUIDs, streaming/fill status).
 *
 * Used by turn-fold comparison (`appliedTurnFold.ts`) so IncarnaMind's own writes between two
 * writes of one AI turn never break Undo folding, while any edit a person makes in another window
 * still does (#4272). Guarded exhaustively against the live Note schema in
 * `tests/renderer/noteSchemaOwnership.test.ts`.
 */
import {
  BLOCK_ID_ATTRIBUTE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  WORD_RUN_MARK,
  WORD_TAB_MARK,
} from "../core/api";
import { INLINE_CODE_MARK } from "./aiText";
import { keyedMarkOf } from "./markKeys";

export type SchemaOwnership = "user" | "app";

export const NOTE_MARK_OWNERSHIP: Readonly<Record<string, SchemaOwnership>> = {
  // User-editable marks
  bold: "user",
  italic: "user",
  strike: "user",
  underline: "user",
  [INLINE_CODE_MARK]: "user",
  link: "user",
  highlight: "user",
  [WORD_RUN_MARK]: "user",
  [WORD_TAB_MARK]: "user",
  [TEXT_COLOR_MARK]: "user",
  [TEXT_FONT_MARK]: "user",
  [TEXT_SIZE_MARK]: "user",
  [SUPERSCRIPT_MARK]: "user",
  [SUBSCRIPT_MARK]: "user",
  [COMMENT_MARK]: "user",
  // App-owned marks
  [GENERATED_MARK]: "app",
  [PROPOSAL_INSERT_MARK]: "app",
  [PROPOSAL_DELETE_MARK]: "app",
  [CLAIM_CHECK_MARK]: "app",
};

export const NOTE_GLOBAL_ATTR_OWNERSHIP: Readonly<Record<string, SchemaOwnership>> = {
  [BLOCK_ID_ATTRIBUTE]: "app",
  [PROPOSAL_ATTRIBUTE]: "app",
  [CLAIM_CHECK_MARK]: "app",
  includeInContext: "user",
  wordLook: "user",
  paragraphFormat: "user",
};

export const NOTE_NODE_ATTR_OWNERSHIP: Readonly<
  Record<string, Readonly<Record<string, SchemaOwnership>>>
> = {
  heading: { level: "user" },
  orderedList: {
    numbering: "user",
    startLevel: "user",
    continues: "user",
    start: "user",
    type: "user",
  },
  codeBlock: { language: "user" },
  blockMath: { latex: "user" },
  inlineMath: { latex: "user" },
  taskItem: { checked: "user" },
  table: { analysisTable: "user", align: "user" },
  tableRow: { figureRowRole: "user", height: "user", heightRule: "user" },
  tableHeader: {
    figureColumnRole: "user",
    colspan: "user",
    rowspan: "user",
    colwidth: "user",
    align: "user",
  },
  tableCell: {
    figureColumnRole: "user",
    colspan: "user",
    rowspan: "user",
    colwidth: "user",
    align: "user",
  },
  question: {
    providerId: "user",
    modelId: "user",
    scopeFolderIds: "user",
    scopeTagIds: "user",
    scopeDocumentIds: "user",
    forcedSkill: "user",
  },
  answer: {
    questionId: "user",
    providerId: "user",
    modelId: "user",
    status: "app",
    errorKind: "app",
    errorMessage: "app",
    errorResetsAt: "app",
    errorSignInRoute: "app",
    generatedHash: "app",
    generatedMarks: "app",
    citationSupport: "app",
    toolCalls: "app",
  },
  citation: {
    passageId: "user",
    documentId: "user",
    documentName: "user",
    contentHash: "user",
    pageFrom: "user",
    pageTo: "user",
    location: "user",
    quote: "user",
    yourNoteAt: "user",
    check: "app",
    checkReason: "app",
    unsure: "app",
    pageChecked: "app",
    verdict: "app",
    verdictDocuments: "app",
    quotedWords: "app",
    keptOver: "user",
    foundByCheck: "app",
  },
  calculatedFigure: { figure: "user", analysisId: "user" },
  analysisTable: { analysisTable: "user" },
  footnote: { source: "user", endnote: "user" },
  documentChip: { documentId: "user", name: "user" },
  chart: { kind: "user", title: "user", data: "user", source: "user", drawn: "app" },
  noteTab: { title: "user" },
  picture: { src: "user", alt: "user", width: "user", height: "user" },
  comparisonTable: {
    title: "user",
    questions: "user",
    providerId: "user",
    modelId: "user",
    instruction: "user",
  },
  comparisonRow: { documentId: "user", documentName: "user" },
  comparisonCell: {
    questionId: "user",
    edited: "user",
    status: "app",
    fillId: "app",
    problem: "app",
    message: "app",
    resetsAt: "app",
  },
  wordAtom: {
    kind: "user",
    label: "user",
    text: "user",
    source: "user",
    hash: "user",
    info: "user",
  },
  wordBlock: {
    kind: "user",
    label: "user",
    text: "user",
    source: "user",
    hash: "user",
    info: "user",
  },
  image: { src: "user", alt: "user", width: "user", height: "user", source: "user" },
  pageBreak: { source: "user" },
};

/** Classifies a mark name (keyed or plain) as `"user"` or `"app"`, or `undefined` if unknown. */
export function classifyNoteMark(markKey: string): SchemaOwnership | undefined {
  const base = keyedMarkOf(markKey) ?? markKey;
  return Object.hasOwn(NOTE_MARK_OWNERSHIP, base) ? NOTE_MARK_OWNERSHIP[base] : undefined;
}

/** Classifies a node attribute as `"user"` or `"app"`, or `undefined` if unknown. */
export function classifyNoteAttr(nodeName: string, attrName: string): SchemaOwnership | undefined {
  const perNode = Object.hasOwn(NOTE_NODE_ATTR_OWNERSHIP, nodeName)
    ? NOTE_NODE_ATTR_OWNERSHIP[nodeName]
    : undefined;
  if (perNode && Object.hasOwn(perNode, attrName)) return perNode[attrName];
  return Object.hasOwn(NOTE_GLOBAL_ATTR_OWNERSHIP, attrName)
    ? NOTE_GLOBAL_ATTR_OWNERSHIP[attrName]
    : undefined;
}

/** Unknown marks default to user-editable so an unclassified mark can never hide a person's edit. */
export const isUserEditableMark = (markKey: string): boolean => classifyNoteMark(markKey) !== "app";

/** Unknown attrs default to user-editable so an unclassified attr can never hide a person's edit. */
export const isUserEditableAttr = (nodeName: string, attrName: string): boolean =>
  classifyNoteAttr(nodeName, attrName) !== "app";
