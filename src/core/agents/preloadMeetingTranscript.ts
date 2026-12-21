import type { Logger } from "../adapters";
import type { Effect } from "../api";
import type { AgentCheckTask } from "./access";
import type { ConversationHears } from "./askedChecks";
import type { OwnAiLiveMeeting } from "./noteRequestPrompt";
import { prepareCheckTaskOn } from "./preloadCheckTask";
import type { PreloadedNotePrompt } from "./preloadedRequest";
import type { PreloadedNoteDelivery, PreloadNoteFocus } from "./preloadNoteState";
import { createPreloadOfferState, type PreloadOfferActivity } from "./preloadOfferState";
import {
  createPreloadTranscriptState,
  type PreloadedMeetingTranscriptDelivery,
  type PreloadTranscriptActivity,
  type ReadWhole,
} from "./preloadTranscriptState";
import type { RunReadTracker } from "./readCoverage";

export { prepareCheckTaskOn };

export interface PreloadTranscriptAccess {
  preloadMeetingTranscript?(documentId: string): Promise<string | null>;
  deliverPreloadedMeetingTranscript?(record?: boolean): PreloadedMeetingTranscriptDelivery | null;
}

export interface AgentPreloadAccess extends PreloadTranscriptAccess {
  /** Silently pre-draws a whole-Note check task to offer on turn 1, or null with zero state changes (#4213). */
  preloadCheckTask?(mindId: string, again?: boolean): Promise<string | null>;
  /**
   * Revalidates live reach and records disclosure/activity once when the preloaded check offer is
   * delivered with `record` (#4213): the one `preloadCheckTask` gave as `drawn`, null for any other
   * (#4343). With no `record`, the request is only measured and nothing changes (#4341).
   */
  deliverPreloadedCheckTask?(drawn: string, record?: boolean): string | null;
  /** Silently renders the Note's named text (or window / unchanged notice) for a request (#4852). */
  preloadNoteText?(mindId: string, focus?: PreloadNoteFocus): PreloadedNotePrompt | null;
  /** Revalidates live reach and records version/activity on delivery of preloaded Note text (#4852). */
  deliverPreloadedNote?(record?: boolean, turnId?: string): PreloadedNoteDelivery | null;
  /** Commits or rolls back delivered preloaded Note state when its turn ends (#4852). */
  settlePreloadedNote?(succeeded: boolean, turnId?: string): void;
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
  deliverPreloadedCheckTask(drawn: string, record?: boolean): string | null;
  prepareMeetingTranscript(documentId: string): Promise<string | null>;
  deliverPreloadedMeetingTranscript(record?: boolean): PreloadedMeetingTranscriptDelivery | null;
  prepareNoteText(focus?: PreloadNoteFocus): PreloadedNotePrompt | null;
  deliverPreloadedNote(record?: boolean, turnId?: string): PreloadedNoteDelivery | null;
  settlePreloadedNote(succeeded: boolean, turnId?: string): void;
}

export function createConversationPreloadHooks<
  A extends PreloadTranscriptAccess & {
    deliverPreloadedCheckTask?(drawn: string, record?: boolean): string | null;
    preloadNoteText?(mindId: string, focus?: PreloadNoteFocus): PreloadedNotePrompt | null;
    deliverPreloadedNote?(record?: boolean, turnId?: string): PreloadedNoteDelivery | null;
    settlePreloadedNote?(succeeded: boolean, turnId?: string): void;
  },
>(deps: {
  getAccess: () => A | null;
  createAccess: () => A;
  setAccess: (access: A) => void;
  mindId?: string;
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
    deliverPreloadedCheckTask: (drawn: string, record?: boolean) =>
      deps.getAccess()?.deliverPreloadedCheckTask?.(drawn, record) ?? null,
    prepareMeetingTranscript: async (documentId: string) => {
      const candidate = deps.getAccess() ?? deps.createAccess();
      const transcript = await prepareMeetingTranscriptOn(candidate, documentId, deps.log);
      if (transcript !== null) deps.setAccess(candidate);
      return transcript;
    },
    deliverPreloadedMeetingTranscript: (record?: boolean) =>
      deps.getAccess()?.deliverPreloadedMeetingTranscript?.(record) ?? null,
    prepareNoteText: (focus?: PreloadNoteFocus) => {
      if (!deps.mindId) return null;
      const candidate = deps.getAccess() ?? deps.createAccess();
      const prepared = candidate.preloadNoteText?.(deps.mindId, focus) ?? null;
      if (prepared !== null) deps.setAccess(candidate);
      return prepared;
    },
    deliverPreloadedNote: (record?: boolean, turnId?: string) =>
      deps.getAccess()?.deliverPreloadedNote?.(record, turnId) ?? null,
    settlePreloadedNote: (succeeded: boolean, turnId?: string) => {
      deps.getAccess()?.settlePreloadedNote?.(succeeded, turnId);
    },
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
  documentsNamed: (
    documentIds: readonly string[],
  ) => { id: string; name: string; contentHash?: string }[];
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
    currentName: (id) => deps.documentsNamed([id])[0]?.name ?? null,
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
      deliverPreloadedCheckTask: (drawn: string, record?: boolean) => offer.deliver(drawn, record),
      preloadMeetingTranscript: (documentId: string) => transcript.prepare(documentId),
      deliverPreloadedMeetingTranscript: (record?: boolean) => transcript.deliver(record),
    },
  };
}
