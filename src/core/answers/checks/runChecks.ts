import type * as Y from "yjs";
import { settleFigureCheck } from "../../../shared/figureChecks";
/**
 * Checks claims already marked "checking", for Verify (#97) and Check this
 * Mind (#737): a cloud model six at a time, one on this computer one at a
 * time, each result written onto its mark as it comes. The monthly cap or a
 * plan's limit stops the run, and the claims left say why they weren't checked.
 */

import { resultFromParts, withFirstReading } from "../../../shared/claimParts";
import type {
  ClaimCheckAttributes,
  ClaimCheckFailure,
  ClaimCheckPart,
  ClaimCheckResult,
  ClaimFirstReading,
  RunStop,
  ThirdPartyReason,
} from "../../api";
import { MindReadOnlyError, NotFoundError } from "../../errors";
import type { LibraryLists } from "../../library/lists";
import type { MindContent } from "../../mindContent";
import type { PreparedChatModel } from "../../providers/chat";
import type { RecordCitePlace } from "../../recordCites/referents";
import type { Slots } from "../../runs/stop";
import type { ClaimCheckRequest } from "./claimCheck";
import type { DecisionReader, FirstReading } from "./decisionFirst";
import {
  type CheckRecord,
  type CheckRuns,
  checkRunOf,
  heardFrom,
  heardThrough,
  recordCheck,
  runClaimChecks,
} from "./runCheck";
import { updateCheck } from "./sentences";
import { waitLine } from "./waitLine";
import type { WiderRun } from "./widerRun";

// Six checked 12 sentences in about half the time three took on Claude and Kimi, with no rate-limit
// answer; eight saved little more (#1618).
const CLOUD_CLAIMS_AT_ONCE = 6;

/** How many claims a check sends to `prepared` at once; a model on this computer takes one at a time. */
export const claimsAtOnce = (prepared: PreparedChatModel): number =>
  prepared.provider.service ? CLOUD_CLAIMS_AT_ONCE : 1;

/** A claim marked "checking", and what its check sends. */
export interface QueuedClaim {
  id: string;
  claim: string;
  context: string;
  /** Its context is the deck's slide by this number that it is a line of, as the file holds it (#3455). */
  onSlide?: number;
  /** Its context is the workbook's sheet by this page number that it is a row of, as the file holds it (#3506). */
  onSheet?: number;
  cited?: ClaimCheckRequest["cited"];
  figures?: ClaimCheckRequest["figures"];
  /** The sentence as the Note has it, and where it starts there, for its record cites. */
  recordClaim?: string;
  place?: RecordCitePlace;
  /** Where it is checked, when not where the run's other claims are. */
  scope?: ClaimCheckRequest["scope"];
  previous?: EarlierCheck;
  priorParts?: readonly ClaimCheckPart[];
}

/** What an earlier check gave a sentence's very words: its parts, and what it judged them with. */
export interface EarlierCheck extends Pick<ClaimCheckAttributes, "judgedWith"> {
  parts: readonly ClaimCheckPart[];
}

/** `check`'s parts, or `parts` in their place, with what it judged them with; none without parts. */
export const earlierOf = (
  check: Pick<ClaimCheckAttributes, "judgedWith" | "parts"> | undefined,
  parts = check?.parts,
): EarlierCheck | undefined =>
  parts && { parts, ...(check?.judgedWith && { judgedWith: check.judgedWith }) };

export interface RunChecksOptions extends CheckRuns {
  content: Pick<MindContent, "edit">;
  claimCheck(request: ClaimCheckRequest): Promise<ClaimCheckResult>;
  withResult: WithResult;
  /** Keeps the text of the evidence the Mind's checks show (#79). */
  retainEvidence(mindId: string): void;
}

type WithResult = (
  check: ClaimCheckAttributes,
  result: ClaimCheckResult,
  at: string,
  blocks: Y.XmlFragment,
  mindId: string,
  sourceText?: string,
  priorParts?: readonly ClaimCheckPart[],
  before?: ClaimCheckAttributes | null,
  /** An earlier check of this very text, unlike `priorParts`, which may be of words since changed. */
  sameText?: EarlierCheck,
) => ClaimCheckAttributes;

/** A sentence's mark Not checked for `reason`: its figures and each part still checking say so too. */
export function notCheckedMark(
  check: ClaimCheckAttributes,
  blocks: Y.XmlFragment,
  landing: { withResult: WithResult; mindId: string; at: string },
  reason: ClaimCheckFailure,
  detail: string | null,
): ClaimCheckAttributes {
  const { at } = landing;
  const settled = settleFigureCheck(check, (basis) => ({
    ...basis,
    state: "not-checked",
    reason,
    detail,
    checkedAt: at,
  }));
  if (!check.parts) return settled;
  const parts = (settled.parts ?? check.parts).map(
    (part): ClaimCheckPart =>
      part.verdict === "checking" ? { ...part, verdict: "not-checked", reason, detail } : part,
  );
  return landing.withResult(
    { ...settled, parts },
    resultFromParts(parts),
    at,
    blocks,
    landing.mindId,
  );
}

/** What a run of checks shares: where its claims are checked, by which model, and when it stops. */
export interface ChecksRun {
  mindId: string;
  /** The check's request, whose line says when it waits on a rate limit (#2944). */
  requestId?: string;
  scope: ClaimCheckRequest["scope"];
  prepared: PreparedChatModel;
  /** Each sentence's reading by the decision model the User chose for checks (`readingsFirst`). */
  readFirst?: ReadFirst;
  thirdParty?: readonly ThirdPartyReason[];
  /** An outside agent started the run (#3317). */
  outside?: true;
  /** The Library's lists an outside agent's grant covers (#2525); absent when it has no grant. */
  outsideLists?: LibraryLists;
  signal: AbortSignal;
}

/** What a queued claim's check sends, in `run`. */
export function checkRequestOf(
  claim: QueuedClaim,
  run: ChecksRun,
  signal: AbortSignal,
): ClaimCheckRequest {
  return {
    claim: claim.claim,
    context: claim.context,
    ...(claim.onSlide !== undefined && { onSlide: claim.onSlide }),
    ...(claim.onSheet !== undefined && { onSheet: claim.onSheet }),
    ...(claim.cited && { cited: claim.cited }),
    ...(claim.figures && { figures: claim.figures }),
    scope: claim.scope ?? run.scope,
    model: run.prepared,
    ...(run.thirdParty && { thirdParty: run.thirdParty }),
    ...(run.outside && { outside: true }),
    ...(run.outsideLists && { outsideLists: run.outsideLists }),
    mindId: run.mindId,
    ...(claim.recordClaim !== undefined && { recordClaim: claim.recordClaim }),
    ...(claim.place && { place: claim.place }),
    cacheKey: run.mindId,
    signal,
  };
}

/**
 * A request as a key: what it sends, without its signal and its model (the run's own), and
 * without what its reading found, which the rest of it decides.
 */
function requestKey({
  signal: _signal,
  model: _model,
  about: _about,
  outsideLists: _outsideLists,
  ...sent
}: ClaimCheckRequest) {
  return JSON.stringify(sent, (_key, value: unknown) =>
    value instanceof Map ? [...value] : value instanceof Set ? [...value] : value,
  );
}

/** A request's reading by a decision model: what its scores lean to, known first, and all of it. */
type ReadFirst = (request: ClaimCheckRequest) => {
  leans: Promise<ClaimFirstReading | null>;
  read: Promise<FirstReading>;
};

/**
 * A run's sentences read by `reader` in front of their checks (#3118). What a request sends is
 * read once, by whoever asks first: a check started early, or the run, which asks for every
 * sentence at once. A reading whose request was stopped since is made again, as a check started
 * early that the run doesn't take is. A reading that fails leaves its sentence to its check.
 */
export function readingsFirst(
  read: (
    request: ClaimCheckRequest,
    reader: DecisionReader,
    leans: (firstReading: ClaimFirstReading) => void,
  ) => Promise<FirstReading>,
  reader: DecisionReader,
  mindId: string,
): ReadFirst {
  const made = new Map<string, { reading: ReturnType<ReadFirst>; signal: AbortSignal }>();
  return (request) => {
    const key = requestKey(request);
    const before = made.get(key);
    if (before && !before.signal.aborted) return before.reading;
    const leaning = Promise.withResolvers<ClaimFirstReading | null>();
    const whole = read(request, reader, leaning.resolve).catch((error: unknown) => {
      if (!request.signal.aborted)
        console.error(`A decision model's reading of a sentence in Note ${mindId} failed:`, error);
      return null;
    });
    void whole.then(() => leaning.resolve(null));
    const reading = { leans: leaning.promise, read: whole };
    made.set(key, { reading, signal: request.signal });
    return reading;
  };
}

/**
 * `claimCheck` behind the run's decision model: a sentence its reading marks never reaches the
 * check, and one it read without marking is checked with what the reading found to be about it.
 */
function behindReading(
  { readFirst }: ChecksRun,
  claimCheck: RunChecksOptions["claimCheck"],
): RunChecksOptions["claimCheck"] {
  if (!readFirst) return claimCheck;
  return async (request) => {
    const read = await readFirst(request).read;
    if (!read) return claimCheck(request);
    return "result" in read ? read.result : claimCheck({ ...request, about: read.about });
  };
}

/**
 * Checks started before a run's queue is made, as soon as each claim is known (#2532): a Note's
 * claims are checked while the model is still naming the rest. Only as many start as the run's
 * limit has free places, so none waits outside the run, where a provider's rate limit wouldn't
 * slow it (#1618). Once the run's queue is made from the Note as it is then, a check it would send
 * is taken from those started early only if it sends exactly the same, and what it reads besides
 * (the Library, a record cite's sources) hasn't changed; every other early check is stopped at
 * once and its result dropped, so no result lands that the run wouldn't have got.
 */
export function earlyChecks(
  claimCheck: RunChecksOptions["claimCheck"],
  run: ChecksRun,
  limit: Slots,
  record: CheckRecord | null = null,
) {
  interface Early {
    result: Promise<ClaimCheckResult>;
    stop: AbortController;
    /** What the check reads besides its request, as it was when it started, and as it is now. */
    read: string;
    readNow(): string;
    replied(): boolean;
    /** Tells the run that took the check that a model replied to it. */
    taken: (() => void) | null;
  }
  // Each check takes one of the run's places as it starts, after its sentence's reading.
  const placed: RunChecksOptions["claimCheck"] = (request) => limit.run(() => claimCheck(request));
  const started = new Map<string, Early[]>();
  // A check waiting for its sentence's reading has no place yet and takes one once it is read, so
  // it counts as one taken: else every claim named would start a check (#3118).
  let beingRead = 0;
  // One the run takes is its claim's own check, recorded by the run; one it doesn't is a claim of
  // its own, recorded here once it ends, when a model replied to it.
  const drop = (early: Early) => {
    early.stop.abort();
    const ended = (result: ClaimCheckResult | null) => {
      if (early.replied()) recordCheck(record, run.prepared, result);
    };
    early.result.then(ended, () => ended(null));
  };
  return {
    /**
     * `readNow` says what the check reads besides its request (the Library, the Note's record
     * choices): it is taken only if that is unchanged. False when no place was free to start it.
     */
    start(claim: QueuedClaim, readNow: () => string): boolean {
      if (limit.free() <= beingRead) return false;
      const stop = new AbortController();
      const heard = heardFrom(run.prepared, () => early.taken?.());
      const request = checkRequestOf(
        claim,
        { ...run, prepared: heard.prepared },
        AbortSignal.any([run.signal, stop.signal]),
      );
      const key = requestKey(request);
      const reading = run.readFirst?.(request).read;
      if (reading) {
        beingRead++;
        void reading.then(() => beingRead--);
      }
      const early: Early = {
        result: behindReading(run, placed)(request),
        stop,
        read: readNow(),
        readNow,
        replied: heard.replied,
        taken: null,
      };
      early.result.catch((error: unknown) => {
        // A check the run takes fails there, as any other does.
        if (stop.signal.aborted || !started.get(key)?.includes(early)) return;
        console.error(`A check started early for Note ${run.mindId} failed:`, error);
      });
      started.set(key, [...(started.get(key) ?? []), early]);
      return true;
    },
    /** Stops at once the early checks of claims the run won't send as they were sent. */
    keep(queued: readonly QueuedClaim[]): void {
      const wanted = new Map<string, number>();
      for (const claim of queued) {
        const key = requestKey(checkRequestOf(claim, run, run.signal));
        wanted.set(key, (wanted.get(key) ?? 0) + 1);
      }
      for (const [key, all] of started) {
        const each = all.filter((early) => {
          const same = early.readNow() === early.read;
          if (!same) drop(early);
          return same;
        });
        const kept = wanted.get(key) ?? 0;
        for (const early of each.slice(kept)) drop(early);
        started.set(key, each.slice(0, kept));
      }
    },
    /** The run's claim check: an early one that sends the same, or a new one. */
    claimCheck(request: ClaimCheckRequest): Promise<ClaimCheckResult> {
      const early = started.size === 0 ? undefined : started.get(requestKey(request))?.shift();
      if (!early) return placed(request);
      // The run's time limit stops it as it would the check the run sends.
      request.signal.addEventListener("abort", () => early.stop.abort(), { once: true });
      // A reply is the run's as it comes, not as the check settles: a run stopped or timed out
      // meanwhile has already recorded the claim (#2909).
      early.taken = () => heardThrough(request.model);
      if (early.replied()) early.taken();
      return early.result;
    },
    /** Stops every early check the run didn't take. */
    drop(): void {
      for (const each of started.values()) for (const early of each) drop(early);
      started.clear();
    },
  };
}

export async function runChecks(
  options: RunChecksOptions,
  run: ChecksRun & {
    queued: readonly QueuedClaim[];
    /** The limit on checks at once, when the run shares it with checks started before it. */
    slots?: Slots;
    /** What changes how many of the run's checks go at once, with `slots` (./widerRun). */
    width?: Pick<WiderRun, "wider" | "onLimit">;
  },
): Promise<{ checked: number; stop: RunStop | null }> {
  const { mindId, prepared, signal } = run;
  const requestId = run.requestId ?? "";
  const ran = checkRunOf(options, prepared, signal, mindId);
  // Ids only, never the sentence: where a check that never landed waited (#1741).
  const logged = (claim: QueuedClaim) => ({
    mindId,
    run: run.requestId ?? null,
    sentence: claim.id,
  });
  const write = (
    id: string,
    change: (check: ClaimCheckAttributes, blocks: Y.XmlFragment) => ClaimCheckAttributes,
  ) => {
    if (signal.aborted) return false;
    const kept = options.content.edit(mindId, (blocks) =>
      updateCheck(blocks, id, (check) => change(check, blocks)),
    );
    if (kept) options.retainEvidence(mindId);
    return kept;
  };

  let checked = 0;
  const atOnce = claimsAtOnce(prepared);
  const requestOf = (claim: QueuedClaim) => checkRequestOf(claim, run, signal);
  /** What the decision model's reading left a sentence: its Mark, or only what it leans to. */
  const marked = new Set<QueuedClaim>();
  const leaning = new Map<QueuedClaim, ClaimFirstReading>();
  const land = (claim: QueuedClaim, result: ClaimCheckResult) => {
    const at = options.now().toISOString();
    const first = leaning.get(claim);
    const landed = write(claim.id, (each, blocks) => {
      const mark = options.withResult(
        each,
        result,
        at,
        blocks,
        mindId,
        claim.claim,
        claim.priorParts,
        null,
        claim.previous,
      );
      return first ? withFirstReading(mark, first) : mark;
    });
    if (landed && result.verdict !== "not-checked") checked++;
    if (!signal.aborted) {
      options.log?.info("check.sentence.landed", {
        ...logged(claim),
        verdict: result.verdict,
        ...(result.verdict === "not-checked" && { reason: result.reason }),
        written: landed,
      });
    }
  };
  const written = (change: () => void) => {
    try {
      change();
    } catch (error) {
      // The sentence's check lands its Mark, and says so if that can't be written either.
      console.error(`A decision model's reading for Note ${mindId} couldn't be written:`, error);
    }
  };
  const lean = (claim: QueuedClaim, firstReading: ClaimFirstReading | null) => {
    if (!firstReading || leaning.get(claim) === firstReading) return;
    leaning.set(claim, firstReading);
    write(claim.id, (each) => withFirstReading(each, firstReading));
  };
  const show = (claim: QueuedClaim, read: FirstReading) => {
    if (!read) return;
    if (!("result" in read)) return lean(claim, read.firstReading);
    // The verdict is the decision model's own: what it leaned to is no first reading of another's.
    leaning.delete(claim);
    land(claim, read.result);
    marked.add(claim);
  };
  // Every sentence is read at once, not as its check gets a place: a reading shows in seconds.
  const { readFirst } = run;
  const readings = new Map(
    (readFirst ? run.queued : []).flatMap((claim) => {
      const reading = readFirst?.(requestOf(claim));
      if (!reading) return [];
      void reading.leans.then((firstReading) => written(() => lean(claim, firstReading)));
      return [[claim, reading.read.then((read) => written(() => show(claim, read)))] as const];
    }),
  );
  const claimCheck = behindReading(run, options.claimCheck);
  const { stop, outcomeError } = await runClaimChecks(
    run.queued,
    async (claim, check) => {
      await readings.get(claim);
      options.log?.info("check.sentence.started", logged(claim));
      return check(claimCheck, requestOf(claim));
    },
    {
      ...ran,
      concurrency: atOnce,
      ...(run.width && { wider: run.width.wider, onLimit: run.width.onLimit }),
      ...(run.requestId !== undefined &&
        options.waiting && {
          onPause: waitLine(ran.timers.now, (until) => options.waiting?.(requestId, until)),
        }),
      onOutcome(claim, outcome) {
        if (marked.has(claim)) return;
        if ("result" in outcome) {
          land(claim, outcome.result);
          return;
        }
        options.log?.warn("check.sentence.failed", { ...logged(claim), reason: outcome.reason });
        const landing = { withResult: options.withResult, mindId, at: options.now().toISOString() };
        write(claim.id, (each, blocks) =>
          notCheckedMark(each, blocks, landing, outcome.reason, outcome.detail),
        );
      },
    },
  );
  if (outcomeError !== null) {
    console.error(`A mark for Note ${mindId} couldn't be written:`, outcomeError.error);
    throw outcomeError.error;
  }
  return { checked, stop };
}

/**
 * Settles a check request's unfinished "checking" marks on exit without double-reporting a
 * read-only or missing Note failure already logged by the run itself.
 */
export function settleUnfinishedCheck(
  settle: () => void,
  mindId: string,
  runFailure: unknown,
): void {
  if (runFailure instanceof MindReadOnlyError || runFailure instanceof NotFoundError) return;
  try {
    settle();
  } catch (error) {
    if (
      error instanceof Error &&
      runFailure instanceof Error &&
      error.name === runFailure.name &&
      error.message === runFailure.message
    ) {
      return;
    }
    console.error(
      `The sentences still checked in Mind ${mindId} couldn't be marked stopped:`,
      error,
    );
  }
}
