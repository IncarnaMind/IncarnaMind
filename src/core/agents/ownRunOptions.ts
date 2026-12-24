import type { Logger, OwnAiClient, OwnAiRunner } from "../adapters";
import type { CheckShare } from "../answers/checks/judgedOutside";
import type {
  AgentPairing,
  MindCheckEarly,
  OwnAiCheckEnd,
  OwnAiCheckProgress,
  OwnAiCheckQuiet,
  OwnAiCheckStarted,
  ReplyCheckEnd,
} from "../api";
import type { UsageEventFields } from "../usageEvents";
import type { CheckRun, RunCall } from "./askedChecks";
import type { CheckRunExtras, CheckRunGrant } from "./checkRunGrant";
import type { DocumentsToCheckAgainst } from "./documentsToCheckAgainst";
import type { NoteCheckShareLease } from "./noteCheckShares";
import type { CheckTarget } from "./ownRunPrompts";
import type { RequestTraceStore } from "./requestTrace";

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
    onShareTask?: CheckRun["onShareTask"],
    requestTrace?: CheckRun["requestTrace"],
    narrow?: CheckRun["narrow"],
    extras?: CheckRunExtras,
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
