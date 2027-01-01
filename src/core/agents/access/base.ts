import type { MessageKey, MessageParams } from "../../../shared/i18n";
import type { SheetDeliveryStore } from "../../answers/checks/judgedOutside";
import type { AgentOpened, AgentToolName, CitationRecheck, Effect } from "../../api";
import type { WindowedPassage } from "../../documents/search";
import type { CallHears, CallStarting, RunGrant } from "../askedChecks";
import type { createCheckRulesTracker } from "../checkRulesPaging";
import type { createGivenHandles } from "../handleRepair";
import type { RequestWords } from "../leftOutNote";
import type { createNewerVersionCheckStopper } from "../newerVersionCheck";
import type { createOtherLanguageSearch } from "../otherLanguageSearch";
import type { JudgingRules } from "../ownCheck";
import type { PassageCiteRegistry } from "../passageCites";
import type { createPassageWindowFormatter } from "../passageWindowFormat";
import type { PhraseSentence } from "../phraseScan";
import type { PhrasePageEntry } from "../phraseScanState";
import type { SilentPreloadState } from "../preloadCheckTask";
import type { createAccessPreloadStates } from "../preloadMeetingTranscript";
import type { RunCallDeclaredScope, RunCallRead } from "../readCoverage";
import type { directLookups } from "../referencesBeside";
import type { ReplyWritingLandControl } from "../replyWritingTypes";
import type { JsonSize, ResultBound } from "../resultBound";
import type { partReadCursor } from "../runCallTypes";
import type { sessionReadsOf } from "../sessionReads";
import type { createWorkbookSheetTracker } from "../workbookSheetReuse";
import type { createWorkOut } from "../workings";
import type { createCheckedItem } from "./checkedItem";
import type { AgentAccessDeps } from "./deps";
import type { AdmittedPairing, AgentProposeInput, Done } from "./noteTypes";
import type { PartPlan } from "./partPlan";
import type {
  AgentPartResult,
  AgentPhraseResult,
  AgentReadInput,
  AgentSearchInput,
} from "./readTypes";

export type Say = (key: MessageKey, params?: MessageParams) => string;

export type AccessCall = <T>(
  tool: AgentToolName,
  summary: string,
  effects: Effect[],
  run: (pairing: AdmittedPairing, hears: CallHears | null) => Promise<Done<T>> | Done<T>,
  failureSummary?: () => string,
  starting?: (pairing: AdmittedPairing) => CallStarting,
  silentPreload?: SilentPreloadState<T>,
  skipBeforeToolCall?: boolean,
) => Promise<T>;

export interface AccessStage1 {
  /** Text the AI writes, as it goes into a Note or file; `mindId` for one that is there already. */
  cleanWritten(text: string, mindId?: string): string;
  readonly pairingId: string;
  readonly grant: RunGrant | undefined;
  readonly askedIn: string | null;
  readonly deps: AgentAccessDeps;
  readonly bound: ResultBound;
  readonly currentPartBound: () => ResultBound;
  readonly resultFits: (value: object) => boolean;
  readonly fitWhile: <R extends object>(
    total: number,
    build: (count: number) => R,
  ) => { result: R; count: number };
  readonly passageCites: PassageCiteRegistry;
  readonly given: () => ReturnType<typeof createGivenHandles>;
  readonly t: Say;
  readonly ownPending: Set<string>;
  /** What the last request this program read from IncarnaMind brought of its Note. */
  readonly lastRead: { request: RequestWords | null };
  readonly otherLanguages: ReturnType<typeof createOtherLanguageSearch>;
  readonly rechecked: Map<string, { hash: string | null; now: CitationRecheck }>;
  readonly opened: (item: AgentOpened["item"]) => void;
  readonly pictureLimit: { max: number };
  readonly conversationFiles: boolean;
  readonly internalProposeInputs: WeakMap<AgentProposeInput, ReplyWritingLandControl | null>;
  readonly noteSessionRead: ReturnType<typeof sessionReadsOf>["note"];
  readonly markSessionUnknown: ReturnType<typeof sessionReadsOf>["markUnknown"];
  readonly rulesTracker: ReturnType<typeof createCheckRulesTracker>;
  readonly howFor: ReturnType<typeof createCheckRulesTracker>["howFor"];
  readonly preloads: ReturnType<typeof createAccessPreloadStates<JudgingRules, WindowedPassage>>;
  readonly preloadOffer: ReturnType<
    typeof createAccessPreloadStates<JudgingRules, WindowedPassage>
  >["offer"];
}

export interface AccessStage2 extends AccessStage1 {
  readonly call: AccessCall;
  readonly checkedItem: ReturnType<typeof createCheckedItem>;
  readonly grantMindId: string | null;
  readonly counted: Map<string, readonly string[]>;
  readonly servedSizes: Map<string, JsonSize>;
  readonly repeatedLengths: Map<string, number>;
  readonly segmentPlaces: Map<
    string,
    { documentId: string; position: number; words: string; until: string | null }
  >;
  readonly phrasePages: Map<string, PhrasePageEntry<PhraseSentence>>;
  readonly listedDocuments: Map<string, string[]>;
  readonly plans: Map<string, PartPlan>;
  readonly keepPlan: (plan: PartPlan) => void;
  readonly planNamed: (handle: string) => PartPlan | undefined;
  readonly planHandle: () => string;
}

export interface AccessStage3 extends AccessStage2 {
  readonly formatPassageWindow: ReturnType<
    typeof createPassageWindowFormatter
  >["formatPassageWindow"];
  readonly asResult: ReturnType<typeof createPassageWindowFormatter>["asResult"];
  readonly batchWindowFor: ReturnType<typeof createPassageWindowFormatter>["batchWindowFor"];
  readonly locationOf: ReturnType<typeof createPassageWindowFormatter>["locationOf"];
  readonly heldTasks: Map<string, string>;
  readonly lastDirectTaskByMind: Map<string, string>;
  readonly connection: string;
  readonly sheetDelivery: SheetDeliveryStore;
  readonly workbookSheets: ReturnType<typeof createWorkbookSheetTracker>;
  readonly refs: ReturnType<typeof directLookups>;
  readonly tasksGiven: string[];
  readonly directKey: (pairingId: string, mindId: string) => string;
  readonly checkRunIds: Map<string, string>;
  readonly checkRuns: Map<string, { scope: string; going: boolean }>;
  readonly stopNewerVersionCheck: ReturnType<typeof createNewerVersionCheckStopper>;
  readonly readPart: (
    pairing: AdmittedPairing,
    reach: ReadonlySet<string>,
    input: AgentReadInput,
    limit: ResultBound,
  ) => Promise<{
    result: AgentPartResult;
    passages: number;
    folder: { id: string; name: string } | null;
    disclosedDocumentIds: string[];
    reads: RunCallRead[];
    declared?: RunCallDeclaredScope;
    chosen: Parameters<typeof partReadCursor>[1];
  }>;
  readonly phraseSearch: (
    pairing: AdmittedPairing,
    input: AgentSearchInput,
    signal?: AbortSignal,
  ) => Promise<Done<AgentPhraseResult>>;
}

export interface AccessStage4 extends AccessStage3 {
  readonly workOut: ReturnType<typeof createWorkOut>;
}
