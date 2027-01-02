import type * as Y from "yjs";
import type { CoreAdapters } from "../adapters";
import type { HandedMarks } from "../agentFiles/handOver";
import type { createAgents } from "../agents";
import type { createAcpNarrowChecks } from "../agents/acpNarrowCheck";
import type { FoundClaim } from "../agents/handedFiles";
import type { createNoteQuoteGate } from "../agents/noteQuoteGate";
import type { OwnAiConversations } from "../agents/ownAiConversations";
import type { createOwnAiChecks } from "../agents/ownRun";
import type { createAnswers } from "../answers";
import type { createChecks } from "../answers/checks";
import type { CheckedFileNow } from "../answers/checks/checkedFileNow";
import type { createCheckItems } from "../answers/checks/checkItems";
import type { createDecisionChoice } from "../answers/checks/decisionChoice";
import type { createReplyContent } from "../answers/checks/replyContent";
import type { LiveTranscript } from "../answers/liveTranscript";
import type { AgentPairing, CallHelpKind, CoreApi, Document, Meeting } from "../api";
import type { createCalendars } from "../calendars";
import type { createCheckpoints } from "../checkpoints";
import type { createDocuments } from "../documents";
import type { createExamples } from "../examples";
import type { createLayouts } from "../layout";
import type { createLibrary } from "../library";
import type { createMeetings } from "../meetings";
import type { createMeetingCandidateReview } from "../meetings/candidateReviews";
import type { createMeetingFill } from "../meetings/fill";
import type { MemoCue } from "../meetings/memo";
import type { createMindContent } from "../mindContent";
import type { createChat } from "../providers/chat";
import type { createSettings } from "../settings";
import type { createWordImports } from "../wordImports";
import type { Core } from "./types";

export interface CoreLate {
  acpNarrowChecks: ReturnType<typeof createAcpNarrowChecks> | undefined;
  addDocuments: (
    paths: string[],
    options?: Parameters<CoreApi["addDocuments"]>[1],
    onNew?: (documentId: string) => void,
  ) => ReturnType<CoreApi["addDocuments"]>;
  agents: ReturnType<typeof createAgents>;
  agentsLocalModeChanged: () => Promise<void>;
  agentsMindsChanged: () => void;
  agentsModelChanged: (ready: boolean) => void;
  allowFixQuote: ReturnType<typeof createNoteQuoteGate>["allowFixQuote"];
  allowDocumentQuote: ReturnType<typeof createNoteQuoteGate>["allowDocumentQuote"];
  sentenceGateFor: ReturnType<typeof createNoteQuoteGate>["sentenceGateFor"];
  announceTagged: (documentIds: readonly string[]) => void;
  answers: ReturnType<typeof createAnswers>;
  api: Core | null;
  calendars: ReturnType<typeof createCalendars>;
  calendarsLocalModeChanged: () => void;
  candidateReviews: ReturnType<typeof createMeetingCandidateReview>;
  chat: ReturnType<typeof createChat>;
  chatGptChanged: () => void;
  chatGptLimitsChanged: () => void;
  checkedFileNow: CheckedFileNow;
  checkItems: ReturnType<typeof createCheckItems>;
  checkpoints: ReturnType<typeof createCheckpoints>;
  checks: ReturnType<typeof createChecks>;
  claudeAccountChanged: () => void;
  claudeCodeInstallLocalModeChanged: () => void;
  checkRunning: () => boolean;
  clearFilesOnLocalMode: (localOnly: boolean, toggled: boolean) => Promise<void>;
  clearMindsFiles: ((mindIds: readonly string[]) => Promise<void>) | undefined;
  content: ReturnType<typeof createMindContent>;
  copilotChanged: () => void;
  dataFlowsChanged: () => Promise<void>;
  decisionChoice: ReturnType<typeof createDecisionChoice>;
  documents: ReturnType<typeof createDocuments>;
  embeddingChanged: () => void;
  examples: ReturnType<typeof createExamples>;
  fileHasUncheckedText: (mindId: string) => boolean;
  fileInBoundFolder: (
    documentId: string,
  ) => ReturnType<ReturnType<typeof createLibrary>["file"]> | null;
  givenFirstLine: ((mindId: string, fragment: Y.XmlFragment) => string | null) | undefined;
  handedMarks: (
    mindId: string,
    reach: ReadonlySet<string> | null,
  ) => Omit<HandedMarks, "needLook" | "left"> & {
    needLook: (FoundClaim & { checkId: string })[];
    places: ReadonlyMap<string, string | null>;
    supportedIds: string[];
    outdated: { all: number; look: number };
  };
  isExampleDocument: (documentId: string) => boolean;
  isLive: (meeting: Meeting) => boolean;
  layouts: ReturnType<typeof createLayouts>;
  library: ReturnType<typeof createLibrary>;
  libraryDocumentChanged: (document: Document) => void;
  lifetime: AbortController;
  listMeetings: (() => Meeting[]) | undefined;
  liveMeetings: Map<string, string | null | undefined>;
  liveTranscriptOf: (mindId: string, question: string) => Promise<LiveTranscript | null>;
  meetingFill: ReturnType<typeof createMeetingFill>;
  meetingHelpOf: (mindId: string, question: { id?: string; text: string }) => CallHelpKind | null;
  meetingOf: (meetingId: string) => Meeting;
  meetings: ReturnType<typeof createMeetings>;
  noteCallOf: (mindId: string) => { live: boolean; transcript: string | null } | null;
  noteReadAgain: ((mindId: string) => void) | undefined;
  ownAiChecks: ReturnType<typeof createOwnAiChecks>;
  ownAiConversations: OwnAiConversations;
  ownAiRunsOn: (mindId: string) => Promise<AgentPairing | null>;
  prepareRerank: () => void;
  processed: (documentId: string, staleHash?: string) => Promise<void>;
  readinessChanged: () => Promise<void>;
  readsTimedByWriter: (path: string) => boolean;
  rebuildFigureRetention: (mindId: string) => void;
  rebuildMayHaveProgressed: () => void;
  recording: boolean;
  replyContent: ReturnType<typeof createReplyContent>;
  replyToCheck: (turnId: string) => NonNullable<ReturnType<OwnAiConversations["turnForCheck"]>>;
  replyTurns: OwnAiConversations | null;
  retainCheckEvidence: ((mindId: string) => void) | null;
  settings: ReturnType<typeof createSettings>;
  stopFileChecks: ((ids: readonly string[]) => void) | undefined;
  stopMeeting: (meetingId: unknown) => Meeting;
  syncMeetingTemplate: ((mindId: string) => void) | undefined;
  transcriber: CoreAdapters["transcriber"];
  transcriptCues: (
    documentId: string,
    expected?: string,
  ) => Promise<(MemoCue & { target: string })[]>;
  transcriptSaved: (meetingId: string) => void;
  transcriptWritten: (meetingId: string) => void;
  transcriptionGateChanged: () => Promise<void>;
  wordImports: ReturnType<typeof createWordImports>;
}

export type BindLate = <K extends keyof CoreLate>(values: Pick<CoreLate, K>) => void;

export interface Stage0 {
  readonly adapters: CoreAdapters;
  readonly late: CoreLate;
  readonly bind: BindLate;
}

export function createCoreLate(): { late: CoreLate; bind: BindLate } {
  const store: Partial<CoreLate> = {};
  const bind: BindLate = (values) => {
    Object.assign(store, values);
  };
  const late = new Proxy(store, {
    get(target, prop) {
      if (typeof prop === "string" && !(prop in target)) {
        throw new ReferenceError(`CoreLate.${prop} read before initialization`);
      }
      return Reflect.get(target, prop);
    },
  }) as CoreLate;
  return { late, bind };
}
