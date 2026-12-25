/**
 * Contradiction watch (#112): a Mind's cited sentences, each checked against
 * the other Documents in its Folder, with the claim-check function.
 *
 * - A sentence is checked against the Folder's Documents but those it cites
 *   (and their versions and copies), and IncarnaMind's own files (#80).
 * - Only a contradiction is marked: a "contradiction-watch" `claimCheck` mark,
 *   whose card names the other Document and page. A sentence found otherwise
 *   loses any such mark; one the model couldn't check keeps its mark, saying
 *   why, or stays unmarked. Marks go "needs re-check" as #96's do.
 * - On demand, "Check for contradictions" checks every cited sentence of a
 *   Mind, and Check again on a mark checks its one sentence.
 * - A new version of a Document in a Folder starts the same check for each
 *   of the Folder's Minds, a moment later, in the background queue: Answers
 *   come first. It sends only once the User has allowed the "checks" flow for
 *   the model's service, never asks, respects the monthly cap, and records
 *   what it found and cost in the Mind (src/shared/contradictionWatch.ts).
 */

import { randomUUID } from "node:crypto";
import type * as Y from "yjs";
import { writeContradictionWatch } from "../../../shared/contradictionWatch";
import { mindModelOf } from "../../../shared/mindModel";
import { askedWith } from "../../../shared/raisedWords";
import { comparableSentence, isClaim } from "../../../shared/sentences";
import { judgesUnreliably } from "../../../shared/smallModel";
import type { Logger } from "../../adapters";
import type {
  ChatModelChoice,
  CheckContradictionsResult,
  CheckFigure,
  CheckSentencesResult,
  ClaimCheckAttributes,
  ClaimCheckResult,
  ContradictionCheckOutcome,
  ContradictionCheckPlan,
  DataKind,
  Document,
  DocumentStatus,
  Money,
  RunningCheckAction,
  RunStop,
  TextPlace,
  TextStretch,
  WatchStop,
} from "../../api";
import type { BackgroundQueue } from "../../backgroundQueue";
import type { EvidenceScope } from "../../documents/evidence";
import { isLeftOut } from "../../leftOut";
import type { MindContent } from "../../mindContent";
import type { PreparedChatModel } from "../../providers/chat";
import type { RecordCitePlace } from "../../recordCites/referents";
import { currentTask } from "../../runs/current";
import { sentencesToWatch } from "./checkedWords";
import { askedOf, checkingMark } from "./checkingMark";
import type { ClaimCheckRequest } from "./claimCheck";
import { landResult, takeWatchedViewsBack, viewKept } from "./landingKeep";
import {
  type CheckOutcome,
  type CheckRuns,
  type ClaimCheck,
  checkRunOf,
  hasReplied,
  resultOf,
  runCheck,
  runClaimChecks,
} from "./runCheck";
import { claimsAtOnce } from "./runChecks";
import {
  checkText,
  everySentence,
  markedSentences,
  recordReadingOf,
  type SelectedSentence,
  selectedSentences,
  unmarkSentence,
  updateCheck,
} from "./sentences";
import { framingReader } from "./standing";

const ACTION = "contradiction-watch";

/** A Document whose text is read: a new version of it can be searched. */
const READ: readonly DocumentStatus[] = ["waiting-for-model", "embedding", "ready"];

/** How long after a new version arrives its Folder's Minds are checked: more versions may follow. */
export const AFTER_NEW_VERSION_MS = 30_000;

type Prepared =
  | { ok: true; prepared: PreparedChatModel }
  | {
      ok: false;
      result: Extract<CheckSentencesResult, { kind: "not-ready" | "local-mode" | "cancelled" }>;
    };

export interface WatchOptions extends CheckRuns {
  content: Pick<MindContent, "read" | "edit" | "readSettings" | "editSettings">;
  requireMind(mindId: string): void;
  /** The Mind's own title; empty when it has none. */
  mindTitle?(mindId: string): string;
  /** The Folder the Mind is in; null for none. */
  mindFolder(mindId: string): string | null;
  /** The live Minds and their Folders. */
  minds(): { id: string; folderId: string | null }[];
  /** The live Documents in a Folder. */
  folderDocuments(folderId: string): string[];
  /**
   * The evidence a check of a Mind's sentence may use among `documentIds`:
   * the cited ones, and the file the Mind was imported from, left out.
   */
  evidenceScope(
    mindId: string,
    documentIds: readonly string[],
    citedIds: readonly string[],
  ): EvidenceScope;
  searchableCount(documentIds: readonly string[] | null): number;
  /** Settles once `evidenceScope` can tell every copy of a cited Document by its text, or `stop` aborts (#2216). */
  evidenceReady(stop: AbortSignal, mindId: string, allDocuments: boolean): Promise<void>;
  /** Every live Document's current version, for telling a new one when it arrives. */
  documentVersions(): ReadonlyMap<string, string>;
  /** The Documents usable while their scanned pages are still read (#3289). */
  stillReading(): readonly string[];
  defaultModel(): ChatModelChoice | null;
  modelInUse(own: ChatModelChoice | null): ChatModelChoice | null;
  /** Whether a Note whose own pick is `own` waits for the User before background work uses the default (#2853). */
  waitsForRemovedModel(own: ChatModelChoice | null): boolean;
  /** The model to check with, or why not; the consent dialog shows before anything is sent. */
  prepare(choice: ChatModelChoice | null): Promise<Prepared>;
  /** The model, when it can be used now without asking the User anything; null otherwise. */
  prepareQuietly(choice: ChatModelChoice | null): Promise<PreparedChatModel | null>;
  /** What a watch in the background sends of the checks flow: the consent `prepareQuietly` needs. */
  sendsInBackground: readonly DataKind[];
  /** Whether the watch waits for the User to allow what checks send now, which they allowed before it sent more. */
  waitsForConsent(choice: ChatModelChoice | null): Promise<boolean>;
  claimCheck(request: ClaimCheckRequest): Promise<ClaimCheckResult>;
  withResult(
    check: ClaimCheckAttributes,
    result: ClaimCheckResult,
    at: string,
    blocks: Y.XmlFragment,
    mindId: string,
    sourceText?: string,
  ): ClaimCheckAttributes;
  retainEvidence(mindId: string): void;
  track(
    requestId: string,
    mindId: string,
    action?: RunningCheckAction,
  ): { signal: AbortSignal; done(): void };
  background: Pick<BackgroundQueue, "add">;
  /** What a run's requests billed per token cost; null when none was priced. */
  runCost(runId: string): Money | null;
  /** How long after a new version its Folder's Minds are checked, in ms (`AFTER_NEW_VERSION_MS`). */
  delayMs: number;
  log: Logger;
}

/** A cited sentence to check: where it is, and the Documents it may be checked against. */
interface Claim {
  blockId: string;
  place: RecordCitePlace;
  text: string;
  /** The sentence as the Note holds it, its Citations included: what its record cites read. */
  noteText: string;
  context: string;
  scope: EvidenceScope;
  /** The sentence's words as its check reads them, an inline node's words in their place. */
  said?: string;
  figures?: CheckFigure[];
  /** What framed the sentence in the Note as it was planned (`framingOf`). */
  framing?: string;
}

type Plan =
  | { kind: "ready"; folderId: string; claims: Claim[] }
  | Exclude<ContradictionCheckPlan, { kind: "ready" }>;

const citedIdsOf = (sentence: SelectedSentence) => [
  ...new Set(sentence.cited.flatMap((each) => (each.documentId ? [each.documentId] : []))),
];

/** The sentence's figures its check is told of: those IncarnaMind worked out itself. */
const checkedFigures = (sentence: SelectedSentence): { figures?: CheckFigure[] } => {
  const { figures } = checkText(sentence);
  return figures ? { figures } : {};
};

const requestOf = (
  claim: Claim,
  mindId: string,
  model: PreparedChatModel,
  signal: AbortSignal,
  sends?: readonly DataKind[],
): ClaimCheckRequest => ({
  claim: claim.said ?? comparableSentence(claim.text),
  ...(claim.figures && { figures: claim.figures }),
  recordClaim: claim.noteText,
  context: claim.context,
  scope: claim.scope,
  model,
  ...(sends && { sends }),
  mindId,
  place: claim.place,
  cacheKey: mindId,
  signal,
});

export function createContradictionWatch(options: WatchOptions) {
  // A version whose scanned pages are still read isn't seen yet: it is watched once they land,
  // even when the app started again in between (#3289).
  const known = () => {
    const seen = new Map(options.documentVersions());
    for (const id of options.stillReading()) seen.delete(id);
    return seen;
  };
  const { content } = options;

  // The background queue runs one check at a time, so background runs land in order. A Check for
  // contradictions on demand isn't queued, so it can end after a later check of the same sentence.
  // Each try at a check takes the next place as it begins (`began`, `last`), and its result is
  // refused once a check of that sentence that began after it has landed (`landed`): the newer
  // check's result is the one the Note keeps (#2909). A claim whose last try no model replied to,
  // left unsent because its run ended or refused before any request went (the cap, a rate limit),
  // asked no model: its Not checked takes the place its run began at, and is refused once a check
  // of that sentence that began after the run did has landed; it is not recorded in `landed`, so
  // it refuses no result. With no run under way no place matters, so `landed` is emptied then.
  let began = 0;
  let underway = 0;
  const landed = new Map<string, number>();
  const last = new WeakMap<Claim, { place: number; model: PreparedChatModel }>();

  const enter = () => {
    underway++;
  };
  const leave = () => {
    if (--underway === 0) landed.clear();
  };

  const checkOf =
    (claim: Claim): ClaimCheck =>
    (request) => {
      last.set(claim, { place: began++, model: request.model });
      return options.claimCheck(request);
    };

  /**
   * The place of the claim's last try, when a model replied to it; else none. Not the any-try
   * count of the record of AI use: that says a model read the sentence, this says which look at
   * it is the newer.
   */
  const askedAt = (claim: Claim): number | undefined => {
    const own = last.get(claim);
    return own && hasReplied(own.model) ? own.place : undefined;
  };

  /** What a check of the Mind's cited sentences (or those `stretches` touch) would check. */
  function plan(mindId: string, stretches?: readonly TextStretch[]): Plan {
    const folderId = options.mindFolder(mindId);
    const title = options.mindTitle?.(mindId) ?? "";
    const read = content.read(mindId, (blocks) => {
      const found = stretches
        ? selectedSentences(blocks, stretches)
        : { ok: true as const, sentences: sentencesToWatch(blocks) };
      if (!found.ok) return found;
      const framing = framingReader(title);
      const cited = found.sentences.filter(
        (sentence) => sentence.cited.length > 0 && isClaim(sentence.text),
      );
      return {
        ok: true as const,
        cited,
        framings: new Map(cited.map((sentence) => [sentence, framing(sentence.element)])),
      };
    });
    if (!read.ok) return { kind: read.reason };
    const { cited } = read;
    if (cited.length === 0) return { kind: "nothing" };
    if (folderId === null) return { kind: "no-folder" };
    const inFolder = options.folderDocuments(folderId);
    if (options.searchableCount(options.evidenceScope(mindId, inFolder, []).documentIds) === 0) {
      return { kind: "no-documents", folderId };
    }
    const claims = cited.flatMap((sentence): Claim[] => {
      const scope = options.evidenceScope(mindId, inFolder, citedIdsOf(sentence));
      if (options.searchableCount(scope.documentIds) === 0) return [];
      return [
        {
          blockId: sentence.blockId,
          ...recordReadingOf(sentence),
          text: sentence.text,
          context: isLeftOut(sentence.element) ? sentence.text : sentence.context,
          scope,
          ...checkedFigures(sentence),
          ...(sentence.projection && { said: sentence.projection.said }),
          framing: read.framings.get(sentence),
        },
      ];
    });
    if (claims.length === 0) return { kind: "only-cited", folderId };
    return { kind: "ready", folderId, claims };
  }

  /**
   * Writes a claim's result: a contradiction's mark, in place of any check
   * there; otherwise any watch mark goes, or, if the model couldn't check it,
   * says why. False when the sentence has changed or gone meanwhile, or a check of it that began
   * later has landed already: later than its own last try, or, for a claim no model replied to
   * there, than the run (`since`).
   */
  function write(
    mindId: string,
    request: string,
    folderId: string,
    claim: Claim,
    result: ClaimCheckResult,
    prepared: PreparedChatModel,
    since: number,
  ) {
    const asked = askedAt(claim);
    const asWords = askedWith(claim.text, claim.said);
    const key = JSON.stringify([mindId, claim.blockId, claim.text]);
    if ((landed.get(key) ?? -1) > (asked ?? since)) return false;
    const at = options.now().toISOString();
    const kept = content.edit(mindId, (blocks) => {
      const sentence = everySentence(blocks).find(
        (each) => each.blockId === claim.blockId && askedOf(asWords, each),
      );
      if (!sentence) return false;
      if (result.verdict === "not-checked") {
        const marked = markedSentences(blocks).find(
          ({ element, from, to, check }) =>
            check.action === ACTION &&
            element === sentence.element &&
            from < sentence.to &&
            to > sentence.from,
        );
        if (marked)
          updateCheck(blocks, marked.check.id, (check) =>
            options.withResult(check, result, at, blocks, mindId, claim.text),
          );
        return Boolean(marked);
      }
      if (result.verdict !== "contradicted") {
        if (!viewKept(sentence))
          unmarkSentence(sentence.element, sentence.from, sentence.to, ACTION);
        return true;
      }
      const check: ClaimCheckAttributes = checkingMark({
        id: randomUUID(),
        request,
        action: ACTION,
        providerId: prepared.provider.id,
        modelId: prepared.modelId,
        ...asWords,
        scope: { folderId, widened: false },
        checkedAt: at,
        ...(claim.framing !== undefined && { judgedWith: { framing: claim.framing } }),
      });
      const pending = check;
      landResult(sentence, options.withResult(pending, result, at, blocks, mindId, claim.text));
      return true;
    });
    if (kept) {
      if (asked !== undefined) landed.set(key, asked);
      options.retainEvidence(mindId);
    }
    return kept;
  }

  /** Checks the claims, writing each result as it comes; `concurrency` at a time. */
  async function check(
    mindId: string,
    request: string,
    ready: Extract<Plan, { kind: "ready" }>,
    prepared: PreparedChatModel,
    signal: AbortSignal,
  ): Promise<ContradictionCheckOutcome> {
    const runId = randomUUID();
    let checked = 0;
    let contradicted = 0;
    enter();
    const since = began++;
    const { stop, outcomeError } = await runClaimChecks(
      ready.claims,
      (claim, attempt) =>
        currentTask.run({ id: runId }, () =>
          attempt(checkOf(claim), requestOf(claim, mindId, prepared, signal)),
        ),
      {
        ...checkRunOf(options, prepared, signal, mindId),
        concurrency: claimsAtOnce(prepared),
        onOutcome(claim, outcome) {
          if (signal.aborted) return;
          const result = resultOf(outcome);
          if (write(mindId, request, ready.folderId, claim, result, prepared, since)) {
            if (result.verdict !== "not-checked") checked++;
            if (result.verdict === "contradicted") contradicted++;
          }
        },
      },
    ).finally(leave);
    if (outcomeError !== null) {
      options.log.error("contradictions.markFailed", {
        mindId,
        error: nameOf(outcomeError.error),
      });
      throw outcomeError.error;
    }
    return {
      claims: ready.claims.length,
      checked,
      contradicted,
      cost: options.runCost(runId),
      stop,
      smallModel: judgesUnreliably(prepared),
    };
  }

  const ownModelOf = (mindId: string): ChatModelChoice | null =>
    content.readSettings(mindId, (settings) => (settings.doc ? mindModelOf(settings.doc) : null));

  const modelOf = (mindId: string): ChatModelChoice | null =>
    options.modelInUse(ownModelOf(mindId));

  // In the background ---------------------------------------------------------------------------

  /** Each live Document's version as last seen: a different one read is a new version. */
  let versions: Map<string, string> | null = null;
  /** Minds waiting to be watched after a change in their Folder, with the Document that started it. */
  const waiting = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; documentName: string | null }
  >();
  let closed = false;

  /**
   * The Folder's contents changed: these of its Notes are watched again a
   * moment later, in the background queue. A Note already waiting is watched
   * once, for the change that came last.
   */
  function contentsChanged(
    minds: readonly { mindId: string; documentName: string | null }[],
  ): void {
    if (closed) return;
    for (const { mindId, documentName } of minds) {
      const queued = waiting.get(mindId);
      if (queued) clearTimeout(queued.timer);
      const timer = setTimeout(() => {
        waiting.delete(mindId);
        checkInBackground(mindId, documentName).catch((error: unknown) => {
          options.log.error("contradictions.backgroundFailed", { error: nameOf(error) });
        });
      }, options.delayMs);
      // A check waiting doesn't keep IncarnaMind from quitting.
      timer.unref();
      waiting.set(mindId, { timer, documentName });
    }
  }

  /** The Folder's contents changed: each Note in it is watched again, a moment later. */
  function watchFolder(folderId: string, documentName: string | null): void {
    contentsChanged(
      options
        .minds()
        .flatMap((mind) => (mind.folderId === folderId ? [{ mindId: mind.id, documentName }] : [])),
    );
  }

  /** Records a watch that sent nothing, waiting for the User's OK, as the Note's last one. */
  function waited(mindId: string, documentName: string | null, claims: number): void {
    try {
      options.requireMind(mindId);
      content.editSettings(mindId, (settings) =>
        writeContradictionWatch(settings, {
          at: options.now().toISOString(),
          documentName,
          claims,
          checked: 0,
          contradicted: 0,
          cost: null,
          stop: { reason: "consent-widened" },
          smallModel: false,
        }),
      );
    } catch (error) {
      options.log.error("contradictions.recordFailed", { error: nameOf(error) });
    }
  }

  /** Queues each claim of the Mind as a background job, and records the run once all are done. */
  async function checkInBackground(mindId: string, documentName: string | null): Promise<void> {
    if (closed) return;
    const ready = plan(mindId);
    if (ready.kind !== "ready") return;
    if (options.waitsForRemovedModel(ownModelOf(mindId))) {
      options.log.info("contradictions.waitingForModel", { mindId });
      return;
    }
    const prepared = await options.prepareQuietly(modelOf(mindId));
    if (!prepared && !closed && (await options.waitsForConsent(modelOf(mindId)))) {
      // Background work never asks, nor stops without a word (ADR-0022): the line says it waits.
      waited(mindId, documentName, ready.claims.length);
      return;
    }
    if (!prepared || closed) return;
    const runId = randomUUID();
    const request = randomUUID();
    const since = began++;
    enter();
    let over = false;
    const end = () => {
      if (over) return;
      over = true;
      leave();
    };
    let left = ready.claims.length;
    let checked = 0;
    let contradicted = 0;
    let stop: RunStop | null = null;
    /** The first mark this run couldn't write: said once, with the Note's id. */
    let markFailed = false;
    const mark = (claim: Claim, result: ClaimCheckResult): boolean => {
      try {
        return write(mindId, request, ready.folderId, claim, result, prepared, since);
      } catch (error) {
        if (!markFailed) {
          markFailed = true;
          options.log.error("contradictions.markFailed", { mindId, error: nameOf(error) });
        }
        return false;
      }
    };
    const record = (end: WatchStop | null) => {
      try {
        options.requireMind(mindId);
        content.editSettings(mindId, (settings) =>
          writeContradictionWatch(settings, {
            at: options.now().toISOString(),
            documentName,
            claims: ready.claims.length,
            checked,
            contradicted,
            cost: options.runCost(runId),
            stop: end,
            smallModel: judgesUnreliably(prepared),
          }),
        );
      } catch (error) {
        options.log.error("contradictions.recordFailed", { error: nameOf(error) });
      }
    };
    const finish = () => {
      if (--left > 0) return;
      end();
      record(stop);
    };
    /** Once a claim ends the run, what each claim after it lands, sending nothing. */
    let rest: CheckOutcome | null = null;
    for (const claim of ready.claims) {
      options.background.add({
        kind: ACTION,
        async run(call) {
          try {
            if (closed) return;
            if (!rest && !prepared.provider.service) call.runsLocally();
            const outcome =
              rest ??
              (await currentTask.run({ id: runId }, () =>
                runCheck(
                  checkOf(claim),
                  requestOf(claim, mindId, prepared, call.signal, options.sendsInBackground),
                  checkRunOf(options, prepared, call.signal, mindId, { behindReplies: true }),
                ),
              ));
            // Given way to an Answer, it runs again later; closing, it never does.
            if (call.signal.aborted) return;
            if ("failure" in outcome && outcome.failure !== "failed") rest ??= outcome;
            if ("stop" in outcome) stop ??= outcome.stop;
            options.requireMind(mindId);
            const result = resultOf(outcome);
            // A sentence whose mark couldn't be written isn't checked (#2543).
            if (mark(claim, result)) {
              if (result.verdict !== "not-checked") checked++;
              if (result.verdict === "contradicted") contradicted++;
            }
          } finally {
            // A run that gives way or closes ends without finishing: its record says so, so a
            // scoped Check never stands on it (#1941).
            if (call.signal.aborted || closed) {
              if (closed) end();
              record(stop ?? { reason: "cancelled" });
            } else finish();
          }
        },
      });
    }
  }

  return {
    /** See `CoreApi.planContradictionCheck`. */
    planContradictionCheck(mindId: string): ContradictionCheckPlan {
      options.requireMind(mindId);
      const ready = plan(mindId);
      if (ready.kind !== "ready") return ready;
      return { kind: "ready", claims: ready.claims.length, model: modelOf(mindId) };
    },

    /** See `CoreApi.checkContradictions`. */
    async checkContradictions(input: {
      requestId: string;
      mindId: string;
      model: ChatModelChoice | null;
    }): Promise<CheckContradictionsResult> {
      const { requestId, mindId } = input;
      const tracked = options.track(requestId, mindId, "contradiction-watch");
      try {
        await options.evidenceReady(tracked.signal, mindId, false);
        if (tracked.signal.aborted) return { kind: "cancelled" };
        const ready = plan(mindId);
        if (ready.kind !== "ready") return ready;
        const model = await options.prepare(input.model ?? modelOf(mindId));
        if (!model.ok) return model.result;
        const outcome = await check(mindId, requestId, ready, model.prepared, tracked.signal);
        // A full watch, so the next Check knows every cited sentence has been watched, and how
        // this one ended (#1941). No Document started it: the card shows no "changed" line. One
        // the User stopped says so: it can never stand for a watched Note.
        content.editSettings(mindId, (settings) =>
          writeContradictionWatch(settings, {
            at: options.now().toISOString(),
            documentName: null,
            claims: outcome.claims,
            checked: outcome.checked,
            contradicted: outcome.contradicted,
            cost: outcome.cost,
            stop: tracked.signal.aborted ? { reason: "cancelled" } : outcome.stop,
            smallModel: outcome.smallModel,
          }),
        );
        if (tracked.signal.aborted) return { kind: "cancelled" };
        return { kind: "checked", ...outcome };
      } finally {
        tracked.done();
      }
    },

    /** Check again on a watch mark: the cited sentences `from`..`to` touches, as `checkSentences` does. */
    async checkSentences(
      input: {
        requestId: string;
        mindId: string;
        from: TextPlace;
        to: TextPlace;
        more?: readonly TextStretch[];
        model: ChatModelChoice | null;
      },
      signal: AbortSignal,
    ): Promise<CheckSentencesResult> {
      const stretches = [{ from: input.from, to: input.to }, ...(input.more ?? [])];
      const ready = plan(input.mindId, stretches);
      if (ready.kind !== "ready") return ready;
      const model = await options.prepare(input.model ?? options.defaultModel());
      if (!model.ok) return model.result;
      if (signal.aborted) return { kind: "cancelled" };
      content.edit(input.mindId, (blocks) => takeWatchedViewsBack(blocks, stretches));
      const outcome = await check(input.mindId, input.requestId, ready, model.prepared, signal);
      if (signal.aborted) return { kind: "cancelled" };
      return {
        kind: "checked",
        sentences: outcome.claims,
        checked: outcome.checked,
        smallModel: outcome.smallModel,
      };
    },

    /**
     * Hears each Document's status: a Document added to a Folder, or a new
     * version of one there, has that Folder's Minds watched a moment later, in
     * the background. A Document leaving a Folder, by deletion or by a move,
     * cannot add a contradiction, so it starts nothing.
     */
    documentChanged(document: Document): void {
      if (closed) return;
      versions ??= known();
      // Usable while its scanned pages are still read, the version is watched once they land, so
      // the run reads what they say (#3289).
      if (!READ.includes(document.status) || document.stillReading) return;
      const before = versions.get(document.id);
      // One this watch has never seen was added while IncarnaMind runs: wait until it can be
      // searched, so the run reads it. A version that changes is read already.
      if (before === undefined && document.status !== "ready") return;
      versions.set(document.id, document.contentHash);
      if (before === document.contentHash) return;
      if (before !== undefined && document.readAlike?.includes(before)) return;
      // An added Document changed nothing, so the run names none.
      const documentName = before === undefined ? null : document.name;
      const folders = new Set(
        options.minds().flatMap((mind) => (mind.folderId === null ? [] : [mind.folderId])),
      );
      for (const folderId of folders) {
        if (options.folderDocuments(folderId).includes(document.id)) {
          watchFolder(folderId, documentName);
        }
      }
    },

    /** A Note joined a Folder: the same watch a Document's new version starts, for that Note. */
    mindJoinedFolder(mindId: string): void {
      contentsChanged([{ mindId, documentName: null }]);
    },

    /** Documents joined a Folder: its Notes are watched again, as for any change in it. */
    folderContentsChanged(folderId: string): void {
      watchFolder(folderId, null);
    },

    /** Seeds the versions known now, so the first change after start-up counts. */
    start(): void {
      versions ??= known();
    },

    close(): void {
      closed = true;
      for (const { timer } of waiting.values()) clearTimeout(timer);
      waiting.clear();
    },
  };
}

const nameOf = (error: unknown) => (error instanceof Error ? error.name : "unknown");
