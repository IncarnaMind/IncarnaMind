/**
 * The check of a file (#97, #4170): someone else's file, or any Document, checked claim by claim
 * against the User's other Documents. The result is kept with the file and its version
 * (./fileChecks), never in a Note.
 *
 * 1. `makeCheck` waits until the Document's text is read and writes it into the version's check
 *    document: its paragraphs, and its tables as tables (#1368), with each Block's page and each
 *    table row's, all of it third-party text (#78). A deck (#3275) is read slide by slide
 *    (./verifySlides), a slide its page; a workbook (#3278) a sheet at a time. The document's
 *    settings say which Document it checks (src/shared/verification.ts).
 * 2. `checkTarget`, one press: the model names the sentences that make claims (./claims), and each
 *    claim is checked as Check against Documents does, with the claim-check function, against the
 *    file's Folder, the file, its earlier versions and its copies left out (#80), in Runs
 *    third-party from their start. Each claim's mark shows its result as it comes; the monthly cap
 *    or a plan's limit stops the run, and the claims after it say so (#83). What the scope couldn't
 *    read as the run started is kept with it.
 *
 * One file check runs at a time.
 */

import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { checkedSentence } from "../../../shared/claimChecks";
import { partsToCheck } from "../../../shared/claimParts";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { readMindCheck, writeMindCheck } from "../../../shared/mindCheck";
import { mindScopeIn } from "../../../shared/mindScope";
import { setTextOrigin } from "../../../shared/textOrigins";
import type { UnitText } from "../../../shared/units";
import {
  type FormulaDifference,
  isVerifiedBlock,
  readVerification,
  type Verification,
  writeVerification,
} from "../../../shared/verification";
import {
  recordWordImportProgress,
  setWordNoteNumbering,
  startWordImport,
} from "../../../shared/wordFiles";
import { setWordLook } from "../../../shared/wordLook";
import {
  importedSheetPages,
  parseWorkbookSkipKey,
  type ResolvedWorkbookBasis,
  resolveWorkbookBasis,
  resolveWorkbookBasisForCarry,
  resolveWorkbookBasisWithActiveSkips,
  workbookItemKey,
} from "../../../shared/workbookTable";
import {
  BLOCK_ID_ATTRIBUTE,
  type ChatModelChoice,
  type CheckSentencesResult,
  type ClaimCheckAttributes,
  type ClaimCheckPart,
  type ClaimCheckResult,
  type Document,
  type DocumentStatus,
  type FileCheckMade,
  type FindClaimsResult,
  MIND_COMMENTS_FIELD,
  MIND_SETTINGS_FIELD,
  type ScannedText,
  type SearchScope,
  type UnreadFile,
  type VerifyClaimsResult,
} from "../../api";
import type { PagePart } from "../../documents/extract";
import type { SlideOutline } from "../../documents/formats/pptx";
import { unsureSpansIn } from "../../documents/scan/layout";
import type { UnitsInPages, UnitsReadPace } from "../../documents/unitsInPages";
import { InvalidInputError, NotFoundError } from "../../errors";
import { type LibraryLists, libraryVersion } from "../../library/lists";
import type { MindContent } from "../../mindContent";
import type { PreparedChatModel } from "../../providers/chat";
import { createSliceYielder } from "../../sliceYielder";
import { recordChanges, recordSources } from "../../wordImports";
import type { WorkbookSheet } from "../../workbooks/model";
import { cellName } from "../../workbooks/parse";
import { createElement } from "../blocks";
import { markdownToBlocks } from "../markdown";
import { checkingMark } from "./checkingMark";
import type { ClaimCheckRequest } from "./claimCheck";
import type { DocumentPage } from "./claims";
import { fileCheckIdOf } from "./fileChecks";
import type { WordCheckSource } from "./fileShapes";
import { claimsAmong } from "./findClaims";
import type { NotAskedReason } from "./mindCheck";
import { finishVerifiedRun, recordOpinions, recordVerifiedSkips } from "./opinions";
import type { CheckRuns } from "./runCheck";
import { earlierOf, runChecks, settleUnfinishedCheck } from "./runChecks";
import { everySentence, markedSentences, markSentence, type SelectedSentence } from "./sentences";
import {
  fileCheckLines,
  isPerCellWorkbook,
  judgedWithOf,
  liveSheetFramingText,
  liveSheetText,
  readingOf,
  saidOf,
  sheetOf,
  slideOf,
  workbookTablesFromBlocks,
} from "./standing";
import { slideBlocks, slideText } from "./verifySlides";
import { createTableCache, documentBlocks } from "./verifyTables";
import {
  cellBlockId,
  checkFormulas,
  type FormulaCheck,
  parseRange,
  rangeName,
  type SheetTable,
  sheetCounts,
  sheetTable,
  sheetText,
  type TableRow,
  workbookOf,
} from "./verifyWorkbook";

/** A Document whose text is read: its Passages can be searched and its pages read. */
const READ: readonly DocumentStatus[] = ["waiting-for-model", "embedding", "ready"];

/** A result a check landed, which a later version of the file may keep. */
const LANDED = new Set(["supported", "unsupported", "contradicted"]);

/** What an unasked check is given (#3412). */
export interface UnaskedOptions {
  /** The check of the version before, whose results the lines still the same take. */
  carryFrom?: string | null;
  /** Keep the results the Note's lines hold where they still stand: a check a quit cut short. */
  keep?: boolean;
  /** The only Documents that may be its evidence: what the agent that started it reaches. */
  reach?: ReadonlySet<string> | null;
  /** Aborted when the hand-over is taken back so no further model calls run (#3653). */
  signal?: AbortSignal;
}

const NO_OPTIONS: UnaskedOptions = {};

/** A check's scope with only the Documents of `reach` as its evidence. */
function within(check: CheckScope, reach: ReadonlySet<string>): CheckScope {
  const documentIds = (check.scope.documentIds ?? [...reach]).filter((id) => reach.has(id));
  return { ...check, scope: { ...check.scope, documentIds } };
}

const pagesOf = (units: readonly UnitText[]): DocumentPage[] =>
  units.map((unit) => ({
    page: unit.page ?? 1,
    text: unit.text,
    kind: unit.kind ?? "page",
    label: unit.label ?? null,
    anchors: unit.anchors ?? null,
  }));

const scannedOf = (units: readonly UnitText[]): ScannedText["pages"] =>
  units
    .filter((unit) => unit.label?.scan?.reader !== undefined)
    .map((unit) => ({
      page: unit.page ?? 1,
      text: unit.text,
      label: unit.label ?? null,
      anchors: unit.anchors ?? [],
      unsure: unsureSpansIn(unit),
    }));

/** What `makeCheck` needs to build a version's check document (#4170, #4392). */
export interface MakeFileCheckInput {
  documentId: string;
  contentHash?: string;
  sheet?: string;
  range?: string;
  allSheets?: boolean;
}

/** What a check started with nothing asked did: its claims checked, or why it didn't run. */
export type UnaskedCheck =
  | VerifyClaimsResult
  | Exclude<FindClaimsResult, { kind: "found" }>
  | { kind: "not-asked"; reason: NotAskedReason };

/** Prepares the model a check uses, or says why there is none. */
type PrepareModel = (choice: ChatModelChoice | null) => Promise<Prepared>;

/** The model to verify with, or why there is none (as `checkSentences` says it). */
type Prepared =
  | { ok: true; prepared: PreparedChatModel }
  | {
      ok: false;
      result: Extract<FindClaimsResult, { kind: "not-ready" | "local-mode" | "cancelled" }>;
    };

export interface VerifyOptions extends CheckRuns {
  content: Pick<MindContent, "read" | "edit" | "readSettings" | "editSettings">;
  /** The title of what is checked; empty for a file. */
  mindTitle?(mindId: string): string;
  /** Throws unless the check's document exists and this version may write to it. */
  requireMind(mindId: string): void;
  /** Throws NotFoundError for a Document that is gone. */
  document(documentId: string): Document;
  onStatus(listener: (document: Document) => void): () => void;
  /** A live Document's Units a part at a time, a workbook's formulas and saved values too (#3278, #4392). */
  readUnitsInPages(documentId: string, pace: UnitsReadPace): Promise<UnitsInPages>;
  /** Aborted when the core closes, ending an in-flight paged read. */
  lifetime?: AbortSignal;
  /** A PDF's text-layer pages that hold a table, laid out (#1368); none when it can't be read again. */
  readTables(documentId: string): Promise<ReadonlyMap<number, PagePart[]>>;
  /** A deck's slides, read again from its file; null for another kind of file, or when it can't be read again. */
  readSlides(documentId: string): Promise<SlideOutline[] | null>;
  /** A Word file's Blocks as Word import reads them; null for another kind of file, or when it can't be read again. */
  readWordBlocks(documentId: string): Promise<WordCheckSource | null>;
  /** A new, empty check document for this version of the Document: its target id (./fileChecks). */
  createCheck(documentId: string, contentHash: string): string;
  defaultModel(): ChatModelChoice | null;
  prepare(choice: ChatModelChoice | null): Promise<Prepared>;
  /**
   * The model, when it can be used without asking the User anything (#3412: a check an outside
   * agent starts), or why it can't: the same as a check from the window would need, asked of no one.
   */
  prepareUnasked(choice: ChatModelChoice | null): Promise<PreparedChatModel | NotAskedReason>;
  /** Each live Document's current version, by id: what a kept result is compared with. */
  documentVersions(): ReadonlyMap<string, string>;
  /** The Library's lists on this Note's side of the Folder walls (#2525). */
  libraryLists?(mindId: string | null): LibraryLists;
  mindFolder(mindId: string): string | null;
  evidenceScope(mindId: string, allDocuments: boolean, verification: Verification): MindCheckScope;
  /** Settles once `evidenceScope` can tell every copy of the file by its text, or `stop` aborts (#2216). */
  evidenceReady(stop: AbortSignal, mindId: string): Promise<void>;
  claimCheck(request: ClaimCheckRequest): Promise<ClaimCheckResult>;
  withResult(
    check: ClaimCheckAttributes,
    result: ClaimCheckResult,
    at: string,
    blocks: Y.XmlFragment,
    mindId: string,
    sourceText?: string,
    priorParts?: readonly ClaimCheckPart[],
  ): ClaimCheckAttributes;
  /** Keeps the text of the evidence the Mind's checks show (#79). */
  retainEvidence(mindId: string): void;
  /** The files `listUnreadFiles` lists for a Search scope; null for every Document. */
  unread(scope: SearchScope | null): UnreadFile[];
  /** Runs inside the edit that adds the request's marks: what it keeps goes when no mark names it. */
  recordUnread(blocks: Y.XmlFragment, request: string, files: readonly UnreadFile[]): void;
  /** Marks a request's sentences not checked yet "stopped". */
  settleStopped(mindId: string, request: string): void;
  /** Records a request as running, so `cancelCheck` stops it; `done` when it ends. */
  track(
    requestId: string,
    mindId: string,
    action?: "whole-mind",
  ): { signal: AbortSignal; done(): void };
}

/** What a claim check of the Mind searches, and how its marks record it. */
export interface CheckScope {
  scope: ClaimCheckRequest["scope"];
  marked: ClaimCheckAttributes["scope"];
  wanted: SearchScope | null;
}

export type NoDocuments = Extract<CheckSentencesResult, { kind: "no-documents" }>;

/** Where a Mind's claims are checked: how many Documents there, and the scope. */
export interface MindCheckScope {
  searchable: number;
  /** How many of its Documents are still being read for the first time, with no Passages yet (#3906). */
  reading: number;
  folderId: string | null;
  /** What a check gives back when there are none; null while there are. */
  empty: NoDocuments | null;
  check: CheckScope;
}

/** One run of a file's check: its document's target id, and what it checks against with which model. */
export interface FileCheckRequest {
  requestId: string;
  mindId: string;
  allDocuments: boolean;
  model: ChatModelChoice | null;
}

export function createVerify(options: VerifyOptions) {
  const { content } = options;
  /** The verify run going now: one at a time. */
  let current: { requestId: string; mindId: string } | null = null;

  /** Resolves once the Document's text is read, all of it: true, or false when it can't be (no text, or it failed). */
  const textRead = (documentId: string) =>
    new Promise<boolean>((resolve) => {
      const settled = (document: Document | null): boolean => {
        const status = document?.status ?? null;
        // A check of the file holds every page: one whose pictures are being read waits for them;
        // pictures that wait (paused, or no reader) are left out, as pages it couldn't read (#3289).
        const reading = document?.stillReading && !document.stillReading.waiting;
        if (status === "queued" || status === "extracting" || reading) return false;
        stop();
        resolve(status !== null && READ.includes(status));
        return true;
      };
      const stop = options.onStatus((document) => {
        if (document.id === documentId) settled(document);
      });
      try {
        settled(options.document(documentId));
      } catch (error) {
        if (!(error instanceof NotFoundError)) {
          stop();
          throw error;
        }
        settled(null);
      }
    });

  const verificationOf = (mindId: string): Verification => {
    const verification = content.readSettings(mindId, readVerification);
    if (!verification) throw new InvalidInputError({ key: "error.verify.notVerifying" });
    return verification;
  };

  /** Runs one verify request at a time, recorded so `cancelCheck` stops it. */
  async function oneAtATime<T>(
    requestId: string,
    mindId: string,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | { kind: "busy"; mindId: string }> {
    if (current) return { kind: "busy", mindId: current.mindId };
    current = { requestId, mindId };
    const tracked = options.track(
      requestId,
      mindId,
      fileCheckIdOf(mindId) === null ? "whole-mind" : undefined,
    );
    try {
      return await run(tracked.signal);
    } finally {
      tracked.done();
      current = null;
    }
  }

  function sortingInput(mindId: string, verification: Verification) {
    const { sentences, sheets, framingSheets } = content.read(mindId, (blocks) => ({
      sentences: fileCheckLines(blocks, verification).map((line) => {
        const slide = slideOf(line, verification);
        const sheet = sheetOf(line, verification);
        return {
          ...line,
          ...(slide !== null && { slide }),
          ...(sheet !== null && { sheet }),
        };
      }),
      sheets: liveSheetText(blocks, verification),
      framingSheets: liveSheetFramingText(blocks, verification),
    }));
    return {
      sentences,
      sheets,
      framingSheets,
      snapshot: JSON.stringify([
        sentences.map(({ blockId, occurrence, text, said }) => [blockId, occurrence, text, said]),
        ...(sheets ? [sheets] : []),
        ...(framingSheets ? [framingSheets] : []),
      ]),
    };
  }

  type SortingLine = ReturnType<typeof sortingInput>["sentences"][number];
  type VerifiedClaim = NonNullable<Verification["claims"]>[number];

  async function sortLines(
    lines: readonly SortingLine[],
    verification: Verification,
    sheets: Record<string, string> | undefined,
    framingSheets: Record<string, string> | undefined,
    prepared: PreparedChatModel,
    signal: AbortSignal,
  ): Promise<
    | {
        kind: "found";
        claims: VerifiedClaim[];
        opinions: (SortingLine & {
          parts: readonly NonNullable<VerifiedClaim["parts"]>[number][];
        })[];
      }
    | Extract<FindClaimsResult, { kind: "failed" | "cancelled" }>
  > {
    if (lines.length === 0) return { kind: "found", claims: [], opinions: [] };
    // A batch whose sort reply couldn't be read is sorted once more in the same press: finding and
    // checking were two presses before #4170, and each sorted it.
    let found: Awaited<ReturnType<typeof claimsAmong>> | null = null;
    for (let sorts = 0; sorts < 2; sorts++) {
      found = await claimsAmong(
        prepared,
        lines.map((each) => ({
          text: each.said,
          ...(each.slide !== undefined && { slide: each.slide }),
          ...(each.sheet !== undefined && { sheet: each.sheet }),
        })),
        "someone-else",
        signal,
        {
          ...(verification.slides && { slides: verification.slides }),
          ...(sheets && { sheets }),
          ...(framingSheets && { framingSheets }),
        },
      );
      if (found.kind !== "found") return found;
      if (signal.aborted) return { kind: "cancelled" };
      if (found.unsorted.size === 0) break;
    }
    if (found?.kind !== "found") return { kind: "cancelled" };
    const sorted = (sentence: SortingLine, index: number) => {
      const plans = found.parts.get(index);
      return plans === undefined || sentence.said !== sentence.text
        ? plans
        : partsToCheck(sentence.said, plans, sentence.figures ?? [], sentence.projection);
    };
    const claims: VerifiedClaim[] = lines.flatMap((sentence, index) => {
      const plans = sorted(sentence, index);
      if (!found.undecided.has(index) && !plans?.some((part) => part.kind === "fact")) return [];
      const parts =
        sentence.said !== sentence.text
          ? [{ kind: "fact" as const, span: { start: 0, end: sentence.text.length } }]
          : plans === undefined
            ? undefined
            : [...plans];
      return [
        {
          blockId: sentence.blockId,
          text: sentence.text,
          occurrence: sentence.occurrence,
          ...(parts && { parts }),
          ...(found.unsorted.has(index) && { unsorted: true as const }),
        },
      ];
    });
    const opinions = lines.flatMap((sentence, index) => {
      const parts = sorted(sentence, index);
      return sentence.said === sentence.text && parts !== undefined && !found.undecided.has(index)
        ? [{ ...sentence, parts }]
        : [];
    });
    return { kind: "found", claims, opinions };
  }

  /**
   * Checks the Mind's claims, sheet by sheet for a workbook (#4170). With `keep`, a claim whose
   * line already holds a result that still stands (its text unchanged, checked against the same
   * Documents at the same versions, as Check this Note keeps one) keeps it, and only the rest are
   * checked; the count kept is recorded. With `reach`, only those Documents are its evidence (an
   * outside agent's, #3412).
   */
  async function verifyClaims(
    input: FileCheckRequest,
    signal: AbortSignal,
    prepare: PrepareModel = options.prepare,
    keep = false,
    reach: ReadonlySet<string> | null = null,
  ): Promise<VerifyClaimsResult> {
    const { mindId, requestId } = input;
    let verification = verificationOf(mindId);
    await options.evidenceReady(signal, mindId);
    if (signal.aborted) return { kind: "cancelled" };
    const scoped = options.evidenceScope(mindId, input.allDocuments, verification);
    if (scoped.empty) return scoped.empty;
    const check = reach === null ? scoped.check : within(scoped.check, reach);
    if (check.scope.documentIds?.length === 0) {
      return { kind: "no-documents", folderId: scoped.folderId };
    }
    const ready = await prepare(input.model ?? options.defaultModel());
    if (!ready.ok) return ready.result;
    if (signal.aborted) return { kind: "cancelled" };

    const { sentences, sheets, framingSheets, snapshot } = sortingInput(mindId, verification);
    const needsSort =
      verification.sortedText !== snapshot ||
      verification.claims?.some((claim) => claim.unsorted) === true;
    const groups: SortingLine[][] = [];
    if (verification.workbook) {
      const bySheet = new Map<number, SortingLine[]>();
      for (const line of sentences) {
        const page = line.sheet ?? verification.pages[line.blockId] ?? 0;
        const list = bySheet.get(page);
        if (list) list.push(line);
        else bySheet.set(page, [line]);
      }
      groups.push(...bySheet.values());
    } else if (sentences.length > 0) {
      groups.push(sentences);
    }

    const startedAt = options.now().toISOString();
    const unread = options.unread(check.wanted);
    const versions = versionsWithLibrary(
      options.documentVersions(),
      reach === null && options.libraryLists ? libraryVersion(options.libraryLists(mindId)) : null,
    );
    const folderId = options.mindFolder(mindId);
    const scope = content.readSettings(mindId, mindScopeIn);
    const allClaims: VerifiedClaim[] = [];
    let kept = 0;
    let totalQueued = 0;
    let totalChecked = 0;

    let runFailure: unknown = null;
    try {
      for (const group of groups) {
        if (signal.aborted) return { kind: "cancelled" };
        const groupKeys = new Set(
          group.map((each) => workbookItemKey(each.blockId, each.occurrence, each.text)),
        );
        let groupClaims: VerifiedClaim[];
        if (needsSort) {
          const found = await sortLines(
            group,
            verification,
            sheets,
            framingSheets,
            ready.prepared,
            signal,
          );
          if (found.kind !== "found") return found;
          if (
            signal.aborted ||
            sortingInput(mindId, verificationOf(mindId)).snapshot !== snapshot
          ) {
            return { kind: "cancelled" };
          }
          groupClaims = found.claims;
          allClaims.push(...groupClaims);
          content.edit(mindId, (blocks) => {
            const settings = blocks.doc?.getMap<unknown>(MIND_SETTINGS_FIELD);
            const now = settings && readVerification(settings);
            if (settings && now) {
              writeVerification(settings, { ...now, claims: [...allClaims] });
              recordVerifiedSkips(
                settings,
                startedAt,
                group,
                groupClaims,
                found.opinions,
                isPerCellWorkbook(now),
              );
            }
            recordOpinions(blocks, found.opinions);
          });
          options.retainEvidence(mindId);
          verification = verificationOf(mindId);
        } else {
          groupClaims = (verification.claims ?? []).filter((claim) =>
            groupKeys.has(workbookItemKey(claim.blockId, claim.occurrence ?? 0, claim.text)),
          );
        }

        const queued = content.edit(mindId, (blocks) => {
          const allSentences = everySentence(blocks, { headings: true });
          const tableCache = createTableCache();
          const liveSheets = liveSheetText(blocks, verification);
          const liveFramingSheets = liveSheetFramingText(blocks, verification);
          const settings = blocks.doc?.getMap<unknown>(MIND_SETTINGS_FIELD);
          let resolvedBasis: ResolvedWorkbookBasis | undefined;
          let effectiveMindSkipped: ReadonlySet<string> | undefined;
          if (isPerCellWorkbook(verification)) {
            const wbTables = workbookTablesFromBlocks(blocks, verification);
            const importedPages = importedSheetPages(verification.pages);
            const previous = settings ? readMindCheck(settings) : null;
            const previousSkipped = previous?.skipped ?? [];
            const existingResolved = resolveWorkbookBasis(
              wbTables,
              verification.sheets,
              new Set(previousSkipped),
              importedPages,
            );
            const claimedKeys = new Set(
              groupClaims.map((claim) =>
                workbookItemKey(claim.blockId, claim.occurrence ?? 0, claim.text),
              ),
            );
            const effectiveSkipped = new Set<string>(existingResolved.activeSkippedItems);
            const doc = blocks.doc;
            for (const [itemKey, item] of existingResolved.items) {
              if (
                groupKeys.has(itemKey) &&
                !claimedKeys.has(itemKey) &&
                doc !== null &&
                isVerifiedBlock(doc, verification, item.blockId)
              ) {
                effectiveSkipped.add(itemKey);
              }
            }
            for (const key of claimedKeys) effectiveSkipped.delete(key);
            resolvedBasis = resolveWorkbookBasisWithActiveSkips(
              wbTables,
              verification.sheets,
              effectiveSkipped,
              importedPages,
            );
            const nonCellPrevious = previousSkipped.filter(
              (entry) => parseWorkbookSkipKey(entry) === null,
            );
            const mergedSkipped = [
              ...new Set([...nonCellPrevious, ...resolvedBasis.validSkipKeys]),
            ];
            effectiveMindSkipped = new Set(mergedSkipped);
            if (settings && (previous !== null || mergedSkipped.length > 0)) {
              writeMindCheck(settings, {
                at: previous?.at ?? startedAt,
                sentences: previous?.sentences ?? groupClaims.length,
                stop: previous?.stop ?? null,
                skipped: mergedSkipped,
                unexamined: previous?.unexamined ?? [],
                ...(previous?.unchecked && { unchecked: previous.unchecked }),
                ...(previous?.uncheckedBlocks && { uncheckedBlocks: previous.uncheckedBlocks }),
              });
            }
          }
          const title = options.mindTitle?.(mindId) ?? "";
          const reading = readingOf(
            blocks,
            { versions, folderId, scope, reach, title },
            effectiveMindSkipped,
          );
          const stands = (sentence: SelectedSentence) =>
            markedSentences(blocks).some(
              (mark) =>
                mark.element === sentence.element &&
                mark.from < sentence.to &&
                mark.to > sentence.from &&
                mark.check.text === sentence.text &&
                checkedSentence({
                  text: sentence.text,
                  hasFigures: (sentence.figures?.length ?? 0) > 0,
                  check: reading.ofSentence(sentence, mark.check),
                  skipped: false,
                  kept: false,
                }).kind === "covered",
            );
          const marked = groupClaims.flatMap((claim) => {
            const sentence = allSentences.find(
              (each) =>
                each.blockId === claim.blockId &&
                each.text === claim.text &&
                each.occurrence === (claim.occurrence ?? 0),
            );
            if (!sentence) return [];
            if (keep && stands(sentence)) {
              kept++;
              return [];
            }
            const owners = markedSentences(blocks).filter(
              (mark) =>
                mark.element === sentence.element &&
                mark.from < sentence.to &&
                mark.to > sentence.from,
            );
            const previous = earlierOf(
              owners.find((mark) => mark.check.text === sentence.text)?.check,
            );
            const priorParts = owners.length === 1 ? owners[0]?.check.parts : undefined;
            const said = saidOf(sentence, verification, liveSheets, tableCache, liveFramingSheets);
            const attrs: ClaimCheckAttributes = checkingMark({
              id: randomUUID(),
              request: requestId,
              action: "check-against-documents",
              providerId: ready.prepared.provider.id,
              modelId: ready.prepared.modelId,
              text: sentence.text,
              scope: check.marked,
              checkedAt: startedAt,
              ...(reach !== null && { outside: true as const }),
              judgedWith: {
                file: judgedWithOf(sentence, verification, undefined, resolvedBasis, tableCache),
              },
            });
            // A line whose sort couldn't be read is shown not checked, never as checked (#3506).
            if (claim.unsorted) {
              markSentence(
                sentence.element,
                sentence.from,
                sentence.to,
                options.withResult(
                  attrs,
                  {
                    verdict: "not-checked",
                    reason: "malformed",
                    detail: null,
                    versions: [],
                    excluded: [],
                  },
                  startedAt,
                  blocks,
                  mindId,
                ),
              );
              return [];
            }
            const contextualRow = said.claim !== sentence.text;
            const row =
              sentence.element.parent instanceof Y.XmlElement
                ? sentence.element.parent.parent
                : null;
            const rowFigures =
              contextualRow && row instanceof Y.XmlElement && row.nodeName === "tableRow"
                ? allSentences
                    .filter(
                      (each) =>
                        each.element.parent instanceof Y.XmlElement &&
                        each.element.parent.parent === row,
                    )
                    .flatMap((each) => each.figures ?? [])
                : sentence.figures;
            const worked = (rowFigures ?? []).filter(
              (figure) => figure.calculated !== null || figure.analysisRecord?.label !== undefined,
            );
            markSentence(sentence.element, sentence.from, sentence.to, attrs);
            return [
              {
                id: attrs.id,
                ...said,
                ...(previous && { previous }),
                ...(priorParts && { priorParts }),
                ...(worked.length > 0 && { figures: worked }),
              },
            ];
          });
          if (marked.length > 0) options.recordUnread(blocks, requestId, unread);
          const now = settings && readVerification(settings);
          if (settings && now) {
            const { kept: _, ...rest } = now;
            writeVerification(settings, { ...rest, ...(kept > 0 && { kept }) });
          }
          return marked;
        });

        if (queued.length === 0) continue;
        const { checked, stop } = await runChecks(options, {
          mindId,
          requestId,
          queued,
          scope: check.scope,
          prepared: ready.prepared,
          ...(reach !== null && { outside: true }),
          thirdParty: [{ via: "read", source: "checked-document" }],
          signal,
        });
        totalQueued += queued.length;
        totalChecked += checked;
        if (signal.aborted) return { kind: "cancelled" };
        if (stop !== null) {
          content.edit(mindId, (blocks) =>
            finishVerifiedRun(blocks, options.now().toISOString(), stop),
          );
          return { kind: "checked", claims: totalQueued, checked: totalChecked, stop };
        }
      }

      const saveSort =
        needsSort && sortingInput(mindId, verificationOf(mindId)).snapshot === snapshot;
      content.edit(mindId, (blocks) => {
        if (saveSort) {
          const settings = blocks.doc?.getMap<unknown>(MIND_SETTINGS_FIELD);
          const now = settings && readVerification(settings);
          if (settings && now)
            writeVerification(settings, { ...now, claims: allClaims, sortedText: snapshot });
        }
        finishVerifiedRun(blocks, options.now().toISOString(), null);
      });
      if (totalQueued === 0) return { kind: "nothing" };
      return { kind: "checked", claims: totalQueued, checked: totalChecked, stop: null };
    } catch (error) {
      runFailure = error;
      throw error;
    } finally {
      settleUnfinishedCheck(() => options.settleStopped(mindId, requestId), mindId, runFailure);
    }
  }

  async function readUnits(
    documentId: string,
    expectedHash: string,
  ): Promise<{ contentHash: string; units: UnitText[] } | null> {
    if (options.document(documentId).contentHash !== expectedHash) return null;
    const pace: UnitsReadPace = {
      yieldNow: createSliceYielder(0),
      ...(options.lifetime && { stopped: () => options.lifetime?.aborted === true }),
    };
    const read = await options.readUnitsInPages(documentId, pace);
    if (read.kind === "stopped") return null;
    if (read.kind === "changed") {
      // Throw NotFoundError when the Document was deleted mid-read; stop without retrying on a version change.
      options.document(documentId);
      return null;
    }
    return read.contentHash === expectedHash ? read : null;
  }

  /**
   * A workbook's sheet, or a range of it, as the check's one table (#3278), or every sheet, each
   * its own table under its name (#3412), every sheet when none is named: each row with a typed-in
   * number a claim on what it shows, every formula worked out again and the results that differ
   * kept with the check.
   */
  async function makeWorkbookCheck(
    document: Document,
    expectedHash: string,
    asked: { sheet: unknown; range: unknown; allSheets: boolean },
  ): Promise<FileCheckMade> {
    if (!(await textRead(document.id))) {
      const now = options.document(document.id);
      return { ok: false, reason: now.status === "no-text" ? "no-text" : "unreadable" };
    }
    const read = await readUnits(document.id, expectedHash);
    if (!read) return { ok: false, reason: "unreadable" };
    const { name } = options.document(document.id);
    const { contentHash, units } = read;
    const model = workbookOf(document.id, contentHash, units);
    if (!model) return { ok: false, reason: "no-text" };
    const chosen = { ...asked, allSheets: asked.allSheets || asked.sheet === undefined };
    const range =
      !chosen.allSheets && typeof chosen.range === "string" && chosen.range.trim() !== ""
        ? parseRange(chosen.range)
        : null;
    const named =
      typeof chosen.sheet === "string" ? model.byName.get(chosen.sheet.toUpperCase()) : undefined;
    const sheets: readonly WorkbookSheet[] = chosen.allSheets ? model.sheets : named ? [named] : [];
    const rangeWanted =
      !chosen.allSheets && typeof chosen.range === "string" && chosen.range.trim() !== "";
    if (sheets.length === 0 || (rangeWanted && !range)) return { ok: false, reason: "range" };
    const shapes = sheets
      .map((sheet) => ({ sheet, counts: sheetCounts(sheet, range) }))
      .filter(({ counts }) => counts.typed + counts.formulas + counts.textRows + counts.items > 0);
    if (shapes.length === 0) return { ok: false, reason: "no-text" };

    const checked: { sheet: WorkbookSheet; formulas: FormulaCheck; table: SheetTable }[] = [];
    for (const { sheet } of shapes) {
      const formulas = await checkFormulas(model, sheet, range);
      checked.push({ sheet, formulas, table: sheetTable(sheet, range, formulas.worked) });
    }
    if (options.document(document.id).contentHash !== expectedHash) {
      return { ok: false, reason: "unreadable" };
    }
    const targetId = options.createCheck(document.id, expectedHash);
    content.edit(targetId, (blocks) => {
      const doc = blocks.doc;
      if (!doc) return;
      const pages: Record<string, number> = {};
      const sheetTexts: Record<string, string> = {};
      if (chosen.allSheets) {
        // Cover or notes sheets with no numeric table rows still carry whole-workbook units and notes (#3506).
        for (const sheet of model.sheets) {
          if (sheet.rows.length === 0) continue;
          const page = units.find((unit) => unit.label?.sheet === sheet.name)?.page ?? 1;
          sheetTexts[String(page)] = sheetText(sheet, null, undefined, true);
        }
      }
      const formulaBlocks: string[] = [];
      const typedBlocks: string[] = [];
      const cells: Record<string, string> = {};
      const differs: FormulaDifference[] = [];
      for (const { sheet, formulas, table } of checked) {
        const page = units.find((unit) => unit.label?.sheet === sheet.name)?.page ?? 1;
        sheetTexts[String(page)] = sheetText(sheet, range, formulas.worked);
        const elements = [
          {
            type: "heading",
            attrs: { level: 2 },
            content: [
              { type: "text", text: range ? `${sheet.name}!${rangeName(range)}` : sheet.name },
            ],
          },
          table.node,
        ].map((node) => createElement(node));
        blocks.insert(blocks.length, elements);
        for (const element of elements) {
          for (const each of [element, ...element.createTreeWalker(() => true)]) {
            const id = each instanceof Y.XmlElement ? each.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
            if (typeof id === "string") pages[id] = page;
          }
        }
        const grid = elements[1];
        const idsOf = (pick: (row: TableRow) => number[]) =>
          table.rows.flatMap((row, at) =>
            pick(row).flatMap((column) => {
              const id = grid && cellBlockId(grid, table, at, column);
              return id ? [id] : [];
            }),
          );
        formulaBlocks.push(...idsOf((row) => row.formulas));
        typedBlocks.push(...idsOf((row) => row.typed));
        if (grid && table.headed && table.headerRow !== undefined) {
          const headerRowEl = grid.toArray()[table.headerRowIndex ?? 0];
          if (headerRowEl instanceof Y.XmlElement) {
            const excelRow = table.headerRow;
            table.columns.forEach((column, colIndex) => {
              const cellEl = headerRowEl.toArray()[colIndex];
              const para = cellEl instanceof Y.XmlElement ? cellEl.toArray()[0] : null;
              const id =
                para instanceof Y.XmlElement ? para.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
              if (typeof id === "string") cells[id] = `${sheet.name}!${cellName(excelRow, column)}`;
            });
          }
        }
        table.rows.forEach((row, at) => {
          table.columns.forEach((column, colIndex) => {
            const id = grid && cellBlockId(grid, table, at, colIndex);
            if (id) cells[id] = `${sheet.name}!${cellName(row.row, column)}`;
          });
        });
        for (const each of formulas.differs) {
          const id =
            grid &&
            cellBlockId(
              grid,
              table,
              table.rows.findIndex((row) => row.row === each.row),
              table.columns.indexOf(each.column),
            );
          const cell = cellName(each.row, each.column);
          if (id) {
            differs.push({
              blockId: id,
              cell: chosen.allSheets ? `${sheet.name}!${cell}` : cell,
              saved: each.saved,
              worked: each.worked,
            });
          }
        }
      }
      setTextOrigin(doc, Object.keys(pages), "checked-document");
      const sum = (pick: (formulas: FormulaCheck) => number) =>
        checked.reduce((total, each) => total + pick(each.formulas), 0);
      writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
        documentId: document.id,
        documentName: name,
        pages,
        claims: null,
        comments: false,
        workbook: {
          sheet: chosen.allSheets ? "" : (checked[0]?.sheet.name ?? ""),
          range: range ? rangeName(range) : null,
          formulaBlocks,
          typedBlocks,
          ...(Object.keys(cells).length > 0 && { cells }),
          checked: sum((formulas) => formulas.checked),
          unsaved: sum((formulas) => formulas.unsaved),
          unchecked: sum((formulas) => formulas.unchecked),
          differs,
        },
        ...(Object.keys(sheetTexts).length > 0 && { sheets: sheetTexts }),
      });
    });
    return { ok: true, targetId, documentId: document.id };
  }

  /**
   * Copies the results of `fromMindId`'s checked lines onto the same lines of `toMindId`, a later
   * version of the same file (#3412). A result goes only to a line whose claim and what frames it
   * read as what the result stands on, as the result keeps it (`standsOn`): a table row with its
   * headings, caption and section label, a deck's line with its slide, a line with what frames it
   * in the Note. One whose heading changed ("2025" to "2026") since, in either Note, is checked
   * again. Whether each result still stands is the check's to decide (`readingOf`), as it decides
   * for Check this Note. Returns how many took one.
   */
  function carryChecks(fromMindId: string, toMindId: string): number {
    const landed = content.read(fromMindId, (blocks) => {
      const byJudged = new Map<string, ClaimCheckAttributes[]>();
      const seen = new Set<string>();
      for (const { check } of markedSentences(blocks)) {
        const judged = check.judgedWith?.file;
        if (seen.has(check.id) || !judged || !LANDED.has(check.state)) continue;
        seen.add(check.id);
        byJudged.set(judged, [...(byJudged.get(judged) ?? []), check]);
      }
      return byJudged;
    });
    const fromVer = content.readSettings(fromMindId, readVerification);
    const fromCheck = content.readSettings(fromMindId, readMindCheck);
    const fromSkippedByCell = new Map<string, Set<string>>();
    if (fromVer && isPerCellWorkbook(fromVer) && fromCheck?.skipped?.length) {
      const fromCells = fromVer.workbook?.cells;
      for (const entry of fromCheck.skipped) {
        const parsed = parseWorkbookSkipKey(entry);
        const cellRef = parsed ? fromCells?.[parsed.blockId] : undefined;
        // A skip kept by the rows it was read by carries, as a figure does, by its whole-sheet key
        // kept beside it (#3986).
        if (!parsed?.basisHash || !cellRef) continue;
        const cellKey = `${cellRef}\u0000${parsed.sentenceIndex}`;
        let set = fromSkippedByCell.get(cellKey);
        if (!set) {
          set = new Set();
          fromSkippedByCell.set(cellKey, set);
        }
        set.add(parsed.basisHash);
      }
    }
    const to = verificationOf(toMindId);
    let carriedSkips: string[] = [];
    const carried = content.edit(toMindId, (blocks) => {
      const tableCache = createTableCache();
      const resolvedTo = isPerCellWorkbook(to)
        ? resolveWorkbookBasisForCarry(
            workbookTablesFromBlocks(blocks, to),
            to.sheets,
            fromSkippedByCell,
            importedSheetPages(to.pages),
          )
        : undefined;
      if (resolvedTo) carriedSkips = [...resolvedTo.validSkipKeys];
      const taken = new Map<string, number>();
      let count = 0;
      for (const sentence of everySentence(blocks, { headings: true })) {
        const judged = judgedWithOf(sentence, to, undefined, resolvedTo, tableCache);
        const at = taken.get(judged) ?? 0;
        const check = landed.get(judged)?.[at];
        if (!check) continue;
        taken.set(judged, at + 1);
        markSentence(sentence.element, sentence.from, sentence.to, {
          ...check,
          id: randomUUID(),
        });
        count++;
      }
      return count;
    });
    if (carriedSkips.length > 0) {
      content.editSettings(toMindId, (settings) => {
        const previous = readMindCheck(settings);
        writeMindCheck(settings, {
          at: previous?.at ?? fromCheck?.at ?? options.now().toISOString(),
          sentences: previous?.sentences ?? carried,
          stop: previous?.stop ?? null,
          skipped: [...new Set([...(previous?.skipped ?? []), ...carriedSkips])],
          unexamined: previous?.unexamined ?? [],
          ...(previous?.unchecked && { unchecked: previous.unchecked }),
          ...(previous?.uncheckedBlocks && { uncheckedBlocks: previous.uncheckedBlocks }),
        });
      });
    }
    return carried;
  }

  /**
   * A file read as pages or slides, each block of its check recording the page it is on. A Word
   * file is read as the Library reads it, its sections its pages.
   */
  async function makePagesCheck(document: Document, expectedHash: string): Promise<FileCheckMade> {
    if (!(await textRead(document.id))) {
      const now = options.document(document.id);
      if (now.status === "no-text") return { ok: false, reason: "no-text" };
      const locked = now.failure?.reason === "password-protected";
      return { ok: false, reason: locked ? "password-protected" : "unreadable" };
    }
    const current = options.document(document.id);
    if (current.contentHash !== expectedHash) return { ok: false, reason: "unreadable" };
    const { name, kind } = current;
    // A Markdown file keeps its own shape: its headings are headings, not "#" in a paragraph (#2771).
    const markdown = kind === "markdown";
    const slides = markdown ? null : await options.readSlides(document.id);
    // A Word file keeps its headings, lists and tables, as its import did (#110); it has no pages.
    const word = markdown || slides ? null : await options.readWordBlocks(document.id);
    const read = slides || word ? null : await readUnits(document.id, expectedHash);
    if (!slides && !word && !read) return { ok: false, reason: "unreadable" };
    const pages = read ? pagesOf(read.units) : [];
    const found = markdown
      ? []
      : slides
        ? slideBlocks(slides)
        : word
          ? word.structure.blocks.map((node) => ({ node, pages: [] }))
          : documentBlocks(
              pages,
              await options.readTables(document.id),
              scannedOf(read?.units ?? []),
            );
    if (markdown) {
      if (!pages.some((each) => each.text.trim() !== "")) return { ok: false, reason: "no-text" };
    } else if (found.length === 0) return { ok: false, reason: "no-text" };
    if (options.document(document.id).contentHash !== expectedHash) {
      return { ok: false, reason: "unreadable" };
    }

    const targetId = options.createCheck(document.id, expectedHash);
    content.edit(targetId, (blocks) => {
      const doc = blocks.doc;
      if (!doc) return;
      const nodes = markdown
        ? markdownToBlocks(pages.map((each) => each.text).join("\n\n"))
        : found.map(({ node }) => node);
      const elements = nodes.map((node) => createElement(node));
      const pageByBlock: Record<string, number> = {};
      const record = (element: Y.XmlElement, page: number | undefined) => {
        if (page === undefined) return;
        for (const each of [element, ...element.createTreeWalker(() => true)]) {
          const id = each instanceof Y.XmlElement ? each.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
          if (typeof id === "string") pageByBlock[id] = page;
        }
      };
      blocks.insert(0, elements);
      elements.forEach((element, index) => {
        if (markdown) {
          record(element, pages[0]?.page ?? 1);
          return;
        }
        const shown = found[index]?.pages ?? [];
        record(element, shown[0]);
        // A table over two pages: each row's cells have the page the row is on.
        element.toArray().forEach((row, at) => {
          if (row instanceof Y.XmlElement) record(row, shown[at]);
        });
      });
      // A Word file keeps its package info, tracked changes, comments and node sources so its
      // check can be exported back into the original file with results as Word comments (#110, #4170).
      if (word) {
        startWordImport(
          doc,
          { name, sha256: expectedHash, size: word.size, part: word.part, documentId: document.id },
          "someone-else",
          word.structure.report,
          elements.length,
        );
        recordWordImportProgress(doc, elements.length, elements.length);
        setWordLook(doc, word.structure.look);
        setWordNoteNumbering(doc, word.structure.noteNumbering);
        recordChanges(doc, word.structure);
        if (word.structure.comments.length > 0) {
          const comments = doc.getMap<unknown>(MIND_COMMENTS_FIELD);
          for (const comment of word.structure.comments) comments.set(comment.id, comment);
        }
        for (const element of elements) recordSources(doc, element, word.structure);
      }
      const ids = word
        ? elements.flatMap((element) => {
            const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
            return typeof id === "string" ? [id] : [];
          })
        : Object.keys(pageByBlock);
      setTextOrigin(doc, ids, "checked-document");
      const pictures = slides?.reduce((total, slide) => total + slide.images.length, 0) ?? 0;
      writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
        documentId: document.id,
        documentName: name,
        pages: pageByBlock,
        claims: null,
        comments: word !== null,
        ...(pictures > 0 && { pictures }),
        ...(slides && {
          slides: Object.fromEntries(
            slides.map((slide) => [String(slide.number), slideText(slide)]),
          ),
        }),
      });
    });
    return { ok: true, targetId, documentId: document.id };
  }

  /** A run of the check's document, with the results of an earlier version's carried first. */
  async function run(
    request: FileCheckRequest,
    prepare: PrepareModel,
    unasked: UnaskedOptions,
  ): Promise<UnaskedCheck> {
    const { mindId } = request;
    // Carried only now that the check runs, which says whether each result still stands.
    const carried = unasked.carryFrom ? carryChecks(unasked.carryFrom, mindId) : 0;
    return oneAtATime(request.requestId, mindId, (signal) =>
      verifyClaims(
        request,
        unasked.signal ? AbortSignal.any([signal, unasked.signal]) : signal,
        prepare,
        carried > 0 || unasked.keep === true,
        unasked.reach ?? null,
      ),
    );
  }

  return {
    /**
     * The check document of the Document's version now, its lines written in (#4170): a workbook
     * a sheet at a time, every other file read as pages.
     */
    async makeCheck(input: MakeFileCheckInput): Promise<FileCheckMade> {
      const document = options.document(input.documentId);
      const expectedHash = input.contentHash ?? document.contentHash;
      if (document.contentHash !== expectedHash) return { ok: false, reason: "unreadable" };
      if (document.kind !== "xlsx") return makePagesCheck(document, expectedHash);
      return makeWorkbookCheck(document, expectedHash, {
        sheet: input.sheet,
        range: input.range,
        allSheets: input.allSheets === true,
      });
    },

    /**
     * One press (#4170): names the claims of the check's document and checks them, with the model
     * the window may ask the User about. `cancelCheck(requestId)` stops it; what is done stays.
     */
    async checkTarget(
      request: FileCheckRequest,
      unasked: UnaskedOptions = NO_OPTIONS,
    ): Promise<UnaskedCheck> {
      options.requireMind(request.mindId);
      return run(request, options.prepare, unasked);
    },

    /**
     * The same, with a model used only when nothing need be asked of the User (#3412): an outside
     * agent started it, and background work never asks.
     */
    async checkUnasked(
      mindId: string,
      unasked: UnaskedOptions = NO_OPTIONS,
    ): Promise<UnaskedCheck> {
      if (unasked.signal?.aborted) return { kind: "cancelled" };
      options.requireMind(mindId);
      const ready = await options.prepareUnasked(options.defaultModel());
      if (typeof ready === "string") return { kind: "not-asked", reason: ready };
      if (unasked.signal?.aborted) return { kind: "cancelled" };
      const request = { requestId: randomUUID(), mindId, allDocuments: false, model: null };
      return run(request, async () => ({ ok: true, prepared: ready }), unasked);
    },
  };
}
