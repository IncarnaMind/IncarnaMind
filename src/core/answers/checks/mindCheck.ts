/**
 * Check this Mind (#737): every sentence of a Mind that makes a claim,
 * checked in one run, as Verify checks someone else's PDF (#97).
 *
 * 1. The Mind's sentences are read, as for note health: those in paragraphs,
 *    lists, quotes, headings and Answers, not Questions, nor those the User
 *    keeps as their own view (#1111).
 * 2. The model names the claims among them, leaving out questions and the
 *    User's own opinions (./findClaims), before the run is asked for, so its
 *    estimate counts them (`findMindClaims`), and only once. In "changed"
 *    mode it is shown only the sentences never checked since the last run,
 *    and the checks that need a re-check, or that couldn't be made, are made
 *    again without asking it; with none of those, nothing is sent and the
 *    plan says so (`unchanged`). "All" mode checks every marked sentence
 *    again, and names claims only among the sentences never marked or
 *    skipped. In "added" mode only the checks that Documents added since
 *    could change are made again, each in the scope it used (#993).
 * 3. Each claim gets a "checking" mark at once, then its result, as Check
 *    against Documents gives it (./runChecks).
 * 4. The run is recorded in the Mind's settings (`MindCheckRun`): when, how
 *    many sentences have a check, and which sentences make no claim, so the
 *    next run doesn't send them again.
 */

import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { citedCases } from "../../../shared/caseCitations";
import { checkedSentence } from "../../../shared/claimChecks";
import { partsToCheck } from "../../../shared/claimParts";
import { ANALYSIS_REASONS } from "../../../shared/figureChecks";
import { versionsWithLibrary } from "../../../shared/libraryFacts";
import { lineKeys, readMindCheck, sentenceKey } from "../../../shared/mindCheck";
import { mindModelOf } from "../../../shared/mindModel";
import { mindScopeIn } from "../../../shared/mindScope";
import { fingerprintOfBlocks } from "../../../shared/mindState";
import { isOpinion, readOpinionSentences, resolveOpinions } from "../../../shared/opinions";
import { readRecordCiteChoices } from "../../../shared/recordCiteChoices";
import { hasWords } from "../../../shared/sentences";
import { judgesUnreliably } from "../../../shared/smallModel";
import { type Verification, verificationOf } from "../../../shared/verification";
import type { ResolvedWorkbookBasis } from "../../../shared/workbookTable";
import type {
  ChatModelChoice,
  CheckMindMode,
  CheckMindResult,
  CitedQuote,
  ClaimCheckAttributes,
  ClaimPartPlan,
  DocumentsAddedSince,
  ExternalService,
  FindMindClaimsResult,
  MindCheckEarly,
  MindCheckPlan,
  NoteCheckRunningEvent,
  RunningCheckAction,
  RunningNoteCheck,
  RunStop,
  SearchScope,
  TextStretch,
} from "../../api";
import { CHART_NODE } from "../../api";
import { InvalidInputError, isRecord } from "../../errors";
import { isLeftOut } from "../../leftOut";
import { type LibraryLists, libraryVersion } from "../../library/lists";
import type { MindContent } from "../../mindContent";
import { parseMindId } from "../../minds";
import { type CheckVerdictSummary, verdictSummaryOfMarks } from "../../ownAiUsage";
import type { PreparedChatModel } from "../../providers/chat";
import { recordCiteSpans } from "../../recordCites/parser";
import { skippedIn, withBlockTextKeys } from "../../referenceChecks/list";
import { type Slots, slots } from "../../runs/stop";
import type { CheckOutcome } from "../../usageEvents";
import { recordFinishedMindCheck, settleBuiltInSelection, settledByWall } from "./builtInWall";
import { parseBlockIds, parseCheckMind, parseFigureIds, parseMode } from "./mindCheckParse";
import { onlyHeadingLines } from "./wholeCheckable";

export { parseFigureIds } from "./mindCheckParse";

import { wallCheckText } from "./builtInWallText";
import { askedIn, askedOf, checkingMark } from "./checkingMark";
import {
  admitOutsideCheckDocuments,
  markReaderFor,
  sentenceHasUserLibraryMark,
} from "./chosenScopeReach";
import type { CheckedCitation } from "./claimCheck";
import type { DecisionReader } from "./decisionFirst";
import { sortedByDecision } from "./decisionSort";
import type { DocumentsSince } from "./documentsSince";
import { cellHeadings, givenLayouts, inValueCell, type TableLayouts } from "./figureOccurrences";
import { type ClaimsFound, claimsAmong } from "./findClaims";
import type { Searched } from "./judgedOutside";
import { liveSortGate } from "./liveSortGate";
import { withoutMailThread } from "./mailThread";
import { recordOpinions, type SortedSentence } from "./opinions";
import {
  type OutsideWallGate,
  type OutsideWallOmit,
  outsideWallOmit,
  walledLinesToSettle,
} from "./outsideWall";
import { rowCoveredFor } from "./rowResults";
import { checkRunOf } from "./runCheck";
import {
  type ChecksRun,
  claimsAtOnce,
  earlierOf,
  earlyChecks,
  type QueuedClaim,
  type RunChecksOptions,
  readingsFirst,
  runChecks,
  settleUnfinishedCheck,
} from "./runChecks";
import {
  checkText,
  everySentence,
  keptAsView,
  type MarkedSentence,
  markedSentences,
  markSentence,
  marksASourceName,
  noteTextOf,
  recordCiteParagraphs,
  recordPlaceOf,
  type SelectedSentence,
  sourceNamesIn,
  topLevelBlockId,
  unmarkSourceNames,
} from "./sentences";
import {
  deckSaidOf,
  framingReader,
  isPerCellWorkbook,
  judgedWithOf,
  liveSheetFramingText,
  liveSheetText,
  readingOf,
  resolveWorkbookBasisFromBlocks,
  sheetSaidOf,
} from "./standing";
import { unitsCacheFor, unitsGiven } from "./unitLinesAbove";
import type { MindCheckScope, VerifyOptions } from "./verify";
import { createTableCache, type TableCache, tableClaim } from "./verifyTables";
import { widerRun } from "./widerRun";

export type NotAskedReason =
  | "not-ready"
  | "consent-needed"
  | "local-mode"
  /** The Note is checked against Documents the agent may not read. */
  | "beyond-reach"
  | "no-documents";

/** Ends an outside agent's Check before anything is sent. */
class NotAsked extends Error {
  constructor(readonly reason: NotAskedReason) {
    super(reason);
  }
}

/** Summary of one finished `checkMind` run, for `check_run` usage tracking (#4048). */
export interface MindCheckUsage {
  outcome: CheckOutcome;
  durationMs: number;
  verdicts: CheckVerdictSummary;
}

/** A Note's Check run for an outside agent (see `checkOutside`), or why nothing was sent. */
export type OutsideCheck =
  | { asked: false; reason: NotAskedReason }
  | { asked: true; result: CheckMindResult; usage?: MindCheckUsage };

export interface MindCheckOptions extends RunChecksOptions {
  content: Pick<MindContent, "read" | "edit" | "readSettings" | "editSettings">;
  wallGateFor?(mindId: string): OutsideWallGate | null;
  /** The Mind's own title; empty when it has none. */
  mindTitle?(mindId: string): string;
  modelInUse(own: ChatModelChoice | null): ChatModelChoice | null;
  prepare: VerifyOptions["prepare"];
  /** The model, prepared with nothing asked of the User, or why it can't be used so. */
  prepareUnasked(choice: ChatModelChoice | null): Promise<PreparedChatModel | NotAskedReason>;
  unread: VerifyOptions["unread"];
  recordUnread: VerifyOptions["recordUnread"];
  scopeOf(mindId: string, allDocuments: boolean): MindCheckScope;
  /** Resolves a chosen Search scope into the live Document ids it covers (#4275). */
  resolveScope?(scope: SearchScope, mindId?: string | null): string[] | null;
  /** Settles once `scopeOf` can tell every copy of the file a Note was imported from, or `stop` aborts (#2216). */
  evidenceReady(stop: AbortSignal, mindId: string, allDocuments: boolean): Promise<void>;
  /**
   * Settles once none of the Documents `scopeOf` takes is still being read, or after a while
   * (#3906): false when `stop` aborted it, or the core closed.
   */
  documentsRead(stop: AbortSignal, mindId: string, allDocuments: boolean): Promise<boolean>;
  /** The Folder the Mind is in; null for none. */
  mindFolder(mindId: string): string | null;
  /** What the Citations quote, each Document named as it is now. */
  citedNow(cited: readonly CitedQuote[]): CheckedCitation[];
  /** Each live Document's version now, for which checks need a re-check. */
  documentVersions(): ReadonlyMap<string, string>;
  /** The Library's lists on this Note's side of the Folder walls (#2525). */
  libraryLists?(mindId: string | null): LibraryLists;
  searched: Searched;
  /** The checks Documents added or changed since could change. */
  documentsSince: DocumentsSince;
  settleStopped(mindId: string, request: string): void;
  track(
    requestId: string,
    mindId: string,
    action?: RunningCheckAction,
  ): { signal: AbortSignal; done(): void };
  isRunning(requestId: string): boolean;
  /** Emitted when a Note Check starts, changes phase, or finishes so every open window follows it (#3937). */
  onRunning?(event: NoteCheckRunningEvent): void;
  /** Throws unless the Mind exists and this version may write to it. */
  requireMind(mindId: string): void;
  /** What a check reads of the Library as it runs, as text that differs whenever that does. */
  libraryState(): string;
  /** The run's sentences checked before it marks them, for the window to draw (#1624). */
  checkingEarly(event: MindCheckEarly): void;
  /**
   * The decision model that reads a run's sentences first, for a run whose AI model runs on
   * `service`; null: none reads now.
   */
  decision?(service: ExternalService | null): Promise<DecisionReader | null>;
  /** A sentence's reading by that model, in front of its check (#3118). */
  firstReading?: Parameters<typeof readingsFirst>[0];
  /** Whether usage data is being collected right now, checked at start and finish (#4048). */
  usageEnabled?(): boolean;
  /** The core's lifetime: aborts on quit so interrupted checks never emit usage data (#4048). */
  lifetime?: AbortSignal;
  /** Called when a User-started button `checkMind` finishes, for `check_run` usage data (#4048). */
  onCheckRun?(run: MindCheckUsage): void;
}

/** What a run sends: sentences to find the claims among, and sentences whose checks are made again. */
interface Sending {
  fresh: SelectedSentence[];
  again: SelectedSentence[];
  /**
   * The keys the run's skipped list keeps to: a sentence that could make a claim now, by its words
   * or with its Block, and any line with its Block.
   */
  keys: Set<string>;
  skipped: Set<string>;
  /** In "added" mode, the checks to make again in every Document, as they were made. */
  widened: Set<SelectedSentence>;
  /** For an outside agent's Check, sentences marked by the User's own Library check that it may not overwrite (#2525). */
  userOwned: Set<SelectedSentence>;
  /** In "changed" mode, when each check that still holds was made. */
  held: string[];
  blocked: number;
}

export function createMindCheck(options: MindCheckOptions) {
  /** The Note each Check request keeps, and the window it belongs to (#2240). */
  interface CheckHold {
    requestId: string;
    clientId: string | null;
    /** Its claims run is on: at its end the hold goes back to the window, for the watch that follows. */
    running: boolean;
    /** The window went while the run was on: no watch will follow, so the claims end frees the Note. */
    windowGone: boolean;
    /** Current visible action while held, emitted continuously across phases (#3937). */
    action: RunningCheckAction;
    /** Ends its wait for the Documents to be read (`waitForCheckDocuments`), while it waits. */
    waiting?: AbortController;
  }

  /**
   * The Note each Check request keeps from its planning until it runs or is dropped, and the
   * window that keeps it (#2240).
   */
  const checking = new Map<string, CheckHold>();
  const activeUsage = new Set<() => void>();
  const { content } = options;

  const release = (requestId: string) => {
    for (const [mindId, held] of checking)
      if (held.requestId === requestId) {
        held.waiting?.abort();
        checking.delete(mindId);
        options.onRunning?.({ mindId, requestId, action: held.action, running: false });
      }
  };

  const modelOf = (mindId: string): ChatModelChoice | null =>
    options.modelInUse(
      content.readSettings(mindId, (settings) => (settings.doc ? mindModelOf(settings.doc) : null)),
    );

  /**
   * What the model named among each Mind's sentences, by key: the ask before
   * a run counts the claims exactly, and neither Check nor a later run sends a
   * sentence to be sorted again (#973).
   */
  const sorted = new Map<string, Map<string, readonly ClaimPartPlan[]>>();

  async function sort(
    mindId: string,
    proposedFresh: readonly SelectedSentence[],
    prepared: PreparedChatModel,
    decision: DecisionReader | null,
    signal: AbortSignal,
    along?: {
      slots: Slots;
      /** Hears a sentence's parts as the sort names them, before it ends. */
      named(sentence: SelectedSentence, parts: readonly ClaimPartPlan[]): void;
    },
    attempt = 0,
  ): Promise<
    | {
        kind: "found";
        claims: SelectedSentence[];
        left: SortedSentence[];
        undecided: SelectedSentence[];
      }
    | Exclude<ClaimsFound, { kind: "found" }>
  > {
    const gate = options.wallGateFor?.(mindId) ?? null;
    const fresh = gate ? proposedFresh.filter((line) => !settledByWall(line, gate)) : proposedFresh;
    const known = sorted.get(mindId) ?? new Map<string, readonly ClaimPartPlan[]>();
    sorted.set(mindId, known);
    for (const sentence of fresh) {
      if (sentence.element.nodeName === CHART_NODE)
        known.set(sentence.text, [{ kind: "fact", span: { start: 0, end: sentence.text.length } }]);
    }
    const unsorted = fresh.filter((sentence) => !known.has(sentence.text));
    const omit = content.read(mindId, (blocks) =>
      outsideWallOmit(blocks, options.wallGateFor?.(mindId) ?? null),
    );
    const grids = givenLayouts(omit?.elements);
    const live = liveSortGate(mindId, content, options.wallGateFor, fresh, omit);
    const partsOf = (sentence: SelectedSentence, said: readonly ClaimPartPlan[]) => {
      const { claim } = checkText(sentence, grids);
      // A sort that names nothing in a value cell would leave its figure out unchecked, so the
      // cell is checked whole (#2447). A sentence with a figure is checked whatever the sort calls
      // it, as Verify's is.
      return said.length === 0 && inValueCell(sentence.figures)
        ? [{ kind: "fact" as const, span: { start: 0, end: claim.length } }]
        : partsToCheck(claim, said, sentence.figures ?? [], sentence.projection);
    };
    if (unsorted.length > 0) {
      const heard = new Set<number>();
      const texts = unsorted.map((sentence) => ({
        text: checkText(sentence, grids).claim,
        ...cellHeadings(sentence.element, grids),
      }));
      const hears = along && {
        slots: along.slots,
        named: (index: number, said: readonly ClaimPartPlan[]) => {
          const sentence = unsorted[index];
          // Sentences of the same words share one inventory, which only the whole reply settles.
          if (!sentence || heard.has(index)) return;
          heard.add(index);
          if (unsorted.filter((each) => each.text === sentence.text).length > 1) return;
          along.named(sentence, partsOf(sentence, said));
        },
      };
      // A decision model in use sorts (#3334); where it can't, the AI model does, as with none.
      const found =
        (decision &&
          (await sortedByDecision(live.decision(decision), texts, signal, hears?.named))) ??
        (await claimsAmong(live.model(prepared), texts, "own", signal, hears));
      if (live.changed()) {
        return attempt < 2
          ? sort(mindId, proposedFresh, prepared, decision, signal, along, attempt + 1)
          : { kind: "cancelled" };
      }
      if (found.kind !== "found") return found;
      for (const [index, sentence] of unsorted.entries()) {
        if (found.undecided.has(index)) continue;
        const said = found.parts.get(index);
        if (said === undefined) continue;
        const parts = partsOf(sentence, said);
        const earlier = known.get(sentence.text);
        if (
          parts.some((part) => part.kind === "fact") ||
          earlier === undefined ||
          !earlier.some((part) => part.kind === "fact")
        )
          known.set(sentence.text, parts);
      }
    }
    const sentences = fresh.flatMap((sentence): SortedSentence[] => {
      const parts = known.get(sentence.text);
      return parts === undefined ? [] : [{ ...sentence, parts }];
    });
    content.edit(mindId, (blocks) => recordOpinions(blocks, sentences));
    options.retainEvidence(mindId);
    const named = (parts: readonly ClaimPartPlan[]) => parts.some((part) => part.kind === "fact");
    // A sentence no reply decided isn't taken to make no claim: one that writes a figure, cites a
    // source or the record, or names a court decision is checked all the same, its check naming
    // its parts (#2447).
    const asserts = (sentence: SelectedSentence) => {
      const words = noteTextOf(sentence);
      return (
        (sentence.figures?.length ?? 0) > 0 ||
        sentence.cited.length > 0 ||
        recordCiteSpans(words).length > 0 ||
        citedCases(words).length > 0
      );
    };
    return {
      kind: "found",
      claims: fresh.filter((sentence) => {
        const parts = known.get(sentence.text);
        return parts === undefined ? asserts(sentence) : named(parts);
      }),
      left: sentences.filter((sentence) => !named(sentence.parts)),
      undecided: fresh.filter((sentence) => !known.has(sentence.text) && !asserts(sentence)),
    };
  }

  const everywhere = (allDocuments: boolean, { fresh, again, widened }: Sending) =>
    allDocuments ||
    (fresh.length === 0 && again.length > 0 && again.every((each) => widened.has(each)));

  function sentencesForFigures(
    sentences: readonly SelectedSentence[],
    marks: ReturnType<typeof markedSentences>,
    ids: readonly string[],
  ): SelectedSentence[] {
    const selected = new Set(ids);
    const result: SelectedSentence[] = [];
    for (const sentence of sentences) {
      if (!sentence.figures?.some((figure) => selected.has(figure.id))) continue;
      const candidates = marks.flatMap((mark) => {
        if (
          !mark.check.figures?.some(
            (figure) =>
              selected.has(figure.id) &&
              sentence.figures?.some((current) => current.id === figure.id),
          )
        )
          return [];
        const owner = sentences.find(
          (each) => each.element === mark.element && each.from < mark.to && each.to > mark.from,
        );
        if (
          !owner ||
          !mark.check.figures.some(
            (figure) =>
              figure.locator.kind === "text" && figure.locator.from.blockId !== owner.blockId,
          )
        )
          return [];
        const rowClaim = tableClaim(owner);
        return rowClaim !== null && rowClaim !== "not-a-claim" ? [owner] : [];
      });
      const owner = candidates.length === 1 ? candidates[0] : undefined;
      const row =
        owner?.element.parent instanceof Y.XmlElement ? owner.element.parent.parent : null;
      const routed =
        owner &&
        !isLeftOut(sentence.element) &&
        row instanceof Y.XmlElement &&
        row.nodeName === "tableRow"
          ? {
              ...owner,
              figures: sentences
                .filter(
                  (each) =>
                    each.element.parent instanceof Y.XmlElement &&
                    each.element.parent.parent === row,
                )
                .flatMap((each) => each.figures ?? []),
            }
          : sentence;
      if (
        !result.some(
          (each) =>
            each.element === routed.element && each.from === routed.from && each.to === routed.to,
        )
      )
        result.push(routed);
    }
    return result;
  }

  /**
   * The sentences a run in `mode` sends now. `reach`: an outside agent's Check (`check`), for which
   * a result resting on a Document it doesn't reach is checked again, unless the User's wider
   * check made it, which is the User's to run.
   */
  function sending(
    mindId: string,
    mode: CheckMindMode,
    figureIds: readonly string[] | null = null,
    blockIds: readonly string[] | null = null,
    reach: ReadonlySet<string> | null = null,
    outsideLists: LibraryLists | null = null,
  ): Sending {
    const skipped = content.read(mindId, skippedIn);
    const gate = options.wallGateFor?.(mindId) ?? null;
    const versions = options.documentVersions();
    const userVersions = versionsWithLibrary(
      versions,
      options.libraryLists ? libraryVersion(options.libraryLists(mindId)) : null,
    );
    const agentVersions = versionsWithLibrary(
      versions,
      reach && outsideLists ? libraryVersion(outsideLists) : null,
    );
    const folderId = options.mindFolder(mindId);
    const scope = content.readSettings(mindId, mindScopeIn);
    const title = options.mindTitle?.(mindId) ?? "";
    const added = mode === "added" ? options.documentsSince.now(mindId) : null;
    return content.read(mindId, (blocks) => {
      const theUsers = readingOf(blocks, {
        versions: userVersions,
        folderId,
        scope,
        reach: null,
        title,
      });
      const theAgents = reach
        ? readingOf(blocks, { versions: agentVersions, folderId, scope, reach, title })
        : theUsers;
      const shownOf = (sentence: SelectedSentence, check: ClaimCheckAttributes) =>
        markReaderFor(check, reach, options.resolveScope, mindId, theUsers, theAgents).ofSentence(
          sentence,
          check,
        );
      // Every sentence is read; the one count decides which have a check to make, whatever makes a claim (#1909).
      const every = everySentence(blocks, { noteHeadings: true });
      // A write's Check reads only that write's Blocks; the rest of the Note is the Note's own Check's.
      const inWrite = blockIds === null ? null : new Set(blockIds);
      const inReach = inWrite
        ? every.filter((sentence) => inWrite.has(topLevelBlockId(sentence)))
        : withoutMailThread(blocks, every);
      const inConsideration = figureIds
        ? inReach
        : inReach.filter(({ element }) => !isLeftOut(element));
      const sentences = gate
        ? inConsideration.filter((line) => !settledByWall(line, gate))
        : inConsideration;
      const opinions = blocks.doc ? resolveOpinions(every, readOpinionSentences(blocks.doc)) : [];
      // A run keeps what makes no claim by its words, which a value cell can share with another
      // sentence or hold from a run before #2447: its figure is checked all the same.
      const leftOut = (sentence: SelectedSentence) =>
        (lineKeys(sentence.blockId, sentence.text).some((key) => skipped.has(key)) &&
          !inValueCell(sentence.figures)) ||
        isOpinion(opinions, sentence);
      // Any line left out with its Block stays so, a claim or not, for its entry's count (#4244).
      const keys = withBlockTextKeys(
        blocks,
        every.flatMap(({ blockId, text, figures }) =>
          lineKeys(blockId, text, Boolean(figures?.length) || hasWords(text)),
        ),
      );
      const wallCandidates = inConsideration.filter(
        (line) => !figureIds || line.figures?.some((figure) => figureIds.includes(figure.id)),
      );
      const blocked = gate
        ? walledLinesToSettle(
            wallCandidates,
            (line) => !settledByWall(line, gate) || (!figureIds && leftOut(line)),
            gate,
            (line, check) => theUsers.ofSentence(line, check).state !== "needs-recheck",
          ).length
        : 0;
      const widened = new Set<SelectedSentence>();
      const userOwned = new Set<SelectedSentence>();
      if (onlyHeadingLines(mindId, figureIds, blockIds, inReach))
        return { fresh: [], again: [], keys, skipped, widened, userOwned, held: [], blocked: 0 };
      const marks = markedSentences(blocks);
      const markOf = (sentence: SelectedSentence) =>
        marks.find(
          (mark) =>
            mark.element === sentence.element && mark.from < sentence.to && mark.to > sentence.from,
        );
      if (figureIds !== null) {
        const known = new Set(
          inConsideration.flatMap((sentence) => sentence.figures?.map((figure) => figure.id) ?? []),
        );
        if (figureIds.some((id) => !known.has(id)))
          throw new InvalidInputError({ key: "error.mindCheck.request" });
        return {
          fresh: [],
          again: sentencesForFigures(sentences, marks, figureIds),
          keys,
          skipped,
          widened,
          userOwned,
          held: [],
          blocked,
        };
      }
      if (mode === "all") {
        const fresh: SelectedSentence[] = [];
        const again: SelectedSentence[] = [];
        for (const sentence of sentences) {
          const mark = markOf(sentence);
          const state = checkedSentence({
            text: sentence.text,
            allLines: true,
            hasFigures: (sentence.figures?.length ?? 0) > 0,
            check: mark ? shownOf(sentence, mark.check) : null,
            skipped: leftOut(sentence),
            kept: keptAsView(marks, sentence),
          });
          if (state.kind === "kept" || state.kind === "checking" || state.kind === "not-claim") {
            continue;
          }
          if (reach && sentenceHasUserLibraryMark(marks, sentence)) userOwned.add(sentence);
          if (mark && (askedOf(mark.check, sentence) || !hasWords(sentence.text))) {
            again.push(sentence);
            if (mark.check.scope.widened) widened.add(sentence);
          } else fresh.push(sentence);
        }
        return { fresh, again, keys, skipped, widened, userOwned, held: [], blocked };
      }
      const fresh: SelectedSentence[] = [];
      const again: SelectedSentence[] = [];
      const held: string[] = [];
      const inCheckedRow = rowCoveredFor(blocks, skipped, theUsers);
      for (const sentence of sentences) {
        const mark = markOf(sentence);
        if (!mark && inCheckedRow(sentence.element)) continue;
        if (added) {
          if (!mark || !added.has(mark.check.id)) continue;
          again.push(sentence);
          if (mark.check.scope.widened) widened.add(sentence);
          if (reach && sentenceHasUserLibraryMark(marks, sentence)) userOwned.add(sentence);
          continue;
        }
        const shown = mark ? shownOf(sentence, mark.check) : null;
        const state = checkedSentence({
          text: sentence.text,
          allLines: true,
          hasFigures: (sentence.figures?.length ?? 0) > 0,
          check: shown,
          skipped: leftOut(sentence),
          kept: keptAsView(marks, sentence),
        });
        // An Analysis's figure no check can change (#2378): not worked out again, or its record
        // gone. Nor can a sentence Supported, not yet cited (#3019): checked again, it would ask
        // the same question for the same answer. A mark an older version stored as Not checked,
        // found elsewhere, holds no verdict, so it is checked again. An edit of the sentence shows
        // it to check again. The assistant's own conclusion beside its supported facts, and a
        // Library sentence its lists can't settle (#2525), are settled too until the sentence or
        // Library changes.
        const settled =
          shown?.state === "not-checked" &&
          (ANALYSIS_REASONS.has(shown.reason) ||
            shown.reason === "assistant-conclusion" ||
            shown.reason === "library-unsettled" ||
            shown.reason === "too-long" ||
            (shown.reason === "found-elsewhere" && mark?.check.state !== "not-checked"));
        if (mark && settled) {
          held.push(mark.check.checkedAt);
          continue;
        }
        if (state.kind === "to-check") {
          if (reach && sentenceHasUserLibraryMark(marks, sentence)) userOwned.add(sentence);
          if (state.fresh || (!askedOf(mark?.check, sentence) && hasWords(sentence.text)))
            fresh.push(sentence);
          else {
            again.push(sentence);
            if (mark?.check.scope.widened) widened.add(sentence);
          }
          continue;
        }
        if (state.kind !== "covered" || !mark) continue;
        held.push(mark.check.checkedAt);
      }
      return { fresh, again, keys, skipped, widened, userOwned, held, blocked };
    });
  }

  function unchangedSince(mindId: string, held: readonly string[]): string | null {
    const oldest = held.filter((at) => at !== "").sort()[0];
    return oldest ?? content.readSettings(mindId, readMindCheck)?.at ?? null;
  }

  function plan(
    mindId: string,
    mode: CheckMindMode,
    allDocuments: boolean,
    figureIds: readonly string[] | null = null,
    blockIds: readonly string[] | null = null,
  ): MindCheckPlan {
    const sent = sending(mindId, mode, figureIds, blockIds);
    if (sent.fresh.length + sent.again.length === 0 && sent.blocked === 0 && sent.held.length > 0) {
      return { kind: "unchanged", since: unchangedSince(mindId, sent.held) };
    }
    const { fresh, again } = sent;
    if (fresh.length + again.length + sent.blocked === 0) return { kind: "nothing" };
    const { empty, folderId, reading } = options.scopeOf(mindId, everywhere(allDocuments, sent));
    if (empty) return empty;
    return {
      kind: "ready",
      sentences: fresh.length + again.length + sent.blocked,
      findsClaims: fresh.length > 0,
      inFolder: folderId !== null && sent.widened.size === 0,
      model: modelOf(mindId),
      ...(reading > 0 && { reading }),
    };
  }

  async function findClaims(
    input: ReturnType<typeof parseCheckMind>,
    signal: AbortSignal,
  ): Promise<FindMindClaimsResult> {
    const { mindId, mode } = input;
    const sent = sending(mindId, mode, input.figureIds, input.blockIds);
    const { fresh, again, blocked } = sent;
    if (fresh.length + again.length === 0) {
      if (blocked === 0) return { kind: "nothing" };
      const { empty } = options.scopeOf(mindId, everywhere(input.allDocuments, sent));
      return empty ?? { kind: "found", claims: blocked };
    }
    const { empty } = options.scopeOf(mindId, everywhere(input.allDocuments, sent));
    if (empty) return empty;
    const ready = await options.prepare(input.model ?? modelOf(mindId));
    if (!ready.ok) return ready.result;
    if (signal.aborted) return { kind: "cancelled" };
    const decision = (await options.decision?.(ready.prepared.provider.service)) ?? null;
    const found = await sort(mindId, fresh, ready.prepared, decision, signal);
    if (found.kind !== "found") return found;
    const currentGate = options.wallGateFor?.(mindId) ?? null;
    const currentBlocked = currentGate
      ? sending(mindId, mode, input.figureIds, input.blockIds).blocked
      : 0;
    const claims =
      found.claims.filter((line) => !settledByWall(line, currentGate)).length +
      again.filter((line) => !settledByWall(line, currentGate)).length +
      currentBlocked;
    return claims === 0 ? { kind: "nothing" } : { kind: "found", claims };
  }

  const unasked = async (choice: ChatModelChoice | null) => {
    const prepared = await options.prepareUnasked(choice);
    if (typeof prepared === "string") throw new NotAsked(prepared);
    return { ok: true as const, prepared };
  };

  /** `reach`: for an outside agent's Check, the Documents the agent may read (see `checkOutside`). */
  async function check(
    input: ReturnType<typeof parseCheckMind>,
    signal: AbortSignal,
    reach?: ReadonlySet<string>,
    outsideLists?: LibraryLists,
  ): Promise<CheckMindResult> {
    const { mindId, requestId, mode } = input;
    let settled = settleBuiltInSelection(options, input);
    // An earlier check's mark on a sentence that only names its source goes: none reads it now (#3093).
    if (content.read(mindId, (blocks) => marksASourceName(blocks, sourceNamesIn(blocks))))
      content.edit(mindId, (blocks) => unmarkSourceNames(blocks, sourceNamesIn(blocks)));
    const sent = sending(
      mindId,
      mode,
      input.figureIds,
      input.blockIds,
      reach ?? null,
      outsideLists ?? null,
    );
    const { fresh, again, keys, skipped, widened } = sent;
    if (fresh.length + again.length === 0) {
      if (settled === 0) return { kind: "nothing" };
      const unexamined = new Set(content.readSettings(mindId, readMindCheck)?.unexamined ?? []);
      recordFinishedMindCheck(options, mindId, input, keys, skipped, unexamined, null);
      return { kind: "checked", sentences: settled, checked: 0, smallModel: false, stop: null };
    }
    await options.evidenceReady(signal, mindId, everywhere(input.allDocuments, sent));
    if (signal.aborted) return { kind: "cancelled" };
    const { empty, check: found } = options.scopeOf(mindId, everywhere(input.allDocuments, sent));
    if (empty) return empty;
    let scope = found;
    if (reach) {
      const admitted = admitOutsideCheckDocuments(found, reach, options.searched, sent);
      if (!admitted.ok) throw new NotAsked(admitted.reason);
      scope = admitted.check;
    }
    const wide = widened.size > 0 ? options.scopeOf(mindId, true).check : scope;
    const scopeFor = (claim: SelectedSentence) => (widened.has(claim) ? wide : scope);
    const ready = reach
      ? await unasked(input.model ?? modelOf(mindId))
      : await options.prepare(input.model ?? modelOf(mindId));
    if (!ready.ok) return ready.result;
    if (signal.aborted) return { kind: "cancelled" };

    const decision = (await options.decision?.(ready.prepared.provider.service)) ?? null;
    const atOnce = claimsAtOnce(ready.prepared);
    const limit = slots(atOnce);
    const width = widerRun(ready.prepared, limit, atOnce, fresh.length + again.length);
    const run: ChecksRun = {
      mindId,
      requestId,
      scope: scope.scope,
      prepared: width.prepared,
      ...(reach && { outside: true, ...(outsideLists && { outsideLists }) }),
      ...(decision &&
        options.firstReading && {
          readFirst: readingsFirst(options.firstReading, decision, mindId),
        }),
      signal,
    };
    const early = earlyChecks(
      options.claimCheck,
      run,
      limit,
      checkRunOf(options, ready.prepared, signal, mindId).record,
    );
    const nowOf = (blocks: Y.XmlFragment) => {
      const every = everySentence(blocks, { noteHeadings: true });
      const inWrite = input.blockIds === null ? null : new Set(input.blockIds);
      const current = inWrite
        ? every.filter((sentence) => inWrite.has(topLevelBlockId(sentence)))
        : every;
      return input.figureIds === null
        ? current
        : sentencesForFigures(current, markedSentences(blocks), input.figureIds);
    };

    interface PlacementSnapshot {
      fingerprint: string;
      gate: OutsideWallGate | null;
      omit?: OutsideWallOmit;
      nowByKey: Map<string, SelectedSentence>;
      marksByElement: Map<Y.XmlElement, MarkedSentence[]>;
      verification: Verification | null;
      tableCache: TableCache;
      /** The Note's own tables, as a model is given them. */
      givenTables: TableCache;
      liveSheets: Record<string, string> | undefined;
      framingSheets: Record<string, string> | undefined;
      resolvedBasis: ResolvedWorkbookBasis | undefined;
      layouts: TableLayouts;
      framing(element: Y.XmlElement): string;
    }

    const sentenceLookupKey = (
      sentence: Pick<SelectedSentence, "blockId" | "text" | "occurrence">,
    ): string => `${sentence.blockId}\u0000${sentence.occurrence}\u0000${sentence.text}`;

    let cachedPlacement: PlacementSnapshot | null = null;
    const snapshotOf = (blocks: Y.XmlFragment): PlacementSnapshot => {
      const fingerprint = fingerprintOfBlocks(blocks);
      const gate = options.wallGateFor?.(mindId) ?? null;
      const omit = outsideWallOmit(blocks, gate);
      const previous = cachedPlacement?.omit?.elements;
      const current = omit?.elements;
      if (
        cachedPlacement?.fingerprint === fingerprint &&
        (previous?.size ?? 0) === (current?.size ?? 0) &&
        (!previous || [...previous].every((element) => current?.has(element)))
      ) {
        cachedPlacement = { ...cachedPlacement, gate, omit };
        return cachedPlacement;
      }
      const nowByKey = new Map<string, SelectedSentence>();
      for (const sentence of nowOf(blocks)) {
        const key = sentenceLookupKey(sentence);
        if (!nowByKey.has(key)) nowByKey.set(key, sentence);
      }
      const marksByElement = new Map<Y.XmlElement, MarkedSentence[]>();
      for (const mark of markedSentences(blocks)) {
        const list = marksByElement.get(mark.element);
        if (list) list.push(mark);
        else marksByElement.set(mark.element, [mark]);
      }
      const verification = blocks.doc ? verificationOf(blocks.doc) : null;
      const tableCache = createTableCache();
      const liveSheets = verification ? liveSheetText(blocks, verification) : undefined;
      const framingSheets = verification ? liveSheetFramingText(blocks, verification) : undefined;
      const resolvedBasis =
        verification && isPerCellWorkbook(verification)
          ? resolveWorkbookBasisFromBlocks(blocks, verification, skipped)
          : undefined;
      cachedPlacement = {
        fingerprint,
        gate,
        ...(omit && { omit }),
        nowByKey,
        marksByElement,
        verification,
        tableCache,
        givenTables: createTableCache(true, omit?.elements),
        liveSheets,
        framingSheets,
        resolvedBasis,
        layouts: givenLayouts(omit?.elements),
        framing: framingReader(options.mindTitle?.(mindId) ?? ""),
      };
      return cachedPlacement;
    };

    /**
     * The mark a claim gets and what its check sends, from the sentence as the Note has it now,
     * found again by its words (the User may have written on while the model named the claims);
     * null once it is gone.
     */
    const placed = (
      placement: PlacementSnapshot,
      claim: SelectedSentence,
      checkedAt: string,
    ): {
      sentence: SelectedSentence;
      mark: ClaimCheckAttributes;
      queued: QueuedClaim;
      /** The sentence carries no check's mark yet. */
      unmarked: boolean;
    } | null => {
      const sentence = placement.nowByKey.get(sentenceLookupKey(claim));
      if (!sentence || settledByWall(sentence, placement.gate)) return null;
      const owners = (placement.marksByElement.get(sentence.element) ?? []).filter(
        (each) => each.from < sentence.to && each.to > sentence.from,
      );
      const sameText = owners.find((each) => askedOf(each.check, sentence))?.check;
      const previousParts = sameText?.parts;
      const priorParts = owners.length === 1 ? owners[0]?.check.parts : undefined;
      const within = scopeFor(claim);
      const mark: ClaimCheckAttributes = checkingMark({
        id: randomUUID(),
        request: requestId,
        action: "check-against-documents",
        providerId: ready.prepared.provider.id,
        modelId: ready.prepared.modelId,
        ...askedIn(sentence),
        scope: within.marked,
        checkedAt,
        ...(reach && { outside: true as const }),
      });
      const {
        verification,
        tableCache,
        givenTables,
        liveSheets,
        framingSheets,
        resolvedBasis,
        layouts,
        framing,
        omit,
      } = placement;
      const rowClaim = sentence.figures?.some(
        (figure) =>
          figure.locator.kind === "text" && figure.locator.from.blockId !== sentence.blockId,
      )
        ? tableClaim(sentence, undefined, givenTables)
        : null;
      const row = rowClaim !== null && rowClaim !== "not-a-claim" ? rowClaim : null;
      // A line of a deck or workbook is judged with its slide or sheet, as the file's check judges it (#3455, #3506).
      const framed = omit
        ? null
        : (deckSaidOf(sentence, verification, tableCache) ??
          sheetSaidOf(sentence, verification, liveSheets, tableCache, framingSheets));
      const own = wallCheckText(sentence, options.mindTitle?.(mindId) ?? "", omit, layouts);
      const said = framed ?? row ?? own;
      mark.judgedWith = framed
        ? { file: judgedWithOf(sentence, verification, skipped, resolvedBasis, tableCache) }
        : {
            framing: framing(sentence.element),
            ...unitsGiven(sentence, said.claim, unitsCacheFor(tableCache)),
          };
      // A row is asked whole, in words that aren't the sentence's.
      const whole = said.claim !== own.claim;
      return {
        sentence,
        mark,
        unmarked: owners.length === 0,
        queued: {
          id: mark.id,
          ...said,
          cited: options.citedNow(sentence.cited),
          recordClaim: noteTextOf(sentence),
          place: recordPlaceOf(sentence),
          scope: within.scope,
          ...(previousParts && {
            previous: earlierOf(
              sameText,
              whole
                ? previousParts.length === 1 &&
                  previousParts[0]?.kind === "fact" &&
                  previousParts[0].span.start === 0 &&
                  previousParts[0].span.end === sentence.text.length
                  ? [{ ...previousParts[0], span: { start: 0, end: said.claim.length } }]
                  : undefined
                : previousParts,
            ),
          }),
          ...(priorParts && { priorParts }),
        },
      };
    };
    /**
     * What a claim's check reads besides its request: the Library, and for a record cite the
     * Note's source choices and the paragraphs an `Id.` or `supra` refers back to.
     */
    let libraryNow: string | null = null;
    // Read once for all the checks it is asked for at the same moment.
    const library = () => {
      if (libraryNow === null) {
        libraryNow = options.libraryState();
        queueMicrotask(() => {
          libraryNow = null;
        });
      }
      return libraryNow;
    };
    const readsNow = (claim: SelectedSentence) => {
      const cites = recordCiteSpans(noteTextOf(claim)).length > 0;
      return () =>
        cites
          ? JSON.stringify([
              library(),
              content.readSettings(mindId, readRecordCiteChoices),
              content.read(mindId, recordCiteParagraphs),
            ])
          : library();
    };
    /** The sentences the window shows as checking until the run marks its claims. */
    const shownEarly: TextStretch[] = [];
    const showEarly = () =>
      options.checkingEarly({ mindId, requestId, sentences: [...shownEarly] });
    /**
     * Starts a claim's check before the run's marks are written (`earlyChecks`). A sentence the
     * sort has named, with no mark on it yet, shows in the window as checking from then (#1624):
     * the Note's own marks wait until every claim is named, as the run's queue reads the Note then.
     */
    const startEarly = (claim: SelectedSentence, named?: readonly ClaimPartPlan[]) => {
      try {
        const found = content.read(mindId, (blocks) =>
          placed(snapshotOf(blocks), claim, options.now().toISOString()),
        );
        if (!found || !early.start(found.queued, readsNow(claim))) return;
        if (!named || !found.unmarked) return;
        const { blockId, from, to } = found.sentence;
        shownEarly.push({ from: { blockId, offset: from }, to: { blockId, offset: to } });
        showEarly();
      } catch (error) {
        // The run still checks it, once the claims are named.
        console.error(`A sentence of Note ${mindId} couldn't be checked early:`, error);
      }
    };

    let claims = again;
    const unexamined = new Set(content.readSettings(mindId, readMindCheck)?.unexamined ?? []);
    let ran: { checked: number; stop: RunStop | null; sentences: number };
    let runFailure: unknown = null;
    try {
      // The sort takes its places first, so the checks started early don't hold it back.
      const sorting =
        fresh.length > 0
          ? sort(mindId, fresh, width.prepared, decision, signal, {
              slots: limit,
              named: (sentence, parts) => {
                if (parts.some((part) => part.kind === "fact")) startEarly(sentence, parts);
              },
            })
          : null;
      for (const sentence of again) startEarly(sentence);
      if (sorting) {
        const found = await sorting;
        if (found.kind !== "found") return found;
        for (const sentence of found.left) skipped.add(sentenceKey(sentence.text));
        for (const sentence of [...found.claims, ...found.left]) {
          unexamined.delete(sentenceKey(sentence.text));
        }
        for (const sentence of found.undecided) unexamined.add(sentenceKey(sentence.text));
        claims = [...found.claims, ...again];
      }

      const startedAt = options.now().toISOString();
      const unread = options.unread(scope.wanted, mindId);
      const queued = content.edit(mindId, (blocks) => {
        const placement = snapshotOf(blocks);
        const marked = claims.flatMap((claim): QueuedClaim[] => {
          const found = placed(placement, claim, startedAt);
          if (!found) return [];
          markSentence(found.sentence.element, found.sentence.from, found.sentence.to, found.mark);
          return [found.queued];
        });
        if (marked.length > 0) options.recordUnread(blocks, requestId, unread);
        return marked;
      });
      early.keep(queued);
      if (shownEarly.length > 0) {
        shownEarly.length = 0;
        showEarly();
      }

      const result = await runChecks(
        { ...options, claimCheck: early.claimCheck },
        { ...run, queued, slots: limit, width },
      );
      ran = { ...result, sentences: queued.length };
    } catch (error) {
      runFailure = error;
      throw error;
    } finally {
      if (shownEarly.length > 0) {
        shownEarly.length = 0;
        showEarly();
      }
      early.drop();
      settleUnfinishedCheck(() => options.settleStopped(mindId, requestId), mindId, runFailure);
    }
    if (signal.aborted) return { kind: "cancelled" };
    settled += settleBuiltInSelection(options, input, true);
    recordFinishedMindCheck(options, mindId, input, keys, skipped, unexamined, ran.stop);
    return {
      kind: "checked",
      sentences: ran.sentences + settled,
      checked: ran.checked,
      smallModel: judgesUnreliably(ready.prepared),
      stop: ran.stop,
    };
  }

  const windowCheck = {
    /** See `CoreApi.planMindCheck`. */
    planMindCheck(
      mindId: unknown,
      mode: unknown,
      allDocuments: boolean,
      figureIds?: unknown,
      blockIds?: unknown,
    ): MindCheckPlan {
      const id = parseMindId(mindId);
      options.requireMind(id);
      return plan(
        id,
        parseMode(mode),
        allDocuments,
        parseFigureIds(figureIds),
        parseBlockIds(blockIds),
      );
    },

    /** See `CoreApi.findMindClaims`. */
    async findMindClaims(input: unknown): Promise<FindMindClaimsResult> {
      const parsed = parseCheckMind(input);
      options.requireMind(parsed.mindId);
      if (options.isRunning(parsed.requestId)) {
        throw new InvalidInputError({ key: "error.mindCheck.request" });
      }
      // Planning holds the Note too: two requests can't both name claims and ask (#2240).
      const held = checking.get(parsed.mindId);
      if (held && held.requestId !== parsed.requestId) return { kind: "running" };
      const planning = held === undefined;
      if (planning) {
        checking.set(parsed.mindId, {
          requestId: parsed.requestId,
          clientId: null,
          running: false,
          windowGone: false,
          action: "whole-mind",
        });
        options.onRunning?.({
          mindId: parsed.mindId,
          requestId: parsed.requestId,
          action: "whole-mind",
          running: true,
        });
      }
      const tracked = options.track(parsed.requestId, parsed.mindId);
      try {
        return await findClaims(parsed, tracked.signal);
      } finally {
        tracked.done();
        // Stopped while planning, the run never asks: the Note is freed even when its window held it.
        if (planning || tracked.signal.aborted) release(parsed.requestId);
      }
    },

    /** See `CoreApi.documentsAddedSinceChecks`. */
    async documentsAddedSinceChecks(mindId: unknown): Promise<DocumentsAddedSince[]> {
      const id = parseMindId(mindId);
      options.requireMind(id);
      return [...(await options.documentsSince.inSlices(id))].map(
        ([checkId, { added, changed, pictures }]) => ({
          checkId,
          documentIds: added,
          ...(changed.length > 0 && { changed }),
          ...(pictures.length > 0 && { pictures }),
        }),
      );
    },

    /** See `CoreApi.holdMindCheck`. */
    holdMindCheck(input: unknown): boolean {
      if (!isRecord(input)) throw new InvalidInputError({ key: "error.mindCheck.request" });
      const { requestId } = input;
      if (typeof requestId !== "string" || requestId === "") {
        throw new InvalidInputError({ key: "error.mindCheck.request" });
      }
      const mindId = parseMindId(input.mindId);
      options.requireMind(mindId);
      if (options.isRunning(requestId)) {
        throw new InvalidInputError({ key: "error.mindCheck.request" });
      }
      const held = checking.get(mindId);
      if (held && held.requestId !== requestId) return false;
      checking.set(mindId, {
        requestId,
        clientId:
          typeof input.clientId === "string" && input.clientId !== "" ? input.clientId : null,
        running: false,
        windowGone: false,
        action: held?.action ?? "whole-mind",
      });
      if (!held) {
        options.onRunning?.({ mindId, requestId, action: "whole-mind", running: true });
      }
      return true;
    },

    /** See `CoreApi.waitForCheckDocuments`. */
    async waitForCheckDocuments(input: unknown): Promise<boolean> {
      if (!isRecord(input)) throw new InvalidInputError({ key: "error.mindCheck.request" });
      const { requestId } = input;
      if (typeof requestId !== "string" || requestId === "") {
        throw new InvalidInputError({ key: "error.mindCheck.request" });
      }
      const mindId = parseMindId(input.mindId);
      options.requireMind(mindId);
      const held = checking.get(mindId);
      // Only the request that keeps the Note waits, before its run: one wait for one press.
      if (held?.requestId !== requestId || held.running || held.waiting) {
        throw new InvalidInputError({ key: "error.mindCheck.request" });
      }
      const waiting = new AbortController();
      held.waiting = waiting;
      held.action = "reading";
      options.onRunning?.({ mindId, requestId, action: "reading", running: true });
      const tracked = options.track(requestId, mindId);
      const stop = AbortSignal.any([tracked.signal, waiting.signal]);
      try {
        return await options.documentsRead(stop, mindId, input.allDocuments === true);
      } finally {
        tracked.done();
        if (held.waiting === waiting) held.waiting = undefined;
        // Stopped while it waits, as a run unwinds: the Note is free for the next Check.
        if (tracked.signal.aborted) {
          release(requestId);
        } else if (checking.get(mindId) === held) {
          held.action = "whole-mind";
          options.onRunning?.({ mindId, requestId, action: "whole-mind", running: true });
        }
      }
    },

    /**
     * The window is gone, or its page started again (#2240): a Note its Check was being planned
     * on, and hadn't run, is free again for another window's Check, and its wait ends.
     */
    forgetCheckWindow(clientId: string): void {
      for (const [mindId, held] of checking)
        if (held.clientId === clientId) {
          // A running Check keeps the Note: only the claims end can free it, having lost its window.
          if (held.running) held.windowGone = true;
          else {
            held.waiting?.abort();
            checking.delete(mindId);
            options.onRunning?.({
              mindId,
              requestId: held.requestId,
              action: held.action,
              running: false,
            });
          }
        }
    },

    /** Frees the Note a request kept, whether or not it ran (#2240). */
    release,

    /** Held Note Checks right now, for windows opening mid-check or during another window's price question (#3937). */
    heldChecks(): RunningNoteCheck[] {
      return [...checking].map(([mindId, held]) => ({
        mindId,
        requestId: held.requestId,
        action: held.action,
      }));
    },

    /** See `CoreApi.checkMind`. `reach`: see `check`. */
    async checkMind(
      input: unknown,
      reach?: ReadonlySet<string>,
      outsideLists?: LibraryLists,
    ): Promise<CheckMindResult> {
      const parsed = parseCheckMind(input);
      options.requireMind(parsed.mindId);
      if (options.isRunning(parsed.requestId)) {
        throw new InvalidInputError({ key: "error.mindCheck.request" });
      }
      // One Check of a Note at a time, from its planning to its end, whichever window asks (#2240).
      const held = checking.get(parsed.mindId);
      if (held && held.requestId !== parsed.requestId) return { kind: "running" };
      // The run keeps the window's hold under it; a window gone is remembered, never freed mid-run.
      checking.set(parsed.mindId, {
        requestId: parsed.requestId,
        clientId: held?.clientId ?? null,
        running: true,
        windowGone: held?.windowGone ?? false,
        action: "whole-mind",
      });
      if (held?.action !== "whole-mind") {
        options.onRunning?.({
          mindId: parsed.mindId,
          requestId: parsed.requestId,
          action: "whole-mind",
          running: true,
        });
      }
      let trackUsage = reach === undefined && (options.usageEnabled?.() ?? true);
      const dropUsage = () => {
        trackUsage = false;
      };
      if (trackUsage) activeUsage.add(dropUsage);
      const tracked = options.track(parsed.requestId, parsed.mindId);
      const runStartedAt = options.now().getTime();
      try {
        const result = await check(parsed, tracked.signal, reach, outsideLists);
        if (
          trackUsage &&
          !options.lifetime?.aborted &&
          (options.usageEnabled?.() ?? true) &&
          (result.kind === "checked" || result.kind === "cancelled" || result.kind === "failed")
        ) {
          const verdicts = content.read(parsed.mindId, (blocks) =>
            verdictSummaryOfMarks(
              markedSentences(blocks).filter((mark) => mark.check.request === parsed.requestId),
            ),
          );
          options.onCheckRun?.({
            outcome:
              result.kind === "cancelled"
                ? "stopped"
                : result.kind === "failed"
                  ? "failed"
                  : "done",
            durationMs: Math.max(0, options.now().getTime() - runStartedAt),
            verdicts,
          });
        }
        return result;
      } finally {
        activeUsage.delete(dropUsage);
        tracked.done();
        const current = checking.get(parsed.mindId);
        if (current?.requestId === parsed.requestId) {
          // The claims end hands the window its hold back: the watch it runs next is covered too.
          if (current.clientId === null || current.windowGone) release(parsed.requestId);
          else checking.set(parsed.mindId, { ...current, running: false });
        }
      }
    },
  };

  return {
    ...windowCheck,

    /**
     * "Check this Mind" for an outside agent (#3317): what was never checked or needs a re-check,
     * on the Note's model, as the window's Check runs, within `reach`, the Documents the agent may
     * read, and `outsideLists`, the Library lists its grant covers (#2525). It asks nothing of the
     * User: a model that can't be used now, or whose data flow isn't allowed, is said instead
     * (ADR-0022), and so is a Note checked against Documents beyond `reach`.
     */
    async checkOutside(
      mindId: string,
      reach: ReadonlySet<string>,
      outsideLists?: LibraryLists,
    ): Promise<OutsideCheck> {
      options.requireMind(mindId);
      const input = { requestId: randomUUID(), mindId, mode: "changed" };
      let trackUsage = options.usageEnabled?.() ?? true;
      const dropUsage = () => {
        trackUsage = false;
      };
      if (trackUsage) activeUsage.add(dropUsage);
      const startedAt = options.now().getTime();
      try {
        const result = await windowCheck.checkMind(input, reach, outsideLists);
        const usage: MindCheckUsage | undefined =
          trackUsage &&
          !options.lifetime?.aborted &&
          (options.usageEnabled?.() ?? true) &&
          (result.kind === "checked" || result.kind === "cancelled" || result.kind === "failed")
            ? {
                outcome:
                  result.kind === "cancelled"
                    ? "stopped"
                    : result.kind === "failed"
                      ? "failed"
                      : "done",
                durationMs: Math.max(0, options.now().getTime() - startedAt),
                verdicts: content.read(mindId, (blocks) =>
                  verdictSummaryOfMarks(
                    markedSentences(blocks).filter(
                      (mark) => mark.check.request === input.requestId,
                    ),
                  ),
                ),
              }
            : undefined;
        return { asked: true, result, ...(usage && { usage }) };
      } catch (error) {
        if (error instanceof NotAsked) return { asked: false, reason: error.reason };
        throw error;
      } finally {
        activeUsage.delete(dropUsage);
      }
    },

    clearUsage(): void {
      for (const drop of activeUsage) drop();
      activeUsage.clear();
    },
  };
}
