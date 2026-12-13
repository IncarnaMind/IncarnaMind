import type { Logger } from "../adapters";
import type { Effect } from "../api";
import { type AgentCheckTask, type AgentReadResult, AgentRefusedError } from "./access";
import type { ConversationHears } from "./askedChecks";
import type { OwnAiLiveMeeting } from "./noteRequestPrompt";
import { prepareCheckTaskOn } from "./preloadCheckTask";
import { createPreloadOfferState, type PreloadOfferActivity } from "./preloadOfferState";
import type { RunCallRead, RunReadTracker } from "./readCoverage";

export { prepareCheckTaskOn };

export interface PreloadedMeetingTranscriptDelivery {
  readonly documentId: string;
  readonly json: string;
  readonly read: RunCallRead;
  readonly newlyRecorded: boolean;
}

export interface PreloadTranscriptActivity {
  pairingId: string;
  tool: "read_passages";
  summary: string;
  outcome: "done";
  problem: null;
  count: number;
  documentIds: string[];
  effects: Effect[];
  durationMs: 0;
}

interface PreparedMeetingTranscript {
  readonly documentId: string;
  readonly documentName: string;
  readonly json: string;
  readonly passageCount: number;
  readonly read: RunCallRead;
  readonly contentHash: string;
  delivered: boolean;
}

export interface PreloadTranscriptAccess {
  preloadMeetingTranscript?(documentId: string): Promise<string | null>;
  deliverPreloadedMeetingTranscript?(record?: boolean): PreloadedMeetingTranscriptDelivery | null;
}

export interface AgentPreloadAccess extends PreloadTranscriptAccess {
  /** Silently pre-draws a whole-Note check task to offer on turn 1, or null with zero state changes (#4213). */
  preloadCheckTask?(mindId: string, again?: boolean): Promise<string | null>;
  /** Revalidates live reach and records disclosure/activity once when the preloaded check offer is delivered (#4213). */
  deliverPreloadedCheckTask?(record?: boolean): string | null;
}

const utf8 = new TextEncoder();

/**
 * Reads a Transcript whole, with `most`, the UTF-8 bytes it may take as sent where the program has
 * a number (#4341).
 */
type ReadWhole = (
  documentId: string,
) => Promise<{ result: AgentReadResult; read: RunCallRead; most: number | undefined }>;

export function createPreloadTranscriptState(deps: {
  pairingId: string;
  readDocumentsEffect: Effect;
  clipSummary: (title: string) => string;
  canReadPassages: () => boolean;
  readWhole: ReadWhole;
  liveReach: () => ReadonlySet<string>;
  currentContentHash: (documentId: string) => string | null;
  recordDisclosure: (documentId: string) => void;
  recordActivity: (entry: PreloadTranscriptActivity) => void;
  reportError: (error: unknown) => void;
}) {
  let prepared: PreparedMeetingTranscript | null = null;

  return {
    async prepare(documentId: string): Promise<string | null> {
      prepared = null;
      if (!documentId || !deps.canReadPassages()) return null;
      try {
        const { result, read, most } = await deps.readWhole(documentId);
        if (
          result.next !== null ||
          result.notRead !== undefined ||
          read.incomplete ||
          result.passages.length === 0
        ) {
          return null;
        }
        const json = JSON.stringify(result);
        if (most !== undefined && utf8.encode(json).length > most) return null;
        const contentHash = deps.currentContentHash(result.documentId) ?? read.contentHash;
        prepared = {
          documentId: result.documentId,
          documentName: result.document.trim(),
          json,
          passageCount: result.passages.length,
          read,
          contentHash,
          delivered: false,
        };
        return json;
      } catch {
        return null;
      }
    },
    deliver(record = true): PreloadedMeetingTranscriptDelivery | null {
      const current = prepared;
      if (!current) return null;
      try {
        if (!deps.liveReach().has(current.documentId)) return null;
        const liveHash = deps.currentContentHash(current.documentId);
        if (liveHash === null || liveHash !== current.contentHash) return null;
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) deps.reportError(error);
        return null;
      }
      if (!record || current.delivered) {
        return {
          documentId: current.documentId,
          json: current.json,
          read: current.read,
          newlyRecorded: false,
        };
      }
      current.delivered = true;
      deps.recordDisclosure(current.documentId);
      try {
        deps.recordActivity({
          pairingId: deps.pairingId,
          tool: "read_passages",
          summary: deps.clipSummary(current.documentName),
          outcome: "done",
          problem: null,
          count: current.passageCount,
          documentIds: [current.documentId],
          effects: [deps.readDocumentsEffect],
          durationMs: 0,
        });
      } catch (error) {
        deps.reportError(error);
      }
      return {
        documentId: current.documentId,
        json: current.json,
        read: current.read,
        newlyRecorded: true,
      };
    },
  };
}

export async function prepareMeetingTranscriptOn(
  access: PreloadTranscriptAccess,
  documentId: string,
  log?: Logger,
): Promise<string | null> {
  if (!access.preloadMeetingTranscript) return null;
  try {
    return await access.preloadMeetingTranscript(documentId);
  } catch (error) {
    log?.warn("agents.prepareMeetingTranscript.failed", {
      documentId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export interface ConversationPreloadHooks {
  prepareCheckTask(again?: boolean): Promise<string | null>;
  deliverPreloadedCheckTask(record?: boolean): string | null;
  prepareMeetingTranscript(documentId: string): Promise<string | null>;
  deliverPreloadedMeetingTranscript(record?: boolean): PreloadedMeetingTranscriptDelivery | null;
}

export function createConversationPreloadHooks<
  A extends PreloadTranscriptAccess & {
    deliverPreloadedCheckTask?(record?: boolean): string | null;
  },
>(deps: {
  getAccess: () => A | null;
  createAccess: () => A;
  setAccess: (access: A) => void;
  prepareCheck: (access: A, again?: boolean) => Promise<string | null>;
  log?: Logger;
}): ConversationPreloadHooks {
  return {
    prepareCheckTask: async (again?: boolean) => {
      const candidate = deps.getAccess() ?? deps.createAccess();
      const task = await deps.prepareCheck(candidate, again);
      if (task !== null) deps.setAccess(candidate);
      return task;
    },
    deliverPreloadedCheckTask: (record?: boolean) =>
      deps.getAccess()?.deliverPreloadedCheckTask?.(record) ?? null,
    prepareMeetingTranscript: async (documentId: string) => {
      const candidate = deps.getAccess() ?? deps.createAccess();
      const transcript = await prepareMeetingTranscriptOn(candidate, documentId, deps.log);
      if (transcript !== null) deps.setAccess(candidate);
      return transcript;
    },
    deliverPreloadedMeetingTranscript: (record?: boolean) =>
      deps.getAccess()?.deliverPreloadedMeetingTranscript?.(record) ?? null,
  };
}

export function attachDeliveredMeetingTranscript(
  meeting: OwnAiLiveMeeting | null,
  prepared: string | undefined,
  deliver: ((record?: boolean) => PreloadedMeetingTranscriptDelivery | null) | undefined,
  recordDelivery: boolean,
  target: {
    readDocIds: Set<string>;
    found: Set<string>;
    tracker: RunReadTracker;
  } | null,
): OwnAiLiveMeeting | null {
  if (prepared === undefined || !meeting?.stopped || !meeting.documentId) return meeting;
  const delivered = deliver?.(recordDelivery) ?? null;
  if (!delivered || delivered.documentId !== meeting.documentId) return meeting;
  if (recordDelivery && target) {
    target.readDocIds.add(delivered.documentId);
    target.found.add(delivered.documentId);
    target.tracker.recordRead(delivered.read);
    target.tracker.recordDocumentTool();
  }
  return { ...meeting, preloadedTranscript: delivered.json };
}

export async function prepareMeetingTranscriptForTurn(
  turn: { purpose?: unknown; quote: string; reviseProposal?: unknown },
  isMeetingNotes: boolean,
  liveMeeting: () => OwnAiLiveMeeting | null,
  prepare: ((documentId: string) => Promise<string | null>) | undefined,
): Promise<string | undefined> {
  if (!isMeetingNotes || turn.quote !== "" || turn.reviseProposal) return undefined;
  const meeting = liveMeeting();
  if (!meeting?.stopped || !meeting.documentId) return undefined;
  return (await prepare?.(meeting.documentId)) ?? undefined;
}

export function transcriptFingerprint<P extends { contentHash: string }>(
  passages: readonly P[],
  timedTextOf: (passage: P) => string | undefined,
): string | null {
  if (passages.length === 0) return null;
  return passages
    .map((each) => `${each.contentHash}\u0000${timedTextOf(each) ?? ""}`)
    .join("\u0001");
}

export function createAccessPreloadStates<R, P extends { contentHash: string }>(deps: {
  pairingId: string;
  readDocumentsEffect: Effect;
  clipSummary: (title: string) => string;
  checkReach: () => ReadonlySet<string>;
  readReach: () => ReadonlySet<string>;
  canReadPassages: () => boolean;
  readWhole: ReadWhole;
  passagesBetween: (documentId: string, from: number, to: number) => readonly P[];
  passageReading: (passage: P) => { timedText?: string };
  documentsNamed: (documentIds: readonly string[]) => { id: string; contentHash?: string }[];
  passage: (passageId: string) => { contentHash?: string } | null;
  speakersOf: (documentId: string) => string;
  recordDisclosure: (
    tool: "check_mind_yourself" | "read_passages",
    docIds: readonly string[],
  ) => void;
  recordActivity: (entry: PreloadOfferActivity | PreloadTranscriptActivity) => void;
  reportError: (error: unknown) => void;
  preloadChecks: () => ReturnType<NonNullable<ConversationHears["preloadChecks"]>> | undefined;
}) {
  const offer = createPreloadOfferState<R>({
    pairingId: deps.pairingId,
    readDocumentsEffect: deps.readDocumentsEffect,
    clipSummary: deps.clipSummary,
    liveReach: deps.checkReach,
    documentsNamed: deps.documentsNamed,
    passage: deps.passage,
    speakersOf: deps.speakersOf,
    recordDisclosure: (docIds) => deps.recordDisclosure("check_mind_yourself", docIds),
    recordActivity: deps.recordActivity,
    reportError: deps.reportError,
  });
  const transcript = createPreloadTranscriptState({
    pairingId: deps.pairingId,
    readDocumentsEffect: deps.readDocumentsEffect,
    clipSummary: deps.clipSummary,
    canReadPassages: deps.canReadPassages,
    readWhole: deps.readWhole,
    liveReach: deps.readReach,
    currentContentHash: (id) => {
      const fp = transcriptFingerprint(
        deps.passagesBetween(id, 0, Number.MAX_SAFE_INTEGER),
        (each) => deps.passageReading(each).timedText,
      );
      if (fp === null) return null;
      return `${deps.documentsNamed([id])[0]?.contentHash ?? ""}\u0002${fp}`;
    },
    recordDisclosure: (documentId) => deps.recordDisclosure("read_passages", [documentId]),
    recordActivity: deps.recordActivity,
    reportError: deps.reportError,
  });
  return {
    offer,
    methods: {
      preloadCheckTask(
        this: {
          checkMindYourself(input: { mindId: string; again?: boolean }): Promise<AgentCheckTask>;
        },
        mindId: string,
        again?: boolean,
      ) {
        return offer.preload(mindId, deps.preloadChecks(), () =>
          this.checkMindYourself({ mindId, ...(again && { again: true }) }),
        );
      },
      deliverPreloadedCheckTask: (record?: boolean) => offer.deliver(record),
      preloadMeetingTranscript: (documentId: string) => transcript.prepare(documentId),
      deliverPreloadedMeetingTranscript: (record?: boolean) => transcript.deliver(record),
    },
  };
}
