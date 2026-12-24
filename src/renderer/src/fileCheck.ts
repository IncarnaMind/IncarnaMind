/**
 * A file's check, the window's side (#4170): the check document kept with the file's version, read
 * as it changes, and evaluated by the Note's exact rules, so the file's Check button, its card and
 * the marks beside its text say what a Note's would.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { useContext, useMemo } from "react";
import { type CheckDoc, MIND_SETTINGS_FIELD } from "../../core/api";
import { claimHeadStateKey } from "../../shared/claimReason";
import type { MessageKey } from "../../shared/i18n";
import { mindCheckOf } from "../../shared/mindCheck";
import { outOfDateLook } from "../../shared/outOfDate";
import {
  type ReferenceAnswers,
  type ReferenceCandidate,
  readReferenceAnswers,
  referenceCandidatesOf,
  referencesToSend,
} from "../../shared/referenceEntries";
import type { ListedReference } from "../../shared/referenceList";
import { INLINE_NODE } from "../../shared/sentences";
import { readOtherwiseSince, readVerification, type Verification } from "../../shared/verification";
import { claimWash, markOf, markShown, type ShownClaim } from "./editor/claimChecks";
import { linkedPagesOf } from "./editor/linkedPages";
import { opinionSentenceRanges } from "./editor/opinionLocations";
import { listBlocksOf } from "./editor/referenceBlocks";
import { referencesLeftOutOf } from "./editor/referencesLeftOut";
import { checkedRowCells } from "./editor/rowResults";
import { saidOf, saidRun } from "./editor/saidWords";
import { cellRawWords, saidCell } from "./editor/workbookCells";
import { type CheckedItem, checkDocTook, useCheckDoc } from "./fileCheckStore";
import {
  type CheckContext,
  evaluateCheck,
  parseCheckRoot,
  type ReplyCheckEvaluation,
} from "./replyDoc";
import { useAppStore } from "./store";
import { useKeptInsideOf } from "./turnWall";
import { CitedAreaContext } from "./viewer/citedArea";
import { BETWEEN_CELLS, lookedAt, rowWords } from "./viewer/rowWords";

/** How a sentence's result is drawn beside the file's text. */
export type FileMarkState =
  | "supported"
  | "look"
  | "contradicted"
  | "own-view"
  | "checking"
  | "not-checked"
  | "recheck";

export interface FileCheckMark {
  checkId: string;
  /** The line of the file the sentence was read from; null where the check doesn't say. */
  blockId: string | null;
  /** The sentence as the check read it: what is found again in the file's text. */
  text: string;
  /** Its whole row, where one result stands for a table's row: "All stations · 194,500". */
  row?: string;
  /** What its row in the card shows: the words its result is about, with those around them. */
  shown?: string;
  /** The heading it stands under. */
  under?: string;
  state: FileMarkState;
  /** Out of date, of a result that needed a look and is still counted so (`outOfDateLook`). */
  outdatedLook?: true;
  /** The page, slide or sheet page the sentence came from; null where the file has none. */
  page: number | null;
  /** What its card is headed with. */
  heading: MessageKey;
  /** Shown only with every result shown (`markShown`). */
  quiet: boolean;
  /** The wash behind its words with every result shown (`claimWash`). */
  wash: string | null;
}

export interface FileCheckView {
  checkDoc: CheckDoc;
  evaluation: ReplyCheckEvaluation;
  verification: Verification | null;
  marks: readonly FileCheckMark[];
  /** The entries of the file's reference list the reference check sends (#4382). */
  references: readonly ListedReference[];
  /** How many lines its list reads as entries it doesn't send (#4382). */
  referencesWithheld: number;
  /** How many of them its check leaves out of the sentences it checks (#4244). */
  referencesLeftOut: number;
  /** The web pages the file links to, as `linkedPagesOf` (#5152). */
  linkedPages: readonly string[];
  /** How many results that needed a look read differently since the file was read again (#5047). */
  readOtherwise: number;
  /** A workbook's cells as their table names them, by the cell's line. */
  cellNames: Readonly<Record<string, string>>;
}

const markStateOf = (claim: ShownClaim): FileMarkState => {
  switch (claim.shown.state) {
    case "supported":
      return "supported";
    case "contradicted":
      return "contradicted";
    case "checking":
      return "checking";
    case "own-view":
      return "own-view";
    case "not-checked":
      return "not-checked";
    case "needs-recheck":
      return "recheck";
    default:
      return "look";
  }
};

/** What the check's marks say, each with the place in the file its sentence came from. */
export function fileCheckMarks(
  claims: readonly ShownClaim[],
  verification: Verification | null,
  root: ProseMirrorNode,
  headings: Readonly<Record<string, string>> = {},
): FileCheckMark[] {
  // A workbook's cells have a result each, named by its row and column (`cellNamesOf`).
  const byRow = verification?.workbook?.cells === undefined;
  return claims
    .filter((claim) => claim.kind !== "chart")
    .map((claim) => {
      const blockId = claim.place?.blockId ?? null;
      const page = blockId ? (verification?.pages[blockId] ?? null) : null;
      const state = markStateOf(claim);
      const text = claim.sentence.text.replaceAll(INLINE_NODE, "");
      const cells = (read?: typeof saidCell) =>
        byRow ? checkedRowCells(root, claim.sentence.from, read) : null;
      const row = cells()?.join(BETWEEN_CELLS);
      const said = cells(saidCell);
      const words = said?.join(BETWEEN_CELLS) ?? saidOf(claim).replaceAll(INLINE_NODE, "");
      return {
        checkId: claim.check.id,
        blockId,
        text,
        ...(row !== undefined && { row }),
        shown: rowWords(words, lookedAt(words, claim.check, said)),
        ...(blockId && headings[blockId] !== undefined && { under: headings[blockId] }),
        state,
        ...(outOfDateLook(claim.shown, claim.check) && { outdatedLook: true as const }),
        page,
        heading: claimHeadStateKey(claim.shown, claim.check, 0, markOf(claim)),
        quiet: !markShown(claim, false),
        wash: claimWash(claim.shown, claim.check, true),
      };
    });
}

/**
 * What each cell of the check document's tables is called (#3493): its row's first cell and its
 * column's heading, "Staff costs · Change (GBP m)", by the cell's line.
 */
function cellNamesOf(root: ReturnType<typeof parseCheckRoot>["root"]): Record<string, string> {
  const names: Record<string, string> = {};
  root.descendants((table) => {
    if (table.type.name !== "table") return true;
    const headings = table.firstChild;
    table.forEach((row) => {
      const label = row.firstChild?.textContent.trim() ?? "";
      row.forEach((cell, _offset, column) => {
        const heading = headings?.maybeChild(column)?.textContent.trim() ?? "";
        const named = [column > 0 ? label : "", heading].filter((each) => each !== "").join(" · ");
        if (named === "") return;
        cell.descendants((line) => {
          const id: unknown = line.attrs.id;
          if (line.isTextblock && typeof id === "string") names[id] = named;
          return !line.isTextblock;
        });
      });
    });
    return false;
  });
  return names;
}

/** The heading above each line of the check document, by the line. */
function headingsOf(root: ProseMirrorNode): Record<string, string> {
  const headings: Record<string, string> = {};
  let heading = "";
  root.forEach((block) => {
    const above = heading;
    if (block.type.name === "heading") heading = cellRawWords(block, saidRun).trim();
    if (above === "") return;
    const keep = (line: ProseMirrorNode) => {
      const id: unknown = line.attrs.id;
      if (typeof id === "string") headings[id] = above;
    };
    keep(block);
    block.descendants(keep);
  });
  return headings;
}

interface CachedStructure {
  key: string;
  candidates: readonly ReferenceCandidate[];
  cellNames: Readonly<Record<string, string>>;
  headings: Readonly<Record<string, string>>;
  /** What the list sends by the model's answers last read, kept while they read the same (#4382). */
  sending?: { answers: string; sent: ReturnType<typeof referencesToSend> };
}

const MAX_CACHED_STRUCTURES = 16;
const structureCache = new Map<string, CachedStructure>();

function textHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

function structureOf(
  targetId: string,
  root: ReturnType<typeof parseCheckRoot>["root"],
  isWorkbook: boolean,
): CachedStructure {
  const key = `${root.childCount}:${root.content.size}:${isWorkbook ? 1 : 0}:${textHash(root.textContent)}`;
  const hit = structureCache.get(targetId);
  if (hit?.key === key) {
    structureCache.delete(targetId);
    structureCache.set(targetId, hit);
    return hit;
  }
  const built: CachedStructure = {
    key,
    candidates: referenceCandidatesOf(listBlocksOf(root)),
    cellNames: isWorkbook ? cellNamesOf(root) : {},
    headings: headingsOf(root),
  };
  structureCache.set(targetId, built);
  if (structureCache.size > MAX_CACHED_STRUCTURES) {
    const oldest = structureCache.keys().next().value;
    if (oldest !== undefined) structureCache.delete(oldest);
  }
  return built;
}

/** What `structure`'s list sends by `answers`, the same while they read the same (#4382). */
function sendingOf(structure: CachedStructure, answers: ReferenceAnswers) {
  const key = JSON.stringify([[...answers.answered].sort(), [...answers.named].sort()]);
  if (structure.sending?.answers !== key) {
    structure.sending = { answers: key, sent: referencesToSend(structure.candidates, answers) };
  }
  return structure.sending.sent;
}

/** Evaluates a file's check document with what the Note's rules read it with. */
export function evaluateFileCheck(checkDoc: CheckDoc, context: CheckContext): FileCheckView {
  const parsed = parseCheckRoot(checkDoc.state);
  try {
    const verification = readVerification(parsed.doc.getMap(MIND_SETTINGS_FIELD));
    const evaluation = evaluateCheck(parsed, {
      ...context,
      headings: true,
      verification,
      omitted: opinionSentenceRanges(parsed.root, parsed.doc),
    });
    const structure = structureOf(checkDoc.targetId, parsed.root, Boolean(verification?.workbook));
    const run = mindCheckOf(parsed.doc);
    const { references, withheld } = sendingOf(structure, readReferenceAnswers(parsed.doc));
    return {
      checkDoc,
      evaluation,
      verification,
      marks: fileCheckMarks(evaluation.claims, verification, parsed.root, structure.headings),
      references,
      referencesWithheld: withheld,
      // Not cached with the structure: what is left out changes with the marks (#4244).
      referencesLeftOut: referencesLeftOutOf(parsed.root, run?.skipped ?? []),
      // Nor this: an address can change under the same words.
      linkedPages: linkedPagesOf(parsed.root, references),
      readOtherwise: readOtherwiseSince(verification, run),
      cellNames: structure.cellNames,
    };
  } finally {
    parsed.doc.destroy();
  }
}

const readings = new WeakMap<CheckDoc, { context: CheckContext; view: FileCheckView }>();

/**
 * `checkDoc` read once for every place that shows it, as the Check button and the marks on a sheet
 * do: a large workbook's reading holds the window for the better part of a second (#4972).
 */
function readingFor(checkDoc: CheckDoc, context: CheckContext): FileCheckView {
  const known = readings.get(checkDoc);
  if (
    known &&
    known.context.documents === context.documents &&
    known.context.keptCitationTexts === context.keptCitationTexts &&
    known.context.folderId === context.folderId &&
    known.context.keptInside === context.keptInside
  )
    return known.view;
  const began = performance.now();
  const view = evaluateFileCheck(checkDoc, context);
  checkDocTook(checkDoc, performance.now() - began);
  readings.set(checkDoc, { context, view });
  return view;
}

/**
 * A version of a file's or a Canvas's check as it is now, read again whenever it changes; null
 * while it is read, and when the version was never checked. `folderId`: where it reads from.
 */
function useCheckView(item: CheckedItem | null, folderId: string | null): FileCheckView | null {
  const checkDoc = useCheckDoc(item);
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const keptCitationTexts = useAppStore((state) => state.keptCitationTexts);
  const keptInside = useKeptInsideOf();
  return useMemo(
    () =>
      checkDoc === null
        ? null
        : readingFor(checkDoc, { documents, keptCitationTexts, folderId, keptInside }),
    [checkDoc, documents, keptCitationTexts, folderId, keptInside],
  );
}

/**
 * A file's check, none without a file: `contentHash`, the version shown; null, the current one. None in the picture
 * taken of a cited page, which holds the page as the file has it (#133).
 */
export function useFileCheck(
  documentId: string | null,
  contentHash: string | null,
): FileCheckView | null {
  const folderId = useAppStore(
    (state) =>
      state.library?.assignments.find((each) => each.documentId === documentId)?.groupId ?? null,
  );
  const currentHash = useAppStore((state) =>
    contentHash === null
      ? (state.documents.find((each) => each.id === documentId)?.contentHash ?? null)
      : null,
  );
  const version = contentHash ?? currentHash;
  const pictured = useContext(CitedAreaContext) !== null;
  return useCheckView(
    pictured || documentId === null
      ? null
      : { kind: "file", documentId, ...(version !== null && { contentHash: version }) },
    folderId,
  );
}

/** A Canvas version's check. */
export function useCanvasCheck(
  canvasId: string,
  version: number,
  folderId: string | null,
): FileCheckView | null {
  return useCheckView({ kind: "canvas", canvasId, version }, folderId);
}
