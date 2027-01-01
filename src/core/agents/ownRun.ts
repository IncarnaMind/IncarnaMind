/**
 * A check the User pressed with no model set up, run on their own command-line AI in the background
 * (ADR-0032, #3606, #3639): one run of the agent, Claude Code or Codex, with no window opened and no
 * chat kept in its app, given IncarnaMind's server with a grant for that Note and the check's Tools
 * alone (./askedChecks), which goes when the run ends, however it ends. Its marks land as they do
 * from the link route; the windows hear how it ended. An agent that can't run it so, or no agent at
 * all, leaves the check to the link.
 */
import type { Logger, OwnAiClient, OwnAiEnd, OwnAiFailure, OwnAiRunner } from "../adapters";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { type CheckShare, markRefused } from "../answers/checks/judgedOutside";
import type {
  AgentPairing,
  MindCheckEarly,
  OwnAiCheckEnd,
  OwnAiCheckProblem,
  OwnAiCheckProgress,
  OwnAiCheckQuiet,
  OwnAiCheckStart,
  OwnAiCheckStarted,
  ReplyCheckEnd,
} from "../api";
import { TranslatableError } from "../errors";
import type { UsageEventFields } from "../usageEvents";
import {
  CHECK_RUN_TOOLS,
  type CheckRefusalCause,
  type CheckRun,
  type RunCall,
  replyTargetId,
  type SingleSentenceCheckScope,
} from "./askedChecks";
import { createCheckPlaces, MOST_RUNS } from "./checkPlaces";
import { type CheckRunGrant, endGrant, openRunGrant } from "./checkRunGrant";
import { clientWaitsForToolsListed } from "./clients";
import type { DocumentsToCheckAgainst } from "./documentsToCheckAgainst";
import { isNewerVersionCheckStop } from "./newerVersionCheck";
import { type NoteCheckShareLease, standaloneNoteCheckShare } from "./noteCheckShares";
import { emptyScopeRefusal } from "./ownAiCheckStarted";
import { shouldRecheckOwnAiPreflight } from "./ownAiPreflight";
import { createCheckClock } from "./ownCheckClock";
import {
  collectRunningOwnChecks,
  createSharedCheckFeedback,
  startOwnCheckFeedback,
} from "./ownCheckFeedback";
import {
  checkCameBack,
  haltOf,
  lostConnection,
  PROBLEM_OF,
  resolveOwnCheckOutcome,
  saidOf,
  tracedEnd,
} from "./ownCheckProblems";
import { createCheckQuiet } from "./ownCheckQuiet";
import { createOwnCheckUsage } from "./ownCheckUsage";
import {
  type CheckAttempt,
  type CheckTarget,
  checkPromptFor,
  failureRank,
  goesNoFurther,
  joinObservation,
  type OwnAiNoteCheck,
  observeCheck,
  pickOwnAiCheckCandidate,
  pressedNote,
  RETRY_OTHER_PROGRAM,
  refusedBySafety,
  runNarrowedAttempt,
  SINGLE_RUN_INSTRUCTIONS,
  targetHasLink,
  WHOLE_NOTE_INSTRUCTIONS,
  widensToAllDocuments,
} from "./ownRunPrompts";

export { type OwnAiNoteCheck, type OwnAiNoteCheckEnd, ownAiClientOf } from "./ownRunPrompts";

import { createRunLeave } from "./ownRunLeave";
import {
  type RequestTraceStore,
  traceBackgroundCheck,
  traceError,
  traceForRun,
} from "./requestTrace";

type HeldBack = "access" | "local-mode" | "taken-back";

export interface OwnAiChecksOptions extends DocumentsToCheckAgainst {
  runner: OwnAiRunner | undefined;
  requestTraces?: RequestTraceStore;
  /**
   * The agents a Check of this target may run on now, the one connected or used last first: a
   * Note's or file's own Check may go where asking may not (#4292).
   */
  askable(target: CheckTarget): AgentPairing[];
  /** `called`: each call the run's own connections make, and no other connection's (#3955). */
  checkGrant(
    pairingId: string,
    mindId: string,
    stopped?: () => boolean,
    share?: CheckShare,
    called?: (call: RunCall) => void,
    onRepeated?: CheckRun["onRepeated"],
    runPrefix?: string,
    stoppedFor?: CheckRun["stoppedFor"],
    onShareTask?: (task: string) => void,
    requestTrace?: CheckRun["requestTrace"],
    narrow?: CheckRun["narrow"],
    extras?: Pick<CheckRun, "onShareChanged" | "nothingAsked" | "allDocuments">,
  ): CheckRunGrant;
  /** Acquires the Note's shared check so a concurrent conversation check draws from the same one (#4057). */
  acquireShare?(mindId: string): NoteCheckShareLease;
  replyCheckGrant?(
    pairingId: string,
    turnId: string,
    scopeMindId: string,
    stopped?: () => boolean,
    called?: (call: RunCall) => void,
    onRepeated?: CheckRun["onRepeated"],
    runPrefix?: string,
    stoppedFor?: CheckRun["stoppedFor"],
    requestTrace?: CheckRun["requestTrace"],
  ): CheckRunGrant;
  /** Waits until IncarnaMind's local agent socket is listening, or rejects if it can't open. */
  ensureReachable?(): Promise<void>;
  /**
   * Asks once for a connection made before this existed; false: the User said no, or took the
   * consent back in Settings › Privacy, which never asks again.
   */
  consented(pairing: AgentPairing): Promise<boolean>;
  /** Why a run of the agent for the Note may no longer go on, or null while it may. */
  heldBack(pairing: AgentPairing, target: CheckTarget): HeldBack | null;
  /** True when the Note was written by a newer IncarnaMind and cannot be edited (#4392). */
  mindReadOnly?(mindId: string): boolean;
  /** About how many of the Note's sentences hold no result yet. */
  toJudge?(mindId: string): number;
  /** Of the sentences a Note's check is to judge and the Note still holds, how many carry a result. */
  progress(mindId: string, share: CheckShare): { done: number; total: number; pending?: number };
  /** Unlanded sentences currently held by any live draw of `share`, on the Note as it stands now. */
  heldEarly?(mindId: string, share: CheckShare): MindCheckEarly["sentences"];
  /** Emits the sentences currently being checked so windows draw `EarlyMark` spinners (#4036). */
  checkingEarly?(event: MindCheckEarly): void;
  /** Calls `listener` whenever `mindId`'s Note content updates; returns its unsubscribe. */
  onMindUpdate?(mindId: string, listener: () => void): () => void;
  /**
   * Marks the sentences its runs, by `runPrefix`, left unrepaired from unretainable evidence as not
   * checked, and returns the count (#3961).
   */
  finalizeUnkept?(mindId: string, share: CheckShare | undefined, runPrefix: string): number;
  /** How long a check may go without a new result: 15 minutes unless a test says. */
  checkMs?: number;
  /** The most programs the checks of Notes and files run at once in all; 8 unless the host says. */
  mostPrograms?: number | undefined;
  /** Calls `listener` at each change that can end what `heldBack` allows; returns its end. */
  onReachChange(listener: () => void): () => void;
  started?(event: OwnAiCheckStarted): void;
  ended(end: OwnAiCheckEnd): void;
  /** How many of a Note's sentences its check has judged, as each report lands. */
  progressed?(progress: OwnAiCheckProgress): void;
  /** Nothing has come from a check's program for a minute, or something came again (#4995). */
  quiet?(event: OwnAiCheckQuiet): void;
  replyEnded?(end: ReplyCheckEnd): void;
  titleOf(mindId: string): string;
  /** Clock in milliseconds, for `check_run` duration bands (#4048); defaults to `Date.now`. */
  clock?(): number;
  /** Whether usage data is being collected right now, checked at start and finish (#4048). */
  usageEnabled?(): boolean;
  /** Called when a button-started check settles, for `check_run` usage data (#4048). */
  onCheckRun?(fields: UsageEventFields<"check_run">): void;
  /** Called when a run fails in a way that says the program's sign-in or binary changed. */
  onPreflightInvalidated?(client: OwnAiClient): void;
  /** Whether a pairing exists only from the Settings › AI tick (no external link setup). */
  isTickedOnly?(pairing: AgentPairing): boolean;
  /** Shared set of programs seen installed in this session across Ask and Check (#4260). */
  everInstalled?: Set<OwnAiClient>;
  lifetime: AbortSignal;
  log: Logger;
}

type CheckObservation = ReturnType<typeof observeCheck>;

export function createOwnAiChecks(options: OwnAiChecksOptions) {
  const running = new Map<
    string,
    {
      pairing: AgentPairing;
      observation: CheckObservation;
      kind: CheckTarget["kind"];
      narrow: boolean;
      mindId: string;
      at: string;
      begun: boolean;
      progress(): { done: number; total: number } | undefined;
      early(): MindCheckEarly | undefined;
      stopping(): boolean;
      ended: Promise<void>;
    }
  >();
  /** A press still deciding how the check goes, by Note: a second press waits for its answer. */
  const pressing = new Map<string, CheckAttempt>();
  const activeUsage = new Set<() => void>();
  const everInstalled = options.everInstalled ?? new Set<OwnAiClient>();
  let launched = 0;
  const places = createCheckPlaces(options.mostPrograms);

  function stopTarget(targetId: string): void {
    const queued = pressing.get(targetId);
    if (queued) {
      pressing.delete(targetId);
      queued.observation.note.stop();
    }
    running.get(targetId)?.observation.note.stop();
  }

  const pick = (
    runner: OwnAiRunner,
    target: CheckTarget,
    pairingId: string | undefined,
    tried: ReadonlySet<string>,
  ) =>
    pickOwnAiCheckCandidate({
      runner,
      target,
      pairingId,
      tried,
      askable: options.askable(target),
      everInstalled,
      ...(options.isTickedOnly && { isTickedOnly: options.isTickedOnly }),
      consented: options.consented,
    });

  function startTarget(
    target: CheckTarget,
    pairingId?: string,
    startedBy: OwnAiNoteCheck["startedBy"] = "button",
  ): CheckAttempt {
    // Another press is still deciding: this one goes as it goes, so no line waits for an end
    // that never comes.
    const isNarrow = target.kind === "note" && target.narrow !== undefined;
    const deciding = pressing.get(target.targetId);
    if (deciding && !deciding.observation.signal.aborted && deciding.narrow === isNarrow) {
      joinObservation(deciding.observation, startedBy);
      return deciding;
    }
    const already = running.get(target.targetId);
    if (already && !already.stopping() && already.narrow === isNarrow) {
      const progress = already.progress();
      return {
        started: Promise.resolve({
          kind: "started",
          pairing: already.pairing,
          ...(progress && { progress }),
        }),
        observation: joinObservation(already.observation, startedBy),
        narrow: already.narrow,
      };
    }
    const observation = observeCheck(startedBy);
    const started = (async () => {
      if (already) await already.ended;
      if (observation.signal.aborted) return { kind: "stopped" as const };
      return decide(target, pairingId, observation);
    })();
    const entry: CheckAttempt = { started, observation, narrow: isNarrow };
    pressing.set(target.targetId, entry);
    const decided = () => {
      if (pressing.get(target.targetId) === entry) pressing.delete(target.targetId);
    };
    void started.then(
      (start) => {
        if (start.kind !== "started") observation.settle(start);
        decided();
      },
      (error: unknown) => {
        options.log.warn("agents.ownCheckStartFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        observation.settle({ kind: "link" });
        decided();
      },
    );
    return entry;
  }

  async function decide(
    target: CheckTarget,
    pairingId: string | undefined,
    observation: CheckObservation,
  ): Promise<OwnAiCheckStart> {
    const canceled = observation.signal;
    const { runner } = options;
    if (!runner) return { kind: "link" };
    if (target.kind === "reply" && !options.replyCheckGrant) return { kind: "link" };
    const tried = new Set<string>();
    let checkUnsupported: OwnAiCheckStart | null = null;
    await options.documentsCurrent?.(canceled, target.scopeMindId, widensToAllDocuments(target));
    for (;;) {
      if (canceled.aborted) return { kind: "stopped" };
      const picked = await pick(runner, target, pairingId, tried);
      if (canceled.aborted) return { kind: "stopped" };
      if ("kind" in picked) {
        if (
          picked.kind === "problem" &&
          (RETRY_OTHER_PROGRAM.has(picked.problem) || picked.problem === "too-old") &&
          pairingId === undefined
        ) {
          checkUnsupported ??=
            picked.problem === "too-old" && picked.pairing.client === "opencode"
              ? { kind: "problem", pairing: picked.pairing, problem: "check-unsupported" }
              : picked;
          tried.add(picked.pairing.id);
          continue;
        }
        return picked.kind === "link" && checkUnsupported ? checkUnsupported : picked;
      }
      const { pairing, client } = picked;
      if (target.kind === "note" && options.mindReadOnly?.(target.scopeMindId)) {
        return { kind: "problem", pairing, problem: "newer-version" };
      }
      // Nothing starts with no Document to search: a reply's Check doesn't wait for its Note's
      // Documents being read as the Note's Check does (#3906), and a file's copies are left out
      // of its own check (#4244).
      const empty = options.emptyScope(target.scopeMindId, widensToAllDocuments(target), pairing);
      if (empty) return emptyScopeRefusal(pairing, empty);
      if (options.ensureReachable) {
        try {
          await options.ensureReachable();
        } catch (error) {
          if (!options.lifetime.aborted) {
            options.log.warn("agents.ownCheck.socketUnreachable", {
              path: "check",
              problem:
                error instanceof TranslatableError ? (error.wording?.key ?? "unknown") : "unknown",
              error: error instanceof Error ? error.name : "unknown",
            });
          }
          return { kind: "link" };
        }
      }
      if (canceled.aborted) return { kind: "stopped" };
      // The consent can wait as long as the User does: what it found may no longer hold.
      const held = options.heldBack(pairing, target);
      if (options.lifetime.aborted || held) {
        if (
          target.kind === "note" &&
          target.narrow &&
          (held === "local-mode" || held === "access")
        ) {
          return { kind: "problem", pairing, problem: held };
        }
        return { kind: "link" };
      }
      if (target.kind === "note" && target.onReady && !target.onReady(pairing.name)) {
        return { kind: "stopped" };
      }
      const start = await launch(runner, target, pairing, client, observation);
      if (
        start.kind === "problem" &&
        RETRY_OTHER_PROGRAM.has(start.problem) &&
        pairingId === undefined
      ) {
        checkUnsupported ??= start;
        tried.add(pairing.id);
        continue;
      }
      if (start.kind !== "link") return start;
      // An agent that can't be held to IncarnaMind's Tools here gives way to the next.
      tried.add(pairing.id);
    }
  }

  /**
   * Starts the run, settled once the request is about to reach the agent's model, or once the run
   * ended before: "link" when the agent can't be held to IncarnaMind's Tools as it is. A Note's
   * check starts more runs beside it as it starts, by how many sentences are to judge, and more as
   * its draws count them; it ends as the last of them ends.
   */
  function launch(
    runner: OwnAiRunner,
    target: CheckTarget,
    pairing: AgentPairing,
    client: OwnAiClient,
    observation: CheckObservation,
  ): Promise<OwnAiCheckStart> {
    const { startedBy } = observation.note;
    const canceled = observation.signal;
    if (canceled.aborted) return Promise.resolve({ kind: "stopped" });
    const stop = new AbortController();
    const clock = createCheckClock(options.checkMs);
    const signal = AbortSignal.any([options.lifetime, stop.signal, canceled, clock.signal]);
    const traceScope =
      target.kind === "reply"
        ? target.conversationId
        : (fileCheckIdOf(target.scopeMindId) ?? target.scopeMindId);
    const trace = traceBackgroundCheck(options, traceScope, pairing.id, client, signal);
    const usage = createOwnCheckUsage(options, activeUsage, { startedBy, pairing });
    const { verdicts } = usage;
    let over = false;
    const stopped = () => signal.aborted || over;
    let markEnded: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      markEnded = resolve;
    });
    const narrow = target.kind === "note" ? target.narrow : undefined;
    const wholeNote = target.kind === "note" && !narrow;
    const active = {
      pairing,
      observation,
      kind: target.kind,
      narrow: narrow !== undefined,
      mindId: target.scopeMindId,
      at: new Date().toISOString(),
      begun: false,
      progress: () => feedback?.currentProgress(),
      early: () => feedback?.currentEarly(),
      stopping: stopped,
      ended,
    };
    running.set(target.targetId, active);
    observation.setPairing(pairing);
    const shareLease =
      target.kind === "note"
        ? narrow
          ? standaloneNoteCheckShare()
          : (options.acquireShare?.(target.scopeMindId) ?? standaloneNoteCheckShare())
        : undefined;
    const share = shareLease?.share;
    launched += 1;
    const runPrefix = `pressed-${launched}:`;
    if (target.kind === "note" && target.again && share) share.everyParties.add(runPrefix);
    const runGrants = new Set<CheckRunGrant>();
    let landed = false;
    let marks = false;
    let anyRefused = false;
    let refusedProblem: CheckRefusalCause | null = null;
    let lost: OwnAiCheckProblem | null = null;
    let stoppedNewerVersion = false;
    let begun = false;
    let told: (start: OwnAiCheckStart) => void = () => undefined;
    const start = new Promise<OwnAiCheckStart>((resolve) => {
      told = resolve;
    });
    let runs = 0;
    let live = 0;
    let endedEarly = 0;
    let firstEnd: OwnAiEnd | null = null;
    let failedEnd: Extract<OwnAiEnd, { kind: "failed" }> | null = null;
    let failed: OwnAiFailure | null = null;
    let refusedPages = 0;
    const halted = () => goesNoFurther(failed, landed ? 0 : refusedPages);
    const { progressOf, feedback } = createSharedCheckFeedback(options, {
      mindId: target.scopeMindId,
      pairingId: pairing.id,
      requestId: runPrefix,
      share,
      wholeNote,
      publishObservation: (next) => observation.publish(next),
    });
    const quiet = wholeNote
      ? createCheckQuiet((now) =>
          options.quiet?.({ mindId: target.scopeMindId, pairingId: pairing.id, quiet: now }),
        )
      : undefined;
    // Only the check's own calls count for it: the agent's other connections, the User's own
    // session among them, may check the same Note meanwhile (#3955).
    const called = (call: RunCall) => {
      quiet?.came();
      if (checkCameBack(call)) landed = true;
      if (call.tool === "check_mind_yourself" && call.outcome === "done" && call.checkReport) {
        verdicts.record(call.checkReport.verdicts);
      }
      if (
        call.tool === "report_check" &&
        call.outcome === "done" &&
        call.summary !== "unread-sheet-parts"
      ) {
        // A report's count is the marks it made.
        if ((call.count ?? 0) > 0) marks = true;
        if (call.checkReport) {
          verdicts.record(call.checkReport.verdicts);
          clock.judged(call.checkReport.verdicts.map(({ id }) => id));
        }
      }
      const halt = haltOf(call);
      if (halt) {
        lost ??= halt;
        stop.abort();
      }
      if (isNewerVersionCheckStop(call, target.scopeMindId)) {
        stoppedNewerVersion = true;
        stop.abort();
      }
      feedback?.onToolDone(call, runsFor);
    };
    const offReach = options.onReachChange(() => {
      lost ??= options.heldBack(pairing, target);
      if (lost) stop.abort();
    });
    const prompt = checkPromptFor(target, options.titleOf(target.scopeMindId));

    /**
     * With every run over, whether sentences are still to judge: drawn by a run that ended with no
     * result for them, which go back to be drawn again, or never drawn. A run that stops early so
     * leaves them to one more run, up to a bound.
     */
    const orphansLeft = (): boolean => {
      if (!wholeNote || !shareLease || stopped() || lost || halted() || runs >= MOST_RUNS * 2)
        return false;
      const released = shareLease.releaseOwn();
      if (released) feedback?.syncEarly();
      const now = progressOf();
      return now?.pending !== undefined ? now.pending > 0 : released;
    };

    /** Before the first draw the share counts no sentence yet. */
    const moreToDraw = () => {
      const now = progressOf();
      return !now || now.total === 0 || now.pending !== 0;
    };
    const place = wholeNote
      ? places.join({
          helps: () => begun && !stopped() && !halted() && moreToDraw(),
          start: runOne,
        })
      : undefined;
    const runsFor = (total: number) => place?.needs(total);

    /** The check is to judge some sentences, and each the Note still holds has a result. */
    const judgedAll = () => {
      const now = progressOf();
      return now !== null && now.total > 0 && now.done === now.total;
    };
    /** The check's own clock ran out, not the User's Stop or the app's quitting. */
    const outOfTime = () =>
      clock.signal.aborted &&
      !stop.signal.aborted &&
      !canceled.aborted &&
      !options.lifetime.aborted;
    const stoppedFor = () =>
      lost === "access" || lost === "beyond-reach"
        ? ("unshared" as const)
        : !lost && outOfTime()
          ? ("time-limit" as const)
          : null;

    async function finish(): Promise<void> {
      over = true;
      place?.leave();
      clock.end();
      quiet?.end();
      usage.end();
      let result: OwnAiCheckEnd | undefined;
      try {
        offReach();
        await Promise.all([...runGrants].map((grant) => endGrant(grant, options.log)));
        runGrants.clear();
        if (running.get(target.targetId) === active) running.delete(target.targetId);
        let unkept = 0;
        if (!signal.aborted && !lost && !stoppedNewerVersion && options.finalizeUnkept) {
          try {
            unkept = options.finalizeUnkept(target.targetId, share, runPrefix);
          } catch (error) {
            options.log.warn("agents.ownCheckFinalizeUnkeptFailed", {
              mindId: target.scopeMindId,
              error: error instanceof Error ? error.name : "unknown",
            });
          }
        }
        if (unkept > 0) {
          landed = true;
          verdicts.addUnkept(unkept);
        }
        shareLease?.end();
        const sharedStillHeld = shareLease?.otherHeld() ?? false;
        const now = progressOf();
        const remaining = now ? Math.max(0, now.total - now.done) : 0;
        const notChecked = remaining + unkept;
        const outcome = resolveOwnCheckOutcome({
          lost,
          stoppedNewerVersion,
          aborted: signal.aborted,
          outOfTime: outOfTime(),
          landed,
          marks,
          sharedStillHeld,
          judgedAll: judgedAll(),
          failed,
          offline: failed !== null && lostConnection(failed, options.runner),
          anyRefused,
          refusedProblem,
          unkept,
          notChecked,
        });
        trace?.close(outcome.outcome, outcome);
        const said = saidOf(failedEnd, outcome.problem);
        if (!begun) {
          // Nothing reached the agent's model. One that can't be held to IncarnaMind's Tools as it
          // is leaves the check to the link with nothing said; any other says why in the press's line.
          if (outcome.outcome === "stopped") {
            told({ kind: "stopped" });
          } else if (firstEnd?.kind === "failed" && firstEnd.reason === "unsupported" && !lost) {
            if (targetHasLink(target, client)) {
              options.log.info("agents.ownCheckByLink", { client });
              told({ kind: "link" });
            } else {
              options.log.warn("agents.ownCheckEnded", { problem: "check-unsupported" });
              told({ kind: "problem", pairing, problem: "check-unsupported" });
            }
          } else {
            options.log.warn("agents.ownCheckEnded", { problem: outcome.problem ?? "failed" });
            usage.count("failed");
            told({ kind: "problem", pairing, problem: outcome.problem ?? "failed", ...said });
          }
          return;
        }
        usage.count(outcome.outcome === "landed" ? "done" : outcome.outcome);
        if (outcome.outcome === "failed" || failed !== null) {
          options.log.warn("agents.ownCheckEnded", {
            problem: outcome.problem ?? (failed ? PROBLEM_OF[failed] : "failed"),
            runs,
            notChecked,
          });
        } else {
          options.log.info("agents.ownCheckEnded", { outcome: outcome.outcome, runs, notChecked });
        }
        if (target.kind === "reply") {
          options.replyEnded?.({
            turnId: target.turnId,
            conversationId: target.conversationId,
            mindId: target.scopeMindId,
            pairingId: pairing.id,
            ...outcome,
          });
        } else {
          feedback?.clear();
          result = { mindId: target.scopeMindId, pairingId: pairing.id, ...outcome, ...said };
          if (wholeNote) options.ended(result);
        }
      } finally {
        feedback?.clear();
        if (running.get(target.targetId) === active) running.delete(target.targetId);
        shareLease?.end();
        markEnded();
        if (result) observation.settle({ kind: "complete", end: result, pairing });
      }
    }

    function runOne(): void {
      runs += 1;
      live += 1;
      const run = runs;
      const first = run === 1;
      const runStop = new AbortController();
      const runSignal = AbortSignal.any([signal, runStop.signal]);
      const recording = trace?.current();
      const runTrace = trace && recording && traceForRun(trace, recording, runs);
      const recorded = runTrace?.current();
      recorded?.record("run.start");
      const runStopped = () => stopped() || runStop.signal.aborted;
      // Each run gets its own grant so a late repeated refusal aborts ONLY that run (#3961).
      const runTasks = new Set<string>();
      const leaving = createRunLeave({
        stopped: runSignal,
        endable: runner.endsWhileWaiting?.(client) === true,
        share,
        tasks: runTasks,
      });
      const onRunRepeated: NonNullable<CheckRun["onRepeated"]> = (detail) => {
        anyRefused = true;
        refusedProblem ??= detail?.cause ?? "failed";
        if (share && detail) {
          markRefused(share, detail.tasks, detail.numbers);
          feedback?.syncEarly();
        }
        runStop.abort();
      };
      const runGrant = openRunGrant(options, target, {
        pairingId: pairing.id,
        stopped: runStopped,
        share,
        called,
        onRepeated: onRunRepeated,
        runPrefix,
        stoppedFor,
        onShareTask(task) {
          runTasks.add(task);
          shareLease?.claim(task);
        },
        requestTrace: runTrace?.current,
        narrow,
        onShareChanged: (kind) => feedback?.onShareChanged(kind),
        nothingAsked: leaving.nothingAsked,
      });
      runGrants.add(runGrant);
      const endRunGrant = async (): Promise<void> => {
        if (runGrants.delete(runGrant)) await endGrant(runGrant, options.log);
      };
      const waitForToolsListed = clientWaitsForToolsListed(client)
        ? runGrant.waitForToolsListed
        : undefined;
      place?.taken();
      void leaving
        .run(runner, {
          client,
          ...(runTrace && { trace: runTrace }),
          server: runGrant.launch,
          ...(waitForToolsListed && { waitForToolsListed }),
          tools: CHECK_RUN_TOOLS,
          instructions: wholeNote && share ? WHOLE_NOTE_INSTRUCTIONS : SINGLE_RUN_INSTRUCTIONS,
          ...(wholeNote && share && runGrant.rules && { rules: runGrant.rules }),
          prompt,
          progress(step) {
            quiet?.heard(run, step);
            if (step.kind === "model") runGrant.setModel?.(step.model);
          },
          started() {
            if (!first) return;
            // Throws for a file deleted meanwhile, before the press counts as begun (#5179).
            const total = wholeNote && share ? options.toJudge?.(target.scopeMindId) : undefined;
            begun = true;
            active.begun = true;
            quiet?.heard(run);
            startOwnCheckFeedback(options, {
              mindId: target.scopeMindId,
              wholeNote,
              total,
              pairing,
              at: active.at,
              feedback,
              told,
              runsFor,
            });
          },
        })
        .catch((error: unknown): OwnAiEnd => {
          recorded?.record("error", traceError(error));
          if (!runSignal.aborted) {
            options.log.warn("agents.ownCheckFailed", {
              error: error instanceof Error ? error.name : "unknown",
            });
          }
          return { kind: "failed", reason: "other" };
        })
        .then(async (end) => {
          place?.given();
          // End this run's grant as soon as it settles so its token never outlives its run (#3961).
          await endRunGrant();
          quiet?.settled(run);
          // Given back, the page its model wouldn't judge would stop every other run in turn.
          const leftPage = refusedBySafety(end) && !!share && markRefused(share, [...runTasks], []);
          if (leftPage) refusedPages += 1;
          feedback?.releaseWorkerTasks(runTasks);
          recorded?.record("run.end", { stopped: runSignal.aborted, result: tracedEnd(end) });
          if (!runSignal.aborted && shouldRecheckOwnAiPreflight(end)) {
            runner.invalidatePreflight?.(client);
            options.onPreflightInvalidated?.(client);
          }
          live -= 1;
          if (first) firstEnd = end;
          if (leaving.left()) endedEarly += 1;
          if (
            !runStop.signal.aborted &&
            end.kind === "failed" &&
            (failed === null || failureRank(end.reason) < failureRank(failed))
          ) {
            failed = end.reason;
            failedEnd = end;
          }
          // A run ended early isn't there to take over the pages of one that then fails (#4036).
          const takenOver = end.kind === "failed" && !runStop.signal.aborted && endedEarly > 0;
          if (
            live === 0 &&
            (takenOver ||
              ((failed === null || failed === "safety") &&
                (end.kind === "finished" || runStop.signal.aborted || leftPage))) &&
            orphansLeft()
          ) {
            if (takenOver) endedEarly -= 1;
            runOne();
          } else if (live === 0) {
            finish().catch((error: unknown) => {
              trace?.close("failed", traceError(error));
              options.log.warn("agents.ownCheckFinishFailed", {
                mindId: target.scopeMindId,
                error: error instanceof Error ? error.name : "unknown",
              });
              if (begun) {
                observation.settle({
                  kind: "complete",
                  pairing,
                  end: {
                    mindId: target.scopeMindId,
                    pairingId: pairing.id,
                    outcome: "failed",
                    problem: "failed",
                  },
                });
              } else {
                told({ kind: "problem", pairing, problem: "failed" });
              }
            });
          }
        })
        .finally(() => places.fill());
    }

    runOne();
    return start;
  }

  return {
    check(mindId: string, pairingId?: string, again?: boolean, all?: boolean) {
      return startTarget(pressedNote(mindId, again, all), pairingId).started;
    },
    checkFromConversation(mindId: string): OwnAiNoteCheck {
      return startTarget(
        { kind: "note", targetId: mindId, scopeMindId: mindId },
        undefined,
        "conversation",
      ).observation.note;
    },
    checkInProgress(mindId: string): OwnAiNoteCheck | undefined {
      const attempt = pressing.get(mindId);
      if (attempt && !attempt.observation.signal.aborted && !attempt.narrow)
        return attempt.observation.note;
      const active = running.get(mindId);
      if (active && !active.stopping() && !active.narrow) return active.observation.note;
    },
    stop(mindId: string): void {
      stopTarget(mindId);
    },
    runningChecks(): OwnAiCheckStarted[] {
      return collectRunningOwnChecks(running.values());
    },
    isRunning(mindId: string): boolean {
      const attempt = pressing.get(mindId);
      if (attempt && !attempt.observation.signal.aborted) return true;
      const active = running.get(mindId);
      return active !== undefined && !active.stopping();
    },
    checkNarrowed(input: {
      mindId: string;
      narrow: SingleSentenceCheckScope;
      signal: AbortSignal;
      onReady(agentName: string): boolean;
    }) {
      return runNarrowedAttempt(
        pressing.has(input.mindId) || running.has(input.mindId),
        () =>
          startTarget({
            ...pressedNote(input.mindId),
            narrow: input.narrow,
            onReady: input.onReady,
          }),
        input.signal,
      );
    },
    checkReply(
      target: { turnId: string; conversationId: string; mindId: string },
      pairingId?: string,
    ): Promise<OwnAiCheckStart> {
      return startTarget(
        {
          kind: "reply",
          targetId: replyTargetId(target.turnId),
          turnId: target.turnId,
          conversationId: target.conversationId,
          scopeMindId: target.mindId,
        },
        pairingId,
      ).started;
    },
    stopReply(turnId: string): void {
      stopTarget(replyTargetId(turnId));
    },
    clearUsage(): void {
      for (const drop of activeUsage) drop();
      activeUsage.clear();
    },
  };
}
