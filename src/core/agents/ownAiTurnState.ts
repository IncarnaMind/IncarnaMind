import type {
  AgentToolName,
  NoteChangeApplied,
  NoteCitation,
  NoteDoing,
  NoteStep,
  NoteTurnEvent,
  SearchScope,
} from "../api";
import type { CheckVerdictTracker } from "../ownAiUsage";
import type * as noteAskPurpose from "./noteAskPurpose";
import type { createTurnChecks } from "./noteCheckShares";
import type { NoteChangesState } from "./noteTurnChanges";
import type { OwnAiNoteCheck } from "./ownRun";
import { createRunReadTracker, type RunReadTracker } from "./readCoverage";

export interface ActiveCall {
  tool: AgentToolName;
  summary: string;
  documentIds?: readonly string[];
  startingPython?: true;
}

/** A request of a run as its AI works on it, the first or one sent meanwhile and taken (#3765). */
export interface Taken extends NoteChangesState {
  turnId: string;
  startedAt: string;
  scope?: SearchScope;
  tracker: RunReadTracker;
  waitedMs: number;
  askingSince: number | null;
  compacted: boolean;
  doing: NoteDoing | null;
  written: string;
  lastToldReply: string;
  lastReplyToldAt: number;
  previewInput: string;
  previewResult: { reply: string; citations: NoteCitation[] };
  named: Map<string, Set<string>>;
  readDocIds: Set<string>;
  applied: NoteChangeApplied[];
  waiting: Map<string, { mindId: string; title: string; count: number }>;
  waitingRequests: Set<string>;
  made: { mindId: string; title: string }[];
  readOnly: boolean;
  keptYours: boolean;
  newerVersion: boolean;
  /** A call of IncarnaMind's that wrote something finished: marks, a page, a file. */
  wrote: boolean;
  steps: NoteStep[];
  /** The Documents this turn read. */
  found: Set<string>;
  calledSince: boolean;
  filesPrepareFailed?: boolean;
  /** Whether the turn ran with at least one Document laid out in the conversation's files (#4392). */
  documentsReadable?: boolean;
  /** Its calls still running, and its end, once its AI took a later request, kept until they end. */
  calls: number;
  activeCalls: ActiveCall[];
  closing: (() => void) | null;
  /** The requests of changes this request itself applied in the Note asked from. */
  own: Set<string>;
  turnChecks: ReturnType<typeof createTurnChecks>;
  checkAtSend?: OwnAiNoteCheck | undefined;
  wholeCheck?: {
    check: OwnAiNoteCheck;
    pending: boolean;
    step: Extract<NoteStep, { kind: "call" }>;
  };
  /** Final emitted turn event when a Check continues past the turn's end (#4138). */
  endedEvent?: NoteTurnEvent;
  endedStopped?: boolean;
  /** Whether usage data was enabled when this turn started and stayed enabled (#4048). */
  usageTracked: boolean;
  /** Whether `propose_changes` succeeded during this turn (#4048). */
  wroteNote: boolean;
  /** Whether `propose_changes` or `create_mind` carried verified Citations (#4048). */
  wroteCitations: boolean;
  /** A Check's request: whether its marks came back, or nothing was left to check (#4343). */
  checked?: boolean;
  /** Whether `propose_changes` or `report_check` already landed its result on this Note (#4213). */
  landedOnNote: "written" | "checked" | null;
  /** Checks run via `check_mind_yourself` + `report_check` in this turn, keyed by Note id (#4048). */
  checks: Map<string, { startedAt: number; verdicts: CheckVerdictTracker; hadReport: boolean }>;
  /** Blocks added or rewritten in place by a `meeting-notes` turn (#4270). */
  meetingWrite: noteAskPurpose.MeetingWriteAccumulator;
}

export const taking = (
  turnId: string,
  startedAt: string,
  usageTracked: boolean,
  turnChecks: ReturnType<typeof createTurnChecks>,
  scope?: SearchScope,
): Taken => ({
  turnId,
  startedAt,
  ...(scope && { scope }),
  tracker: createRunReadTracker(),
  waitedMs: 0,
  askingSince: null,
  compacted: false,
  doing: null,
  written: "",
  lastToldReply: "",
  lastReplyToldAt: Number.NEGATIVE_INFINITY,
  previewInput: "",
  previewResult: { reply: "", citations: [] },
  named: new Map(),
  readDocIds: new Set(),
  applied: [],
  waiting: new Map(),
  waitingRequests: new Set(),
  noteChanges: new Map(),
  made: [],
  readOnly: false,
  keptYours: false,
  newerVersion: false,
  wrote: false,
  steps: [],
  found: new Set(),
  calledSince: false,
  calls: 0,
  activeCalls: [],
  closing: null,
  own: new Set(),
  turnChecks,
  usageTracked,
  wroteNote: false,
  wroteCitations: false,
  landedOnNote: null,
  checks: new Map(),
  meetingWrite: { addedIds: [], rewrittenBefore: {}, requests: [] },
});

const LOOKS = new Set(["read", "find", "list", "web", "search", "other"]);
const RAN = new Set(["once", "suggested", "request"]);

/** Whether a request made, changed or saved something in IncarnaMind: a Note, a change, a file. */
export const landedIn = (of: Taken) =>
  of.wrote || of.applied.length > 0 || of.waiting.size > 0 || of.made.length > 0;

/** Whether a request changed, made or saved nothing, in IncarnaMind or with a tool of the AI's own. */
export const changedNothing = (of: Taken) =>
  !landedIn(of) &&
  of.steps.every(
    (step) =>
      step.kind !== "own" ||
      LOOKS.has(step.action.kind) ||
      (step.by !== undefined && !RAN.has(step.by)),
  );

/** How many Documents the turn has read, with those of its running reads and `previewDocIds`, each once. */
export function readDocCount(of: Taken, previewDocIds?: readonly string[]): number {
  let extra = 0;
  let seen: Set<string> | null = null;
  const addUnique = (ids: readonly string[] | undefined) => {
    if (!ids) return;
    for (const id of ids) {
      if (of.readDocIds.has(id) || seen?.has(id)) continue;
      if (!seen) seen = new Set();
      seen.add(id);
      extra += 1;
    }
  };
  for (const each of of.activeCalls) {
    if (each.tool === "read_passages") addUnique(each.documentIds);
  }
  addUnique(previewDocIds);
  return of.readDocIds.size + extra;
}
