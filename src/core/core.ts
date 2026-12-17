import { mkdirSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { deflateRawSync } from "node:zlib";
import * as Y from "yjs";
import { cleanApiKey } from "../shared/apiKey";
import { readAppLink } from "../shared/appLinks";
import { APPLIED_CHANGE_KEY } from "../shared/appliedChangeRecord";
import { meetingTimeAt } from "../shared/blockTimes";
import { canvasHostOf } from "../shared/canvases";
import { isCitationStyleId, withRecentStyle } from "../shared/citationStyles";
import { citedLocation, parseQuotedWords, quoteNotAtItsPlace } from "../shared/citations";
import type { DrawnPage } from "../shared/citedPage";
import { foundElsewhere } from "../shared/claimChecks";
import { displayName, fileNameOf } from "../shared/documentNames";
import {
  chosenExportMarks,
  exportMarksOf,
  isExportMarksChoice,
  isMarkedFormat,
  writeExportMarks,
} from "../shared/exportMarks";
import { optionsFor } from "../shared/exportOptions";
import { figureScheduleChange } from "../shared/figureSchedule";
import { graphemeBoundary } from "../shared/graphemes";
import type { MessageKey, MessageParams } from "../shared/i18n";
import { translate } from "../shared/i18n";
import { versionsWithLibrary } from "../shared/libraryFacts";
import { organizeModelOf, supportsLibraryImages } from "../shared/libraryModels";
import { isListedMind } from "../shared/listedMinds";
import { formatLocation, parseCitedArea, parseLocation, type Translate } from "../shared/locations";
import { holdsOnlyItsTitle } from "../shared/madeMind";
import {
  HEARD_FROM,
  helpKindsFor,
  helpLabel,
  isMeetingHelpKind,
  isMeetingTemplate,
  type MeetingHelpKind,
} from "../shared/meetingHelp";
import { meetingSummaryModelRoute } from "../shared/meetingSummary";
import { bibliographyShown } from "../shared/mindBibliography";
import {
  chosenCitationStyle,
  citationStyleIn,
  setCitationStyle,
} from "../shared/mindCitationStyle";
import { mindModelOf, sameModel, setMindModel } from "../shared/mindModel";
import { mindScopeIn, mindScopeOf, setMindScope } from "../shared/mindScope";
import { fingerprintOfBlocks } from "../shared/mindState";
import {
  DEFAULT_MIND_STYLE,
  exportedFamily,
  isMindStyle,
  lineSpacingOf,
  mindStyleOf,
  sameStyle,
  writeMindStyle,
} from "../shared/mindStyle";
import { missingNumberWords } from "../shared/missingNumbers";
import { sameName } from "../shared/names";
import { mindName, numberedName } from "../shared/naming";
import { noteWriterOf } from "../shared/noteWriter";
import { paperFor } from "../shared/printDocument";
import {
  cleanStagedProposals,
  decisionsOn,
  pendingProposals,
  proposalRequestOf,
  resolveProposals,
  restoreRevised,
} from "../shared/proposals";
import { readableQuoteText } from "../shared/readableQuote";
import { isPaperOrBook, referenceFieldOrder } from "../shared/references";
import { RESEARCH_TASK } from "../shared/research";
import { withPageConfirmed } from "../shared/scanConfirmed";
import { folderScope, hasSearchScope, NO_SCOPE, type ScopeKind } from "../shared/searchScope";
import { SPEAKER_ME, SPEAKER_THEM } from "../shared/speakers";
import { cueTarget } from "../shared/units";
import { isOlderOffice, newerFormatOf } from "../shared/unreadFiles";
import { readVerification, verificationOf, writeVerification } from "../shared/verification";
import { wordFileOf } from "../shared/wordFiles";
import { wordFontsOf, wordLookOf } from "../shared/wordLook";
import { logActivity, silentLogger } from "./activityLog";
import type { CoreAdapters, OwnAiClient } from "./adapters";
import { createAgentFiles, type StoredHandedFile } from "./agentFiles";
import { checkNoteOfVersion } from "./agentFiles/earlierCheckNotes";
import { createHandOver, type HandedMarks, handedCopyAt } from "./agentFiles/handOver";
import { dropTakenBackCopies } from "./agentFiles/kept";
import {
  agentServiceOf,
  agentSocketPath,
  createAgents,
  HOSTED_CHECK_SENDS,
  HOSTED_FLOW_SENDS,
  serviceOf,
} from "./agents";
import { createAcpNarrowChecks } from "./agents/acpNarrowCheck";
import { createAgentAsk, type HandedFileAsked } from "./agents/ask";
import { replyTargetId, replyTurnIdOf } from "./agents/askedChecks";
import { createFileCiting } from "./agents/citedFiles";
import { isNoteConversationClient, NOTE_CONVERSATION_CLIENTS } from "./agents/clients";
import { formatDocumentUnitsText } from "./agents/conversationFilesFormat";
import { documentTextOf } from "./agents/conversationFilesGather";
import { createCoreConversationFiles } from "./agents/conversationFilesHooks";
import { wireCoreConversationFilesLifecycle } from "./agents/conversationFilesLifecycle";
import {
  snapshotLiveMeetingTranscripts,
  transcriptTextKey,
} from "./agents/conversationFilesMeeting";
import { createFilesClosing } from "./agents/conversationFilesWork";
import { createOwnProgramHandlers, readCustomAcpCommand } from "./agents/customAcpCore";
import type { FoundClaim } from "./agents/handedFiles";
import { createClaudeCodeInstallController } from "./agents/installClaudeCode";
import { classifyMeetingBlock } from "./agents/meetingNotesGuard";
import { createMeetingNotesContext } from "./agents/meetingNotesTemplate";
import { isValidNoteAnswerInput } from "./agents/noteAskOptions";
import { createNoteCheckShares } from "./agents/noteCheckShares";
import { createNoteQuoteGate } from "./agents/noteQuoteGate";
import { createResolveAskScope, noteDefaultSearchDocuments } from "./agents/noteScopeReach";
import { createNoteScopeCallbacks } from "./agents/noteSearchScope";
import {
  addOwnAiReplyCitedUnits,
  addOwnAiReplyCitedVersions,
  createOwnAiConversations,
  eachOwnAiReplyCitation,
  type OwnAiConversations,
} from "./agents/ownAiConversations";
import { probeOwnAiRunsHere } from "./agents/ownAiPreflight";
import { createOwnChanges } from "./agents/ownChanges";
import { ownCheckCoreFeedback } from "./agents/ownCheckFeedback";
import { createOwnAiChecks } from "./agents/ownRun";
import { isEmptyNoteForFirstWrite } from "./agents/proposals";
import { createAgentScopeCache } from "./agents/scopeCache";
import { createAgentSetup } from "./agents/setup";
import { createSkillFiles, NO_SKILL_FILES } from "./agents/skillFiles";
import { createAgentSorting } from "./agents/sorting";
import { withTabFences } from "./agents/tabs";
import { textTitleOf, wordItemOf } from "./agents/wordFiles";
import type { AgentReach } from "./agents/workings";
import { createAiOutputs } from "./aiOutputs";
import { createAiUse } from "./aiUse";
import { createAiUseStatement } from "./aiUseStatement";
import { createAnnotations } from "./annotations";
import { createAiSdkAnswerEngine, createAnswers } from "./answers";
import { createAskedChanges } from "./answers/applyAsked";
import { createChecks } from "./answers/checks";
import { dispatchNarrowOwnAiCheck } from "./answers/checks/checkAnywayPolicy";
import { createCheckItems } from "./answers/checks/checkItems";
import { chosenScopeAccess } from "./answers/checks/chosenScopeReach";
import { createDecisionChoice } from "./answers/checks/decisionChoice";
import {
  checkedVersionOf,
  createFileChecks,
  fileCheckIdOf,
  withFileChecks,
} from "./answers/checks/fileChecks";
import { createFileCheckTargets, exportCheckCommentsOf } from "./answers/checks/fileCheckTargets";
import { createFileShapes } from "./answers/checks/fileShapes";
import { outsideCheckAccess } from "./answers/checks/outsideCheckAccess";
import { createFigureScheduleReader } from "./answers/checks/readFigureSchedule";
import { createReplyContent } from "./answers/checks/replyContent";
import { CLAIM_TIME_LIMIT_MS } from "./answers/checks/runCheck";
import { checkedSentences, keepsAView } from "./answers/checks/sentences";
import { judgedNow, readingOf } from "./answers/checks/standing";
import { fragmentHasUncheckedText } from "./answers/checks/uncheckedText";
import { AFTER_NEW_VERSION_MS } from "./answers/checks/watch";
import {
  citeSelection,
  locateQuote,
  matchingOf,
  recheckCitation,
  recheckKept,
  recheckWhereSelected,
  sharedQuoteLooks,
} from "./answers/citations";
import {
  addCitedUnit,
  addCitedUnits,
  addCitedVersions,
  type CitedUnits,
  type CitedVersions,
  eachCitation,
  figureCitations,
  isCited,
} from "./answers/citedVersions";
import { createCiting } from "./answers/citing";
import { readMind } from "./answers/context";
import { saidBetween } from "./answers/cueMarks";
import { withoutOverlap } from "./answers/documentText";
import type { AnswerSearchOptions } from "./answers/engine";
import { assembleLiveTranscript, type LiveTranscript } from "./answers/liveTranscript";
import {
  type AddDocumentsResult,
  type AddedToNote,
  AGENT_CLIENT_IDS,
  type AgentClientId,
  type AgentOpened,
  type AgentPairing,
  type AnnotationColour,
  type AnswerPlace,
  BLOCK_ID_ATTRIBUTE,
  type BoundFolderChange,
  type CallHelpKind,
  type ChatModelChoice,
  type ChatProviderKind,
  type CheckDecisionModel,
  type CheckRecordFailure,
  type CheckRecordFormat,
  type CitationAttributes,
  type CitedArea,
  type CloudReadPermit,
  CONTENT_SCHEMA_VERSION,
  type ConversationAskResult,
  type CoreApi,
  type CoreApiMethod,
  type CoreEventSource,
  type DataKind,
  DEFAULT_MIND_KIND,
  DELETED_KINDS,
  type DecisionHostStatus,
  type DeckEdit,
  type DeckUnwritable,
  type DeletedAgainRef,
  type Document,
  type DocumentStatus,
  type EmbeddingModelStatus,
  type EmbeddingSettings,
  type ExportFile,
  type ExportMindOptions,
  type ExternalService,
  type FigureSchedule,
  type LibrarySource,
  type LinkedFolder,
  type MarkAiTextChoice,
  type Meeting,
  type MergedFolder,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  MIND_SETTINGS_FIELD,
  type Mind,
  type MindCitationStyle,
  type MindContentSnapshot,
  type MindExportPreview,
  type NetworkTrafficId,
  NOT_IN_A_FOLDER_ID,
  NOTE_MODES,
  NOTE_TAB_NODE,
  type OlderKeyJob,
  type OpenAtLogin,
  type OrganizeStart,
  type OwnFileKind,
  type PassageSearchPlace,
  type ProviderError,
  RECENTLY_DELETED_DAYS,
  type RecheckCitationInput,
  type RecheckResult,
  type RecordAiUseInput,
  type SavedExport,
  type SavedFile,
  type ScannedQuoteInput,
  type SearchScope,
  type SelectedPart,
  type TaggingModels,
  type TaggingRoute,
  type Task,
  type TurnPlace,
  type UnboundFolder,
  type UnlockDocumentInput,
  type UnreadFile,
  type UnsavedAtEnd,
  type Unsubscribe,
} from "./api";
import { createApprovals } from "./approvals";
import { createBackgroundQueue } from "./backgroundQueue";
import { createCalendars } from "./calendars";
import { createCanvases } from "./canvases";
import { formatScheduleModel } from "./chatModelNames";
import { createCheckpoints } from "./checkpoints";
import { createCheckRecord } from "./checkRecord";
import { markReadSet } from "./checkRecord/markReadSet";
import { createWallGate, NO_READING_REASONS, withheldDocumentLabel } from "./checkRecord/wallGate";
import { createCitationStyles } from "./citationStyles";
import { type CitedPages, type CitedPlace, createCitedPages } from "./citedPages";
import { COMPARISON_TASK, createComparisons } from "./comparisons";
import { createConnectors } from "./connectors";
import { connectorDirectory } from "./connectors/directory";
import { createConnectorRegistry, REGISTRY, REGISTRY_SENDS } from "./connectors/registry";
import { createConsent, type DataFlowRegistry } from "./consent";
import { createConversations, type QuestionInput, type Turn } from "./conversations";
import { createMeter } from "./cost/meter";
import { inCurrency } from "./cost/price";
import { createKeptDecks } from "./decks/kept";
import {
  copyBeside,
  createNodeDeckFiles,
  type DeckPlaceDeps,
  deckPlaceFor,
  isKeptDeck,
  keptVersion,
  ownFile,
} from "./decks/places";
import { createDeckProposals } from "./decks/proposals";
import { protectionOf } from "./decks/protection";
import { createDeckSittings } from "./decks/sittings";
import {
  createDocuments,
  type DocumentFile,
  type DocumentImage,
  MAX_NAME_LENGTH,
  parseListOptions,
} from "./documents";
import { createEvidence, parseCheckedDocument, passageResult } from "./documents/evidence";
import { pdfIsLocked, pdfOpensWith } from "./documents/extract";
import { hashBytes, isGone, kindOf, statIdentity } from "./documents/files";
import { contentKindOf } from "./documents/formats/sniff";
import { readVtt } from "./documents/formats/vtt";
import { openPackage } from "./documents/formats/zip";
import { createOwnFiles } from "./documents/ownFiles";
import { approximateTokens } from "./documents/passages";
import { createPdfPasswords } from "./documents/pdfPasswords";
import { READING_SPEED } from "./documents/readingSpeed";
import {
  createVersionRetention,
  NOTE_FIGURE_CHECKPOINT_PREFIX,
  noteFigureCheckpointOwner,
  type VersionRetention,
} from "./documents/retention";
import {
  BUILT_IN_TEXT_RECOGNITION_MODEL,
  createTextRecognitionModel,
  type TextRecognitionModel,
} from "./documents/scan";
import { keywordSearch, windowedPassagesBySeq } from "./documents/search";
import type { Reranker } from "./documents/searchTool";
import { tunedSearch } from "./documents/searchTuning";
import { createViewing } from "./documents/viewing";
import { fsWatchFolder } from "./documents/watcher";
import { createWebPages, wallKey } from "./documents/web";
import { createEdits } from "./edits";
import { BUILT_IN_EMBEDDING_MODEL, createEmbeddingModel } from "./embedding";
import { createActiveEmbedding } from "./embedding/active";
import { createModelSources, MODEL_COPIES, modelCopyUrl } from "./embedding/modelSources";
import {
  ChatNotReadyError,
  ConsentDeclinedError,
  ConsentNeededError,
  errorCodeOf,
  FileWriteCancelledError,
  InvalidInputError,
  isRecord,
  LinkedFolderWritesDeclinedError,
  LocalModeError,
  MindReadOnlyError,
  NotFoundError,
  TaggingNotReadyError,
  TranslatableError,
} from "./errors";
import { type AnyEventListener, createEventHub } from "./events";
import { createExamples } from "./examples";
import { createLocalExecutor } from "./execution";
import { createExports, ExportChangedError, type ExportsDependencies } from "./exports";
import { createAgentWordFiles, type NoteReader } from "./exports/agentWordFiles";
import { withholdWalledTextFigures } from "./exports/citations";
import { createComparisonExport } from "./exports/comparisonExport";
import { figureScheduleBook } from "./exports/figureScheduleBook";
import { gatedFigureText, withheldFootnoteText } from "./exports/figures";
import { exportLabels } from "./exports/labels";
import { createExportLedger, ownFileOf } from "./exports/ledger";
import { isPictureFile, renderMarkdown } from "./exports/markdown";
import { setTextOnlyDocuments, textOnlyDocuments } from "./exports/sharedPictures";
import { writeXlsx } from "./exports/xlsx";
import { createFileLock } from "./fileLock";
import { freeFileName, safeFileName, writeNewFile } from "./fileNames";
import { createFirstRun } from "./firstRun";
import { turnOnAtFirstStart } from "./firstStart";
import { createFolders, folderIdFor } from "./folders";
import { LANGUAGE_NAMES, LANGUAGES, systemRegion } from "./language";
import { createLayouts, parseLayoutChange } from "./layout";
import { createLeftEmptyNotes } from "./leftEmptyNotes";
import { CLASSIFICATION_FLOW_SENDS, createLibrary, SCAN_IMAGES_FLOW_SENDS } from "./library";
import { automaticGroupClassifier } from "./library/automatic";
import { createBatches } from "./library/batches";
import {
  chatGroupClassifier,
  decisionGroupClassifier,
  type GroupClassifier,
  pacedBy,
  withPageReader,
} from "./library/classifier";
import { libraryLists, libraryVersion, removeEmptyFolders } from "./library/lists";
import { createLibraryOrganizer } from "./library/organizeLibrary";
import { documentCitedPages, documentPageImages } from "./library/pageImages";
import type { PlanRequest } from "./library/plan";
import { createPlanPace, type Plan } from "./library/planPace";
import { createTagging } from "./library/tagging";
import type { LibrarySettings, TaggingClassifier } from "./library/types";
import { keyMarks } from "./markKeys";
import {
  callOfTranscript,
  createMeetings,
  isMemo,
  linkTranscript,
  meetingRecord,
  otherCallTranscripts,
} from "./meetings";
import * as agentHelp from "./meetings/agentHelp";
import { listParts, meetingFolder, sourceRecording } from "./meetings/audioFiles";
import {
  BRIEF_DISMISSED,
  meetingBriefBlocks,
  QUESTIONS_DISMISSED,
  readMeetingBriefHistory,
} from "./meetings/brief";
import { briefDocuments } from "./meetings/briefDocuments";
import { completeBriefAnswer, generateBriefQuestions } from "./meetings/briefQuestions";
import { createMeetingCandidateReview } from "./meetings/candidateReviews";
import { createMeetingFill, FILL_PARTS_AT_ONCE, reasonAlone } from "./meetings/fill";
import { createCaptureHealth } from "./meetings/health";
import { createLiveSummaries } from "./meetings/liveSummary";
import { type MemoCue, memoTitle } from "./meetings/memo";
import { createNotesReady } from "./meetings/notesReady";
import { createMeetingOffers, offerAllowed } from "./meetings/offers";
import {
  joinedMeetings,
  joinedMeetingsSaid,
  meetingsLeftApart,
  meetingsLeftApartSaid,
  noteTranscripts,
  transcriptsApart,
  undoMeetingJoin,
} from "./meetings/oneItem";
import * as briefPrep from "./meetings/prepareBrief";
import { assertReviewUnchanged } from "./meetings/reviewUnchanged";
import { createSharedScreens } from "./meetings/screens";
import { createSpeakerPass } from "./meetings/speakerPass";
import { createMeetingSpeakerReview } from "./meetings/speakerReview";
import { meetingSummaryRoute } from "./meetings/summaryRoute";
import { meetingSummarySources } from "./meetings/summarySources";
import { createTranscripts } from "./meetings/transcript";
import { meetingWords } from "./meetings/words";
import { calendarTemplate, helpTemplateForWriteup, writeupPlan } from "./meetings/writeupTemplates";
import { accessFor, isKnownKind, parseKind } from "./mindAccess";
import { contentVersionOf, createMindContent, hasPendingMindChanges } from "./mindContent";
import { createMindIndex, lineUnderName } from "./mindIndex";
import { createMindSnapshots } from "./mindSnapshots";
import { createMindSources } from "./mindSources";
import {
  createMinds,
  type NewMind,
  parseCreateMindInput,
  parseFolderChoice,
  parseIds,
  parseMindId,
  parseMindModel,
} from "./minds";
import {
  contentWithoutChecks,
  type Footnote,
  firstLineOf,
  mindTextLanguage,
  NO_MARKS,
  readBlocks,
  theirChangesReading,
} from "./mindText";
import { createModelRuntimeFolderNotice } from "./modelRuntimeFolder";
import { createModelSpend } from "./modelSpend";
import { newestReads, readNewest } from "./newest";
import { createNoteAdding, insertBlocks } from "./noteAdding";
import { createNoteConversations } from "./noteConversations";
import { touchedBy } from "./noteTouches";
import {
  createOrganizeReview,
  type OrganizeReviewRun,
  organizeReviewCount,
} from "./organizeReview";
import { createOutputFiles, fingerprintOf } from "./outputFiles";
import { checkRunFields, createOutsideAiUsageTracker } from "./ownAiUsage";
import { readMindPageSetup } from "./pageSetup";
import { createPrivacy, type NetworkTrafficRegistry } from "./privacy";
import { createChanges } from "./proposals/apply";
import { KeyCharacterError, storedApiKey } from "./providers/apiKey";
import { readsImages } from "./providers/capabilities";
import { withoutDateSuffix } from "./providers/catalog";
import {
  answersInOneReply,
  offersQuickHelp,
  retrievesFirst,
  writesThenCites,
} from "./providers/catalog/answerPaths";
import {
  DECISION_HOST_ENTRIES,
  DECISION_HOSTS,
  type DecisionHost,
} from "./providers/catalog/decisions";
import { CHAT_FLOW_SENDS, createChat, type PreparedChatModel } from "./providers/chat";
import { CHATGPT_PLAN_ENDPOINTS, createChatGptPlan } from "./providers/chatgpt/plan";
import { createClaudeAccount } from "./providers/claudeAccount/account";
import { ANTHROPIC_OAUTH } from "./providers/claudeAccount/config";
import { createCopilotAccount } from "./providers/copilot/account";
import { COPILOT_PROFILES } from "./providers/copilot/config";
import { createAiSdkEmbeddingModel } from "./providers/embeddings";
import { defaultOllamaUrl, ollamaBaseUrl } from "./providers/kinds";
import { keepLastPickInNotes } from "./providers/lastPick";
import { createLocalServers } from "./providers/localServers";
import { createAiSdkChatModel } from "./providers/models";
import {
  detectOllama,
  hasOllamaModel,
  installedOllamaModels,
  OLLAMA_REGISTRY,
  OLLAMA_START_TIMEOUT_MS,
  pullOllamaModel,
  RECOMMENDED_OLLAMA_MODEL,
  waitForOllama,
} from "./providers/ollama";
import { isCloudModelName } from "./providers/ollamaCloud";
import { createOllamaModels } from "./providers/ollamaModels";
import { outputTokens } from "./providers/outputLimits";
import { classifyProviderError } from "./providers/providerErrors";
import { createAiSdkRerankingModel, createRerank } from "./providers/rerank";
import { createUnsupportedSettings } from "./providers/unsupportedSettings";
import { createQuestions } from "./questions";
import { createRecentlyDeleted } from "./recentlyDeleted";
import { createReferenceChecks } from "./referenceChecks";
import {
  createReferenceImport,
  createReferences,
  REFERENCE_LOOKUP_SENDS,
  REFERENCE_SERVICE_URLS,
} from "./referenceRecords";
import { parseReference } from "./references";
import { createReframedResults } from "./reframedResults";
import { BUILT_IN_RERANKING_MODEL, createRerankingModel } from "./reranking";
import { createResearch } from "./research";
import { createRepliesOut } from "./runs/replies";
import { createTasks, type TaskKind, type TaskNotice } from "./runs/tasks";
import { parseSearchScope } from "./scope";
import { createSecrets } from "./secrets";
import { createSettings, isChatModelChoice } from "./settings";
import { createSkills } from "./skills";
import { createSkillDrafts } from "./skills/draft";
import { createScriptRunner } from "./skills/scripts";
import { createSources, FIND_SOURCES_SENDS } from "./sources";
import { createSourceHttp, SourceError } from "./sources/http";
import { createPace, realTimers } from "./sources/pace";
import { createSourceProviders, sourceKeySecret } from "./sources/providers";
import { migrate, openDatabase } from "./storage";
import { createSuggestions } from "./suggestions";
import { createTags } from "./tags";
import { offeredKinds, offeredTags, type TagsOfferedTo } from "./tags/about";
import {
  BATCH_EXCERPT_TOKENS,
  chatClassifier,
  excerptFromPassages,
  TAGGING_INSTRUCTIONS,
  type TagClassifier,
  tagRequest,
} from "./tags/classify";
import { createDecisionHosts } from "./tags/decisionHosts";
import { clearForService, mayBackgroundSend } from "./tags/held";
import { createJevTagging, decisionModelTagger } from "./tags/jev";
import { createRateLimitPause } from "./tags/rateLimit";
import { TAG_BATCH } from "./tags/run";
import { createTagger, TAGGING_FLOW_SENDS } from "./tags/tagger";
import { inFlow } from "./timing/flows";
import { createTimings } from "./timing/timings";
import { type CommandsHost, type MarkingSettled, same } from "./tools/commands/run";
import { createCommandSteps } from "./tools/commands/steps";
import { createWebSearch, WEB_SEARCH_SENDS } from "./tools/web";
import { createPublicFetch } from "./tools/web/fetcher";
import { createCloudTranscription } from "./transcription/cloud/routes";
import { createTranscriptionModel, KEEPS_UP, QWEN3_ASR_0_6B } from "./transcription/model";
import { createSpeakerModel } from "./transcription/speakerModel";
import { transcriptionSpeeds } from "./transcription/speeds";
import { inToldSpelling, wordsInToldSpelling } from "./transcription/spelling";
import { createUnsavedChanges, unsavedReason } from "./unsavedChanges";
import { createUsageData } from "./usageData";
import { aiProgramOf } from "./usageEvents";
import { addedCounts, trackUsage } from "./usageTracking";
import { refreshNoteOutput, wireCoreVersions, withNoteCheckpoints } from "./versions/wire";
import { createWindowCommands } from "./windowCommands";
import { createWindowPresence, type HostWindow } from "./windowPresence";
import { createWordImports, wordErrorFields } from "./wordImports";
import { ensureWorkspace } from "./workspace";
import { createWorkWall } from "./workWall";

export const DATABASE_FILE = "incarnamind.db";

/** The core as its host sees it: the public interface (methods and events) plus host-only hooks. */
export interface Core extends CoreApi, CoreEventSource {
  /**
   * Opens a Document's file where the User keeps it, for the host to serve
   * to the UI (the desktop app streams it over a custom protocol, so files
   * never cross IPC). The file is checked first, as any opened file is.
   * Only live Documents whose file is there: throws NotFoundError for an
   * unknown or deleted Document, or one whose file is missing or can't be
   * reached (the UI then shows `readDocumentText` instead).
   */
  openDocumentFile(documentId: string): Promise<DocumentFile>;
  /**
   * Opens a picture a live Markdown Document shows from beside it, by the
   * relative path written in the file ("figures/map.png"), or one a saved web
   * page shows, by its path in the snapshot ("pictures/<hash>.png", #756),
   * for the host to serve to the viewer: only images, only from the file's
   * folder or below it, only those the page's versions show. Throws
   * NotFoundError for anything else.
   */
  openDocumentImage(documentId: string, path: string): Promise<DocumentImage>;
  /**
   * The Canvas a showing's host (`showCanvas`) draws (#3406), while it is live; null for a host
   * minted for none. For the host's guards on the Canvas's session, so not on the bridge.
   */
  canvasShowing(host: string): string | null;
  /**
   * What a showing's address answers at `path` (#3406): its version's HTML at "/", and its files
   * by name; null for anything else. For the host's scheme handler, so not on the bridge.
   */
  serveCanvas(host: string, path: string): Promise<{ bytes: Uint8Array; type: string } | null>;
  /**
   * Rewrites the keyword rows of Documents an older version indexed, one
   * Document per transaction, on the Document-processing worker and never on
   * this thread (#2042). The host calls it once the first window is up, so a
   * start never waits for it; a Document that another upgrade rule reads is
   * left to that read. Calling it again while it runs does nothing.
   */
  upgradeKeywordIndex(): void;
  /**
   * Fingerprints the text of Documents stored before an older version kept fingerprints, so a
   * check can tell a copy of the file it checks by its text (#2216): one Document a turn, on
   * this thread. The host calls it once the first window is up; a check started before it is
   * done waits for it. Settles when every Document is fingerprinted, or the fill stops on an
   * error, which it reports. Called again while it runs, it gives the same promise.
   */
  fillTextFingerprints(): Promise<void>;
  /**
   * The number a workbook's cell stores when its shown text isn't that
   * number written plainly (0.04213 for "4.2%"), from the Document's
   * current version; null when it shows its number plainly, isn't a number,
   * or isn't there, and for a CSV. `sheet` is the sheet's name (null for a
   * CSV). For the Tools that calculate over cells, so not on the bridge.
   * Throws NotFoundError for an unknown or deleted Document.
   */
  readCellNumber(documentId: string, sheet: string | null, ref: string): number | null;
  /**
   * Opens a live Document's file, where it is, in the default app for its
   * type, through the `shell` adapter; a web page opens live, at its
   * address, through the `browser` adapter. Throws NotFoundError as
   * `openDocumentFile` does.
   */
  openDocumentInApp(documentId: string): Promise<void>;
  /**
   * Shows the item an app link names in front (#3534, ADR-0033), as what an agent makes opens, or,
   * before the first window has loaded, keeps it for that window (`takeLinked`): true when it is
   * there, false for any other link or an item that isn't, which shows nothing.
   */
  showLinked(link: string): boolean;
  /**
   * Shows a live Document's file selected in the system's file manager,
   * through the `shell` adapter. Throws NotFoundError as `openDocumentFile` does.
   */
  showDocumentInFolder(documentId: string): Promise<void>;
  /**
   * Shows a file IncarnaMind saved since it started (e.g. by
   * `saveMindExport`) selected in the system's file manager, through the
   * `shell` adapter. Throws NotFoundError for any other path.
   */
  showSavedFile(path: string): Promise<void>;
  /**
   * Save recording… (#687): writes a Meeting's audio as one WAV file at `path`, which the host's
   * save dialog gave. Not while it records; NotFoundError when it has no audio, or its audio is
   * deleted while it is written, which then leaves nothing at `path`.
   */
  writeMeetingRecording(meetingId: string, path: string): Promise<void>;
  /**
   * Opens a file IncarnaMind saved since it started in the default app for its
   * type, through the `shell` adapter. Throws NotFoundError for any other path.
   */
  openSavedFile(path: string): Promise<void>;
  /**
   * Reconciles every Linked folder and single file with the disk now, and
   * resolves once that, and any change already reported, has been taken in.
   */
  reconcileDocuments(): Promise<void>;
  /** The computer is about to sleep: a Meeting recording saves what it has and stops capturing. */
  systemSleeping(): void;
  /**
   * The system ends the session and the process with it, with no quit (Windows): the changes that
   * wait are stored at once, a Meeting recording saves what it has, as before a sleep, and it says
   * how many changes still wait and where, for the host to record. Never throws.
   */
  sessionEnding(): UnsavedAtEnd;
  /** Resolves once every hand edit of a deck being written now is written; null while none is. */
  writingDecks(): Promise<void> | null;
  /** The hand edits of decks that wait to be saved: the quit asks about them with unsaved Notes. */
  deckChangesWaiting(): DeckUnwritable[];
  /**
   * Saves a waiting change as a copy, as `saveDeckCopy` does, but never asks the User anything:
   * where it would, it fails at once (the quit, which may have no window to ask in).
   */
  saveDeckCopyUnasked(sittingId: string): Promise<DeckEdit>;
  /** Drops a closed window's saved layout while another window stays open (#3937). */
  dropLayout(windowId: string): void;
  /** The computer woke: a Meeting the sleep stopped records again, the sleep marked as a gap. */
  systemAwake(): void;
  /** Re-checks watched Linked folders and single-file folders for any missed OS watch events (#4407). */
  checkWatchedFolders(): void;
  /**
   * One of the host's windows makes this call. The host says so before every call it serves,
   * naming the window by a key of its own: that is how the core learns which window holds what.
   */
  windowCalled(window: HostWindow, method: CoreApiMethod, input: unknown): void;
  /**
   * That window closed or crashed: the commands it was asked to run and hasn't answered weren't
   * done (#1421), a Note it kept for a Check that hasn't run is free (#2240), and a column
   * change no longer waits for it. Never throws.
   */
  windowGone(window: HostWindow): void;
  /**
   * That window's page started again: as `windowGone`, except that it keeps its place among the
   * windows a column change waits for. Never throws.
   */
  windowReloaded(window: HostWindow): void;
  /** Every event the core emits, for the host to forward to the UI. */
  onAnyEvent(listener: AnyEventListener): Unsubscribe;
  /** Every external data flow. Core modules register theirs here; consent covers each one. */
  readonly dataFlows: DataFlowRegistry;
  /**
   * Network traffic that carries no User content, for the Privacy page. Core
   * modules and the host (e.g. its update check) register theirs here.
   */
  readonly networkTraffic: NetworkTrafficRegistry;
  /**
   * The versions of Documents that core features other than Citations still
   * need (#79): a check result's evidence, a saved page, an unfinished Task's
   * sources, a Checkpoint's Citations. A retained version keeps its text when
   * its file changes, and its Units retained when its Linked folder is
   * unlinked, as a quoted one does. Once its last owner releases it, and no
   * Citation quotes it, it goes at the next start.
   */
  readonly retention: VersionRetention;
  /**
   * A Citation's cited page, saved when the Citation was made (#133): how its
   * Location looked in the version it quotes, with the text drawn on it, for
   * exports such as the source pack (#134). It is there after the file
   * changed or went. Null when none is saved: the Citation was made before
   * pages were saved, its page couldn't be drawn, or it waits to be.
   */
  citedPageImage(citation: CitedPlace): Promise<DrawnPage | null>;
  /**
   * Starts a Task of a kind the host registered (`CoreAdapters.taskKinds`).
   * Comparison tables start theirs through `compareDocuments`.
   */
  startTask(kind: string, mindId: string | null, input: unknown): Task;
  /**
   * For Answers (#29): the default chat model (or the one given), once Questions
   * can be asked and the User has accepted its data flow. Throws otherwise.
   */
  prepareChatModel(choice?: ChatModelChoice): Promise<PreparedChatModel>;
  /**
   * Stops new conversation-file layouts and resolves once the work on those files still running
   * has finished, removals included (#1741); null when none runs. Call before `close`.
   */
  closingFiles(): Promise<void> | null;
  /** Marks the conversations whose files `closingFiles` left unfinished, for the next start to remove. */
  markFilesUnfinished(): Promise<void>;
  /** Closes the database and drops all listeners. The core can't be used afterwards. Safe to call twice. */
  close(): void;
}

/** How long a Question asked during a call waits for the live transcript's newest lines to be indexed (#144). */
const LIVE_TRANSCRIPT_WAIT_MS = 3_000;

const isBehind = (meeting: Meeting) => meeting.transcript?.state === "behind";

/**
 * Opens (or creates) the data folder and its database, brings the schema up to
 * date, and returns the core. The host passes in every platform capability.
 */

/** The longest password a PDF is unlocked with: far beyond any real one, short enough to refuse junk. */
const MAX_PDF_PASSWORD = 1_024;

/**
 * How much of Recently deleted's 30 days an item must have left for Undo of a Restore to keep its
 * deletion time: with less, it is deleted at the Undo's own moment, so the Redo that follows isn't
 * refused once those last seconds pass (#2274).
 */
const DELETE_AGAIN_MARGIN_MS = 24 * 60 * 60 * 1000;

const parseDocumentId = (input: unknown): string => {
  if (typeof input !== "string" || input === "") {
    throw new InvalidInputError({ key: "error.document.notFound" });
  }
  return input;
};

/** `unlockDocument`'s input. Its errors never repeat the password. */
function parseUnlock(input: unknown): UnlockDocumentInput {
  if (!isRecord(input)) throw new InvalidInputError({ key: "error.document.passwordMissing" });
  const { password } = input;
  if (typeof password !== "string" || password === "" || password.length > MAX_PDF_PASSWORD) {
    throw new InvalidInputError({ key: "error.document.passwordMissing" });
  }
  return { documentId: parseDocumentId(input.documentId), password };
}

/** Where migration 162 lists the Linked folders the first start binds (#3613). */
const LINKED_FOLDERS_TO_BIND = "linkedFoldersToBind";
/** Starts that try to bind one of them before it is left with its filing as one Folder off. */
const BIND_TRIES = 3;

/** The list at `LINKED_FOLDERS_TO_BIND`, and how many starts have tried it, or null for none. */
function parseFoldersToBind(value: unknown): { linkedFolderIds: string[]; tries: number } | null {
  if (!isRecord(value) || !Array.isArray(value.linkedFolderIds)) return null;
  return {
    linkedFolderIds: value.linkedFolderIds.filter((id): id is string => typeof id === "string"),
    tries: typeof value.tries === "number" ? value.tries : 0,
  };
}

/** `rebindFolder`'s input, as `unbindFolder` gave it, its refiled changes still to be read. */
function parseUnboundFolder(
  input: unknown,
): Omit<UnboundFolder, "refiled"> & { refiled: unknown[] } {
  if (
    !isRecord(input) ||
    typeof input.groupId !== "string" ||
    input.groupId === "" ||
    (input.boundFolderId !== null && typeof input.boundFolderId !== "string") ||
    typeof input.removed !== "boolean" ||
    !Array.isArray(input.refiled)
  ) {
    // Only Undo sends it, as `unbindFolder` gave it: anything else can't be put back.
    throw new InvalidInputError({ key: "error.library.projectUndo" });
  }
  return {
    groupId: input.groupId,
    boundFolderId: input.boundFolderId,
    removed: input.removed,
    refiled: input.refiled,
  };
}

/** The Folder each refiled Document went to, by that Folder: `unfileBound` checks the rest. */
function refiledByFolder(refiled: readonly unknown[]): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const change of refiled) {
    const after = isRecord(change) && isRecord(change.after) ? change.after.assignment : undefined;
    const to = isRecord(after) && typeof after.groupId === "string" ? after.groupId : null;
    if (!to || !isRecord(change) || typeof change.documentId !== "string") {
      throw new InvalidInputError({ key: "error.library.projectUndo" });
    }
    by.set(to, [...(by.get(to) ?? []), change.documentId]);
  }
  return by;
}

/** `deleteAgain`'s input: each item, and the time it was deleted before its Restore. */
function parseDeletedAgain(input: unknown): DeletedAgainRef[] {
  if (!Array.isArray(input))
    throw new InvalidInputError("deleteAgain expects a list of { kind, id, deletedAt }.");
  return input.map((each): DeletedAgainRef => {
    if (
      !isRecord(each) ||
      typeof each.id !== "string" ||
      each.id === "" ||
      typeof each.deletedAt !== "string" ||
      Number.isNaN(Date.parse(each.deletedAt))
    )
      throw new InvalidInputError("deleteAgain expects a list of { kind, id, deletedAt }.");
    const kind = DELETED_KINDS.find((known) => known === each.kind);
    if (!kind) throw new InvalidInputError(`deleteAgain can't take a ${String(each.kind)}.`);
    return {
      kind,
      id: each.id,
      deletedAt: new Date(Date.parse(each.deletedAt)).toISOString(),
    };
  });
}

/** A Citation's Document, Units and quote, as `readScannedQuote` and `readableQuote` take them. */
function parseQuoted(input: unknown): ScannedQuoteInput {
  if (!isRecord(input) || typeof input.quote !== "string") {
    throw new InvalidInputError("A Citation's Document, Units and quote are needed.");
  }
  const unit = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
  return {
    documentId: typeof input.documentId === "string" ? input.documentId : "",
    contentHash: typeof input.contentHash === "string" ? input.contentHash : null,
    pageFrom: unit(input.pageFrom),
    pageTo: unit(input.pageTo),
    quote: input.quote,
  };
}

/** The words just before and after an area (#118), where the view doesn't know its Unit. */
function parseAround(value: unknown): { before?: string; after?: string } | undefined {
  if (!isRecord(value)) return undefined;
  const before = typeof value.before === "string" ? value.before : undefined;
  const after = typeof value.after === "string" ? value.after : undefined;
  return before === undefined && after === undefined
    ? undefined
    : { ...(before !== undefined && { before }), ...(after !== undefined && { after }) };
}

/** The region a selection was drawn on (#118), or a refusal when it isn't a rectangle inside a Unit. */
function selectionArea(value: unknown): CitedArea {
  const area = parseCitedArea(value);
  if (!area) throw new InvalidInputError({ key: "error.selection.none" });
  return area;
}

function parseSelectedPart(input: unknown): SelectedPart {
  if (!isRecord(input) || typeof input.text !== "string") {
    throw new InvalidInputError({ key: "error.selection.none" });
  }
  const count = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
  const unit = input.unit === null || input.unit === undefined ? null : count(input.unit);
  // A Unit that isn't one would read as no Unit, and widen the check to the whole Document.
  if (unit === undefined || unit === 0)
    throw new InvalidInputError({ key: "error.selection.none" });
  const linesBefore = count(input.linesBefore);
  const linesAfter = count(input.linesAfter);
  return {
    unit,
    text: input.text,
    ...(linesBefore !== undefined && { linesBefore }),
    ...(linesAfter !== undefined && { linesAfter }),
    ...(typeof input.before === "string" && { before: input.before }),
    ...(typeof input.after === "string" && { after: input.after }),
  };
}

const STILL_PROCESSING: ReadonlySet<DocumentStatus> = new Set([
  "queued",
  "waiting-for-model",
  "embedding",
]);

export function createCore(adapters: CoreAdapters): Core {
  const { dataDir } = adapters.paths;
  mkdirSync(dataDir, { recursive: true });

  const db = openDatabase(join(dataDir, DATABASE_FILE), adapters.log);
  try {
    adapters.log?.info("core.startup.databaseOpened");
    migrate(db);
    adapters.log?.info("core.startup.storageReady");
  } catch (error) {
    db.close();
    throw error;
  }

  const now = () => (adapters.now?.() ?? new Date()).toISOString();
  const timings = createTimings({
    db,
    now: () => adapters.now?.() ?? new Date(),
    log: adapters.log ?? silentLogger,
  });
  timings.prune();
  const systemPaper = () =>
    paperFor(systemRegion(adapters.systemRegion?.(), adapters.systemLanguages()));
  const events = createEventHub();

  const knownSecrets = new Set<string>();
  // Logs what happens from here on, from the events: never the User's content.
  const activity = logActivity(events, adapters.log ?? silentLogger, knownSecrets);
  /** Logs a failed test of a provider's settings, by the kind of error. */
  const loggingTest =
    (what: Parameters<typeof activity.testFailed>[0]) =>
    async <R extends { ok: true } | { ok: false; error: ProviderError }>(
      test: Promise<R>,
    ): Promise<R> => {
      const result = await test;
      if (!result.ok) activity.testFailed(what, result.error.kind);
      return result;
    };
  let fileHasUncheckedText: (mindId: string) => boolean = () => true;
  const aiOutputs = createAiOutputs({
    db,
    now,
    newId: () => crypto.randomUUID(),
    changed: () => {
      if (!lifetime.signal.aborted) events.emit("aiOutputs.changed", null);
    },
    hasUncheckedText: (mindId) => fileHasUncheckedText(mindId),
  });
  const minds = createMinds(db, now);
  // Pages outside agents publish (#3406), kept with their versions; the host draws them.
  const canvases = createCanvases({
    db,
    ...(adapters.canvasFiles && { files: adapters.canvasFiles }),
    now,
    newId: () => crypto.randomUUID(),
    changed: (list) => {
      events.emit("canvases.changed", list);
      aiOutputs.notify();
    },
    markerWords: (cited) => {
      const t: Translate = (key, params) => translate(settings.get().language, key, params);
      const live = new Map(documents.names().map((document) => [document.id, document]));
      const labels = new Map(
        cited.map((citation, at) => {
          const document = live.get(citation.documentId);
          const where = citedLocation(citation, t, document ? [document] : null);
          return [
            citation.token,
            t("canvas.cite.label", {
              n: at + 1,
              document: document?.name ?? citation.documentName,
              location: where ?? "",
            }),
          ];
        }),
      );
      return {
        label: (token) => labels.get(token) ?? "",
        notFound: t("canvas.cite.notFound"),
      };
    },
  });
  /** The Mind, if this version may write to it: not one of a kind a newer version made. */
  const writableMind = (mindId: unknown): Mind => {
    const mind = minds.get(mindId);
    if (!isKnownKind(mind.kind)) {
      throw new MindReadOnlyError({ key: "error.mind.newerVersion" });
    }
    return mind;
  };
  const mindExists = (mindId: string) => {
    try {
      minds.get(mindId);
      return true;
    } catch {
      return false;
    }
  };
  // A link that comes before the first window has loaded waits for it: shown at once, it would
  // open under the tabs the window then restores (ADR-0033).
  let windowTookLinked = false;
  let heldLinked: AgentOpened["item"] | null = null;
  /** What an app link names, if it is there now (ADR-0033); null for any other link. */
  const linkedItem = (link: string): AgentOpened["item"] | null => {
    const linked = readAppLink(link);
    if (linked?.kind === "canvas") {
      return canvases.get(linked.id) ? { kind: "canvas", canvasId: linked.id } : null;
    }
    const mindId = linked?.kind === "file" ? newestHandedNote(linked.id) : linked?.id;
    return mindId && (mindExists(mindId) || checkTargets.exists(mindId))
      ? { kind: "mind", mindId }
      : null;
  };
  /** A Mind's name while the User can read it now; null once it is deleted or newer than this version. */
  const readableMindName = (mindId: string): string | null => {
    const found = minds.locate(mindId);
    if (!found || found.deletedAt !== null) return null;
    if (!isKnownKind(minds.get(mindId).kind)) return null;
    return found.name || translate(settings.get().language, "mind.untitled");
  };
  const handedFiles = createAgentFiles({ db, now, newId: () => crypto.randomUUID() });
  /** The Note of a handed-over file's newest version that has one; null for none (#3534). */
  const newestHandedNote = (fileId: string): string | null =>
    handedFiles.get(fileId)
      ? (handedFiles
          .versions(fileId)
          .filter((version) => version.mindId !== null)
          .at(-1)?.mindId ?? null)
      : null;
  /**
   * The Notes as the window lists them: the check of an earlier version of a file an outside agent
   * handed over names the Note of its newest version still kept, where it opens (#3412).
   */
  const listedMinds = (): Mind[] => {
    const all = minds.list();
    const live = new Set(all.map((mind) => mind.id));
    const byFile = new Map<string, string[]>();
    for (const { fileId, mindId } of handedFiles.versionNotes()) {
      if (live.has(mindId)) byFile.set(fileId, [...(byFile.get(fileId) ?? []), mindId]);
    }
    const newestOf = new Map<string, string>();
    for (const notes of byFile.values()) {
      const newest = notes.at(-1);
      if (newest) for (const each of notes.slice(0, -1)) newestOf.set(each, newest);
    }
    return all.map((mind) => {
      const newest = newestOf.get(mind.id);
      return newest ? { ...mind, supersededBy: newest } : mind;
    });
  };
  let agentsMindsChanged = () => {};
  const mindsChanged = () => {
    agentsMindsChanged();
    events.emit("minds.changed", listedMinds());
    aiOutputs.notify();
  };
  function renameJoinedTranscripts(mind: Mind): void {
    const transcripts = documents.rows().filter((each) => each.meetingMindId === mind.id);
    if (transcripts.length === 0) return;
    const displayed = mindName(mind).trim();
    const name = displayed
      ? translate(settings.get().language, "meetings.transcript.name", { meeting: displayed })
      : translate(settings.get().language, "meetings.transcript.nameAlone");
    events.emit(
      "documents.renamed",
      transcripts.map((document) =>
        documents.rename(document.id, name.slice(0, graphemeBoundary(name, MAX_NAME_LENGTH))),
      ),
    );
  }
  // The assistant's conversations (ADR-0017); Answers a quit left being written are settled now.
  const conversations = createConversations(db, now);
  const conversationsChanged = () => events.emit("conversations.changed", null);
  const publishConversation = (turn: Turn) => {
    conversations.publish(turn);
    events.emit("conversation.message", turn.question);
    events.emit("conversation.message", turn.answer);
    conversationsChanged();
  };
  const unsaved = createUnsavedChanges({
    dataDir: adapters.paths.dataDir,
    tempDir: adapters.paths.tempDir ?? tmpdir(),
    changed: (state) => events.emit("minds.unsaved", state),
  });
  let retainCheckEvidence: ((mindId: string) => void) | null = null;
  const fileChecks = createFileChecks({
    db,
    now,
    newId: () => crypto.randomUUID(),
    changed: (check) =>
      events.emit("checkDoc.changed", { targetId: check.targetId, of: checkedVersionOf(check) }),
  });
  const checkTargets = createFileCheckTargets({
    fileChecks,
    document: (documentId) => documents.getMany([documentId])[0] ?? null,
    filePath: (documentId) => documents.filePath(documentId),
    noteWordPackage: (mindId) => wordImports.packageOf(mindId),
    folderOf: (documentId) => library.folderOfDocument(documentId),
    peekNote: (mindId, look) => content.peek(mindId, look),
    peekReply: (targetId, look) => replyContent.read(targetId, look),
    noteTitle: (mindId) => mindName(minds.get(mindId)),
    canvas: (canvasId) => canvases.get(canvasId),
  });
  let syncMeetingTemplate: ((mindId: string) => void) | undefined;
  const content = createMindContent(
    db,
    now,
    (mindId, update, cause) => {
      events.emit("mind.update", { mindId, update, ...(cause && { cause }) });
      // Only notes the change; what became of AI text is worked out once the Mind is quiet.
      aiUse.contentStored(mindId);
      checkpoints.edited(mindId);
      mindIndex.contentStored(mindId);
      comparisons.mindChanged(mindId);
      checks.mindChanged(mindId);
      noteConversations.changed(mindId);
      syncMeetingTemplate?.(mindId);
      const renamed = minds.setAutoTitle(mindId, content.peek(mindId, firstLineOf));
      if (renamed) {
        const mind = minds.get(mindId);
        if (!mind.title) renameJoinedTranscripts(mind);
      }
      if (minds.markEdited(mindId) || renamed) mindsChanged();
    },
    {
      unsaved: unsaved.mindUnsaved,
      persisted: (mindId) => {
        rebuildFigureRetention(mindId);
        retainCheckEvidence?.(mindId);
      },
      compacted: (mindId, keys) => {
        try {
          reframed.compacted(mindId, keys);
        } catch (error) {
          // Runs inside the compaction's transaction: a Note is worked out again rather than fail it.
          console.error(
            `Mind ${mindId}: keeping its results' frames through compaction failed`,
            error,
          );
        }
      },
      upgrade: (blocks) => {
        const keyed = keyMarks(blocks);
        const cleaned = cleanStagedProposals(blocks);
        return keyed || cleaned;
      },
    },
  );
  const mindSnapshots = createMindSnapshots(content);
  const reframed = createReframedResults({
    db,
    now,
    build: adapters.build,
    content,
    title: (mindId) => {
      try {
        return mindName(minds.get(mindId));
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
    },
    known: (mindId) => events.emit("mind.reframed", { mindId }),
    reportError: (error) => console.error(error),
  });
  const noteConversations = createNoteConversations({
    content,
    mindIds: () => minds.list().map((mind) => mind.id),
  });
  const changes = createChanges({ notes: content, now: () => adapters.now?.() ?? new Date() });
  // A Mind waiting in Recently deleted comes back with its Citations, so it counts until it is purged.
  const eachCitingMind = (
    visit: (blocks: Y.XmlFragment, mindId: string) => void,
    exceptMindId?: string,
  ) => {
    for (const mind of db.all<{ id: string; deleted_at: string | null }>(
      "SELECT id, deleted_at FROM minds WHERE purged_at IS NULL",
    )) {
      if (mind.id === exceptMindId) continue;
      const look = (blocks: Y.XmlFragment) => visit(blocks, mind.id);
      if (mind.deleted_at === null) content.peek(mind.id, look);
      else content.peekDeleted(mind.id, look);
    }
  };
  let noteReadAgain: ((mindId: string) => void) | undefined;
  const mindIndex = createMindIndex({
    db,
    now,
    content,
    readAgain: (mindId) => {
      try {
        noteReadAgain?.(mindId);
      } finally {
        reframed.keep(mindId);
      }
    },
    reportError: (error) => console.error(error),
  });
  // The record of AI use stays on this computer: it takes nothing from the network or the usage-data catalog.
  const aiUse = createAiUse({
    db,
    now,
    content,
    requireMind: (mindId) => {
      if (fileCheckIdOf(mindId) === null) minds.get(mindId);
    },
    changed: (status) => events.emit("aiUse.changed", status),
    reportError: (error) => console.error(error),
  });
  const recordAllAiUse = (inputs: readonly RecordAiUseInput[]) => {
    aiUse.recordAll(inputs);
  };
  // A writing suggestion the User accepted (#282). It holds no Block ids: the words went into
  // the paragraph being written, so there is nothing to follow, only the use to record.
  events.on("suggestion.accepted", (accepted) => {
    aiUse.record([
      {
        mindId: accepted.mindId,
        kind: "suggestion-accepted",
        providerId: accepted.providerId,
        modelId: accepted.modelId,
        characters: accepted.characters,
        occurredAt: accepted.acceptedAt,
      },
    ]);
  });
  // The level Skill scripts run at: the given Executor's, else the local one's below ("none").
  const scriptSandbox = adapters.executor?.level ?? "none";
  const capture = adapters.audioCapture;
  const settings = createSettings(
    db,
    now,
    adapters.systemLanguages,
    scriptSandbox,
    !capture ? "none" : capture.systemAudio ? "both" : "microphone",
    () => adapters.systemUserName?.() || accountName(),
    adapters.sandboxProblem ?? null,
    adapters.transcriber !== undefined,
  );
  try {
    if (ensureWorkspace(db, now).made) {
      turnOnAtFirstStart({
        settings,
        loginItem: adapters.loginItem,
        callWatcher: adapters.callWatcher,
        records: capture !== undefined,
        log: adapters.log ?? silentLogger,
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }
  const folders = createFolders(db, now);
  const foldersChanged = () => events.emit("folders.changed", folders.list());
  // A kind's Tag shows in the interface's language (#2339).
  const tags = createTags(db, now, () => settings.get().language);
  // First run: the preset Tags, each its kind's.
  tags.seedPresets();
  const tagsChanged = () => {
    events.emit("tags.changed", tags.list());
    tagger.tagsDefined();
  };
  /** Set once automatic tagging exists: it hears about every Document that becomes ready. */
  let documentReady = (_documentId: string) => {};
  /** Set once rerank exists: a Document became ready, so the built-in reranking model is needed. */
  let prepareRerank = () => {};
  let libraryDocumentChanged = (_document: Document) => {};
  const batches = createBatches({
    db,
    emit: (batch) => events.emit("documents.batch", batch),
    file: (documentId, groupId) => library.file(documentId, groupId),
  });
  const rememberSecret = (secret: string) => {
    knownSecrets.add(secret);
  };
  const secrets = createSecrets(adapters.keychain, settings, rememberSecret);
  const pdfPasswords = createPdfPasswords(secrets, settings);
  const viewing = createViewing();
  /** Forgets the passwords of Documents gone from the Library (#763), and says which are kept. */
  const forgetPasswords = async (ids: readonly string[]) => {
    const kept = pdfPasswords.kept();
    const gone = ids.filter((id) => kept.includes(id));
    if (gone.length === 0) return;
    for (const id of gone) await pdfPasswords.forget(id);
    events.emit("documentPasswords.changed", pdfPasswords.kept());
  };
  const consent = createConsent(db, events, now);
  /** Aborts work still running (model downloads, a ChatGPT sign-in, provider requests) when the core closes. */
  const lifetime = new AbortController();
  const filesClosing = createFilesClosing(adapters.conversationFilesStore);
  const downloads = adapters.modelDownloads;
  const modelCopies = downloads?.copies ?? MODEL_COPIES;
  const modelSources = createModelSources({
    fetch: downloads?.fetch ?? fetch,
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    language: () => settings.get().language,
    choice: () => settings.get().device.modelSource,
    ...(downloads?.proxy && { proxy: downloads.proxy }),
    copies: modelCopies,
    ...(downloads?.stallMs !== undefined && { stallMs: downloads.stallMs }),
    log: adapters.log ?? silentLogger,
  });
  const embeddingModel = createEmbeddingModel({
    definition: BUILT_IN_EMBEDDING_MODEL,
    source: adapters.embeddingModelSource,
    sources: modelSources,
    dataDir,
    embedder: adapters.embedder,
    emitStatus: (status) => events.emit("embeddingModel.status", status),
  });
  // Reads scanned pages (#397), when this copy has a recognizer to read them with.
  const textRecognitionModel = adapters.textRecognizer
    ? createTextRecognitionModel({
        definition: BUILT_IN_TEXT_RECOGNITION_MODEL,
        source: adapters.textRecognitionModelSource,
        sources: modelSources,
        dataDir,
        recognizer: adapters.textRecognizer,
        emitStatus: (status) => events.emit("textRecognitionModel.status", status),
      })
    : undefined;
  // A Document waiting for its password counts as indexing until it is read.
  const indexingSince = new Map<string, number>();
  const timeIndexing = (document: Document) => {
    const since = indexingSince.get(document.id);
    if (document.status === "extracting") {
      if (since === undefined) indexingSince.set(document.id, performance.now());
      return;
    }
    if (since === undefined || STILL_PROCESSING.has(document.status)) return;
    indexingSince.delete(document.id);
    if (document.status !== "ready") return;
    timings.step("index-document", document.kind, performance.now() - since, document.pageCount);
  };
  const timedRecognition = (model: TextRecognitionModel): TextRecognitionModel => ({
    get reader() {
      return model.reader;
    },
    status: () => model.status(),
    retry: () => model.retry(),
    onReady: (listener) => model.onReady(listener),
    read: (picture, page) =>
      timings.local(
        "ocr-page",
        model.reader,
        () => model.read(picture, page),
        (lines) => lines.length,
      ),
    readFile: (file, page) =>
      timings.local("ocr-page", model.reader, () => model.readFile(file, page)),
    close: () => model.close(),
  });
  /** What `getTextRecognitionModel` says in a copy that has no recognizer: nothing to download. */
  const textRecognitionUnavailable: EmbeddingModelStatus = {
    name: BUILT_IN_TEXT_RECOGNITION_MODEL.name,
    host: new URL(BUILT_IN_TEXT_RECOGNITION_MODEL.source.baseUrl).host,
    state: "not-downloaded",
    downloadedBytes: 0,
    totalBytes: 0,
    error: null,
  };
  /** Reports the embedding settings again; set once Documents exist. */
  let embeddingChanged = () => {};
  /** A Document's status changed: during a rebuild, its progress may have too. */
  let rebuildMayHaveProgressed = () => {};
  // The embedding model search uses: the built-in one, or the provider the User chose.
  const embedding = createActiveEmbedding({
    builtIn: embeddingModel,
    settings,
    secrets,
    consent,
    createModel: adapters.createEmbeddingModel ?? createAiSdkEmbeddingModel,
    signal: lifetime.signal,
    onChange: () => embeddingChanged(),
    accountKey: async (kind) => (await chat.apiKeyOf(kind))?.apiKey ?? null,
  });
  const onUsageDisabled: (() => void)[] = [];
  // Usage data: only from a copy built to send it, only while the User agrees, never in local mode.
  const usageData = createUsageData({
    settings,
    sender: adapters.usageData,
    localOnly: () => embedding.localOnly(),
    onDisabled: () => {
      for (const drop of onUsageDisabled) drop();
    },
  });
  const recordAiConnected = (client: string | null) => {
    usageData.record({
      event: "ai_connected",
      fields: { program: aiProgramOf(client) },
    });
  };
  const outsideUsage = createOutsideAiUsageTracker({
    enabled: () => usageData.isSending(),
    record: (event) => usageData.record(event),
    now: () => (adapters.now?.() ?? new Date()).getTime(),
  });
  const countedFixAskRequests = new Set<string>();
  const recordFixAskLanded = (requestId: string) => {
    if (!usageData.isSending() || countedFixAskRequests.has(requestId)) return;
    countedFixAskRequests.add(requestId);
    usageData.record({ event: "check_fix_applied", fields: { way: "asked_ai" } });
  };
  const acceptedFixAskRequests = (doc: Y.Doc): Set<string> => {
    const found = new Set<string>();
    const map = doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD);
    for (const requestId of map.keys()) {
      const made = proposalRequestOf(doc, requestId);
      if (made?.source === "outside-agent" && made.fixAsk === true) {
        if (decisionsOn(doc, requestId).accepted > 0) found.add(requestId);
      }
    }
    return found;
  };
  onUsageDisabled.push(() => {
    outsideUsage.clear();
    countedFixAskRequests.clear();
  });
  const modelSpend = createModelSpend({
    db,
    settings,
    now: () => adapters.now?.() ?? new Date(),
    sending: () => usageData.status().enabled,
    record: (event) => usageData.record(event),
  });
  const privacy = createPrivacy({ settings, crashReporter: adapters.crashReporter, usageData });
  const privacyChanged = () => events.emit("privacy.changed", privacy.status());
  const modelRuntimeFolder = createModelRuntimeFolderNotice(
    db,
    adapters.modelRuntimeFolder,
    adapters.shell,
    adapters.log,
  );
  const platform = process.platform;
  const retention = createVersionRetention(db, now);
  const missingFigureRecords = new Set<string>();
  /** Once a Mind, however often its changes are stored: the log isn't the place the User sees it. */
  const missingFigureRecord = (mindId: string, keeping: string) => {
    if (missingFigureRecords.has(mindId)) return;
    missingFigureRecords.add(mindId);
    console.error(`Mind ${mindId}: a calculated figure's Analysis record is missing; ${keeping}`);
  };
  const rebuildFigureRetention = (mindId: string) => {
    if (
      content.isLoaded(mindId) &&
      content.read(mindId, (blocks) => blocks.doc !== null && hasPendingMindChanges(blocks.doc))
    )
      return;
    content.readPersisted(mindId, (doc) => {
      if (contentVersionOf(doc) > CONTENT_SCHEMA_VERSION || hasPendingMindChanges(doc)) return;
      let citations: ReturnType<typeof figureCitations>;
      try {
        citations = figureCitations(doc.getXmlFragment(MIND_CONTENT_FIELD));
      } catch (error) {
        console.error(`Mind ${mindId}: retaining calculated figure sources failed`, error);
        return;
      }
      // A figure whose Analysis record is gone doesn't say what it rests on: keep what is retained.
      if (citations === null) {
        missingFigureRecord(mindId, "keeping its retained sources");
        return;
      }
      const documents = new Set(
        citations.flatMap(({ documentId }) => (typeof documentId === "string" ? [documentId] : [])),
      );
      const units: CitedUnits[] = [];
      for (const citation of citations) addCitedUnit(citation, documents, units);
      const versions = units.flatMap(({ documentId, contentHash, pageFrom, pageTo }) =>
        contentHash ? [{ documentId, contentHash, pageFrom, pageTo }] : [],
      );
      db.transaction(() => {
        retention.retain("note-figure", mindId, versions);
        retention.retain("checkpoint", noteFigureCheckpointOwner(mindId), versions);
      });
    });
  };
  for (const { id } of db.all<{ id: string }>(
    `SELECT m.id FROM minds m WHERE m.purged_at IS NOT NULL AND EXISTS (
       SELECT 1 FROM retained_versions r WHERE r.deleted_at IS NULL AND
         ((r.kind = 'note-figure' AND r.owner_id = m.id)
          OR (r.kind = 'checkpoint' AND r.owner_id = ? || m.id)))`,
    [NOTE_FIGURE_CHECKPOINT_PREFIX],
  ))
    rebuildFigureRetention(id);
  const checkpoints = createCheckpoints({
    db,
    now,
    content,
    retention,
    rebuildFigureRetention,
    requireMind: (mindId) => writableMind(mindId).id,
    changed: (mindId) => {
      events.emit("checkpoints.changed", { mindId });
      events.emit("versions.changed", { target: { kind: "mind", id: mindId } });
    },
    stopAnswer: (mindId, answerId) => answers.stop({ mindId, answerId }),
    settleAnswers: (mindId) => answers.settleOrphans(mindId),
    reportError: (error) => console.error(error),
    personId: () => settings.get().user.personId ?? null,
  });
  // Background work (automatic tagging, Organize's classification, saving cited pages): one
  // job at a time, giving way to Answers.
  const background = createBackgroundQueue({ reportError: (error) => console.error(error) });
  let documents: ReturnType<typeof createDocuments>;
  let citedPages: CitedPages;
  let annotations: ReturnType<typeof createAnnotations>;
  /** Set once created, so a failure after it can close it. */
  let createdDocuments: ReturnType<typeof createDocuments> | undefined;
  /** The Transcripts module's, once it is made: they are made after the Documents. */
  let readsTimedByWriter = (_path: string): boolean => false;
  try {
    documents = createdDocuments = createDocuments({
      db,
      dataDir,
      ownFolders: () => adapters.paths.ownFolders ?? [],
      now,
      readsTimedByWriter: (path) => readsTimedByWriter(path),
      localOnly: () => embedding.localOnly(),
      log: adapters.log ?? silentLogger,
      model: embedding.model,
      textRecognition: textRecognitionModel && timedRecognition(textRecognitionModel),
      ...(adapters.decodePicture && { decodePicture: adapters.decodePicture }),
      ...(adapters.scansAtOnce !== undefined && { scansAtOnce: adapters.scansAtOnce }),
      pdfPassword: (id) => pdfPasswords.of(id),
      readingSpeed: {
        read: () => settings.readDeviceValue(READING_SPEED),
        write: (speed) => settings.writeDeviceValue(READING_SPEED, speed),
      },
      folders,
      emitStatus: (document, unchanged = false) => {
        timeIndexing(document);
        events.emit("document.status", document);
        // A Document as it was (back from Recently deleted, or embedded again) isn't filed again (#1433, #2023).
        if (!unchanged) libraryDocumentChanged(document);
        batches.changed([document.id]);
        rebuildMayHaveProgressed();
      },
      emitMoved: (moved) => {
        for (const document of moved) fileInBoundFolder(document.id);
        events.emit("documents.moved", moved);
      },
      emitRemoved: (ids) => {
        events.emit("documents.removed", ids);
        batches.changed(ids);
        forgetPasswords(ids).catch((error: unknown) =>
          console.error("A removed Document's PDF password couldn't be forgotten.", error),
        );
      },
      emitKept: (kept) => events.emit("keptCitationTexts.changed", kept),
      fileAnnotations: (documentId, contentHash, found) => {
        annotations.replaceFileAnnotations(documentId, contentHash, found);
        events.emit("annotations.changed", { documentId });
      },
      foldersChanged,
      linkedFoldersChanged: (list) => {
        events.emit("linkedFolders.changed", list);
        batches.linkedFoldersChanged(list);
      },
      onFound: (documentId) => {
        batches.found(documentId);
        fileInBoundFolder(documentId);
      },
      onNotCitedChoice: (documentId, at) => handedFiles.settleNotCited(documentId, at),
      handedCopyAt: (path) =>
        handedCopyAt(
          handedFiles,
          path,
          (documentId) => documents.getMany([documentId])[0]?.linkedFolderId === null,
        ),
      onReady: (documentId) => {
        // There is something to search now: the built-in reranking model downloads, if it reranks.
        prepareRerank();
        documentReady(documentId);
      },
      // Tagged as soon as its text, or a scan's first pages, can be read, not once embedded (#2308).
      onText: (documentId) => documentReady(documentId),
      // Citations live in Minds, anywhere: in Answers, or copied into Notes; and in
      // conversations. Features other than Citations retain what they need too.
      citedUnits: (documentIds) => {
        const wanted = new Set(documentIds);
        const cited: CitedUnits[] = [];
        eachCitingMind((fragment) => addCitedUnits(fragment, wanted, cited));
        conversations.addCitedUnits(wanted, cited);
        addOwnAiReplyCitedUnits(db, wanted, cited, adapters.log);
        retention.addRetainedUnits(wanted, cited);
        return cited;
      },
      // iCloud Drive before macOS 14 downloads a stub's file when asked by its command-line tool.
      ...(platform === "darwin" && {
        downloadStub: async (path: string) => {
          const child = await adapters.processes.spawn("brctl", ["download", path]);
          await new Promise<void>((resolve) => {
            child.once("exit", () => resolve());
            child.once("error", () => resolve());
          });
        },
      }),
      linkedFolders: {
        watch:
          adapters.linkedFolders?.watch ?? fsWatchFolder(adapters.linkedFolders?.settleMs ?? 300),
        stat: adapters.linkedFolders?.stat ?? statIdentity,
        retryMs: adapters.linkedFolders?.retryMs ?? 30_000,
        detectDataless: adapters.linkedFolders?.detectDatalessFiles ?? platform === "darwin",
      },
    });
    citedPages = createCitedPages({
      db,
      dataDir,
      now,
      retention,
      background,
      document: (id) => documents.getMany([id])[0] ?? null,
      filePath: (id) => documents.filePath(id),
      drawPdf: async (documentId, file, contentHash, pages, signal) =>
        documentCitedPages(file, contentHash, pages, signal, await pdfPasswords.of(documentId)),
      capturePage: adapters.capturePage,
      log: adapters.log ?? silentLogger,
    });
    // Old versions' text, the text kept of unlinked Documents, and the cited pages, that no
    // Citation quotes and no feature retains any more go, at startup only: nothing is being
    // written or undone then, so no Citation is in flight. The retained versions are one
    // query, whatever their kind, and one walk over the Minds serves both.
    const collectVersions = documents.hasOldVersions() || documents.keptCitationTexts().length > 0;
    const pagesCited = citedPages.collector();
    if (collectVersions || pagesCited) {
      const cited: CitedVersions = new Map();
      let complete = true;
      eachCitingMind((fragment, mindId) => {
        if (collectVersions) {
          try {
            if (!addCitedVersions(fragment, cited)) {
              complete = false;
              missingFigureRecord(mindId, "keeping old versions");
            }
          } catch (error) {
            complete = false;
            console.error(`Mind ${mindId}: reading retained source dependencies failed`, error);
          }
        }
        if (pagesCited) eachCitation(fragment, pagesCited.cite);
      });
      // First, so a version only a page that went retained goes now too.
      if (pagesCited) {
        conversations.eachCitation(pagesCited.cite);
        eachOwnAiReplyCitation(db, pagesCited.cite, adapters.log);
        pagesCited.collect();
      }
      if (collectVersions && complete) {
        conversations.addCitedVersions(cited);
        addOwnAiReplyCitedVersions(db, cited, adapters.log);
        retention.addRetainedVersions(cited);
        const quoted = (documentId: string, contentHash: string) =>
          isCited(cited, documentId, contentHash);
        documents.collectOldVersions(quoted);
        documents.releaseKeptText(quoted);
      }
    }
    citedPages.sweep();
    retention.forgetReleased();
    citedPages.forgetGone();
  } catch (error) {
    lifetime.abort();
    // Created, but collecting old versions failed.
    createdDocuments?.close();
    embeddingModel.close();
    db.close();
    throw error;
  }
  annotations = createAnnotations(db, now, {
    currentVersion: (documentId) => documents.currentVersion(documentId),
    cite: (documentId, anchor) =>
      citeSelection(documents, {
        documentId,
        parts: anchor.parts,
        ...(anchor.area && { area: anchor.area }),
        unit: anchor.unit ?? null,
        ...(anchor.around && { around: anchor.around }),
      }),
  });
  const annotationsChanged = (documentId: string) =>
    events.emit("annotations.changed", { documentId });
  // A saved page and its pictures are fetched only from the public internet: never this
  // computer or a local network, every redirect checked as an address is (#2553).
  const publicFetcher = createPublicFetch(adapters.web);
  const webPages = createWebPages({
    db,
    dataDir,
    now,
    documents,
    languages: () =>
      settings.get().language === "zh-CN" ? ["zh-CN", "zh;q=0.9", "en;q=0.8"] : ["en", "*;q=0.5"],
    fetch: publicFetcher.fetch,
    pictureFetch: publicFetcher.fetch,
    ...(adapters.pageLook ? { look: adapters.pageLook } : {}),
    keepLookByDefault: () => settings.get().user.keepWebPageLook,
    localOnly: () => embedding.localOnly(),
    signal: lifetime.signal,
    reportError: (error) => console.error("A web page's picture or look couldn't be kept:", error),
    ...adapters.webPages,
  });
  webPages.dropPurged().catch((error: unknown) => console.error(error));
  // A Citation was made, in an Answer (in a Mind or a conversation) or with a suggestion the
  // User accepted: its page is saved in the background.
  events.on("answer.finished", (finished) => citedPages.citationsMade(finished.citations));
  events.on("suggestion.accepted", (accepted) => citedPages.citationsMade([accepted.citation]));
  citedPages.start();
  let skills: ReturnType<typeof createSkills>;
  try {
    skills = createSkills({
      db,
      dataDir,
      now,
      reportError: (error) => console.error(error),
      builtInSkills: adapters.paths.builtInSkills,
    });
  } catch (error) {
    lifetime.abort();
    documents.close();
    embeddingModel.close();
    db.close();
    throw error;
  }
  /** Skills changed: say so; whether scripts can run, and so what chat sends, may have too. */
  const skillsChanged = () => {
    events.emit("skills.changed", skills.list());
    if (syncChatFlow()) readinessChanged().catch((error: unknown) => console.error(error));
  };

  /** The embedding settings, with the rebuild's progress; a rebuild that has finished ends here. */
  const embeddingSettings = async (): Promise<EmbeddingSettings> => {
    const reason = embedding.rebuildReason();
    let rebuild: EmbeddingSettings["rebuild"] = null;
    if (reason) {
      const progress = documents.embeddingProgress();
      if (progress.done >= progress.total) embedding.endRebuild();
      else rebuild = { reason, ...progress };
    }
    return {
      provider: await embedding.provider(),
      localOnly: embedding.localOnly(),
      rebuild,
      error: embedding.error(),
    };
  };
  embeddingChanged = () => {
    embeddingSettings().then(
      (current) => {
        if (!lifetime.signal.aborted) events.emit("embedding.changed", current);
      },
      (error: unknown) => {
        // Reading the keychain is async, so the core may have closed meanwhile.
        if (!lifetime.signal.aborted) console.error(error);
      },
    );
  };
  /** The rebuild's progress last reported, so each Document finishing is reported once. */
  let reportedProgress = "";
  rebuildMayHaveProgressed = () => {
    if (!embedding.rebuildReason()) return;
    const { total, done } = documents.embeddingProgress();
    const progress = `${done}/${total}`;
    if (progress === reportedProgress) return;
    reportedProgress = progress;
    embeddingChanged();
  };

  /** Reports rerank's settings again; set once rerank exists. */
  let reportRerank = () => {};
  // The built-in reranking model, the default: downloaded once there are Documents to search.
  const rerankingModel = createRerankingModel({
    definition: BUILT_IN_RERANKING_MODEL,
    source: adapters.rerankingModelSource,
    sources: modelSources,
    dataDir,
    crossEncoder: adapters.crossEncoder,
    emitStatus: () => reportRerank(),
    log: adapters.log ?? silentLogger,
  });
  // Rerank: the built-in model by default, a Cohere or Voyage key (paused in local mode), or off.
  const rerank = createRerank({
    settings,
    secrets,
    consent,
    createModel: adapters.createRerankingModel ?? createAiSdkRerankingModel,
    builtIn: rerankingModel,
    localOnly: () => embedding.localOnly(),
    signal: lifetime.signal,
    accountKey: async (kind) => (await chat.apiKeyOf(kind))?.apiKey ?? null,
  });
  const rerankChanged = async () => {
    const status = await rerank.status();
    if (!lifetime.signal.aborted) events.emit("rerank.changed", status);
    return status;
  };
  // A key typed for search or reranking before keys were one per company (#2835) that is the
  // account's key too changes nothing when it goes; one that differs stays, and its row says so.
  void (async () => {
    if ((await embedding.olderKey()) === "same") await embedding.forgetOlderKey();
    if ((await rerank.olderKey()) === "same") await rerank.forgetOlderKey();
  })().catch((error: unknown) => {
    if (!lifetime.signal.aborted) console.error("Couldn't tidy the older search keys:", error);
  });
  reportRerank = () => {
    if (!rerank.usesBuiltIn()) return;
    rerankChanged().catch((error: unknown) => {
      // Reading the keychain is async, so the core may have closed meanwhile.
      if (!lifetime.signal.aborted) console.error(error);
    });
  };
  prepareRerank = () => rerank.prepare();
  // Documents to search from an earlier run: the built-in reranking model downloads now, or
  // carries on from where the app quit, if it reranks them.
  if (documents.searchableCount() > 0) rerank.prepare();
  /** Set once outside agents exist: Local mode pauses them. */
  let agentsLocalModeChanged = (): Promise<void> => Promise.resolve();
  let agentsModelChanged = (_ready: boolean) => {};
  /**
   * Where meeting audio may go changed: a live cloud stream whose gate closed stops now (#141).
   * Resolves once the transcription process has dropped it (#2702).
   */
  let transcriptionGateChanged = (): Promise<void> => Promise.resolve();
  /** Set once Connectors exist: Local mode pauses those on other computers. */
  let connectorsLocalModeChanged = () => {};
  /** Set once calendars exist: Local mode stops reading Google and Microsoft. */
  let calendarsLocalModeChanged = () => {};
  let claudeCodeInstallLocalModeChanged = () => {};
  let clearFilesOnLocalMode = async (_localOnly: boolean, _toggled: boolean) => {};
  /**
   * Local mode on or off: embeddings may switch back to the built-in model,
   * rerank pauses, usage data stops, and outside agents pause.
   */
  const setLocalOnly = async (enabled: unknown) => {
    const wasLocal = embedding.localOnly();
    await embedding.setLocalOnly(enabled);
    library.resume();
    if (embedding.localOnly()) {
      // A prompt still open for a cloud service closes: whatever the User answers, nothing goes (ADR-0022).
      consent.refuseWaiting(
        ({ flow }) => !consent.onThisComputer(flow.id, flow.service.id),
        () => new LocalModeError(),
      );
    }
    const dropped = transcriptionGateChanged();
    const toggled = wasLocal !== embedding.localOnly();
    if (toggled) {
      usageData.localModeChanged();
      privacyChanged();
      // Documents waiting to be allowed on a cloud service aren't, in Local mode (#2308).
      events.emit("library.changed", null);
      await agentsLocalModeChanged();
      connectorsLocalModeChanged();
      calendarsLocalModeChanged();
      claudeCodeInstallLocalModeChanged();
      await rerankChanged();
      // Questions to a cloud model are refused now (or allowed again): the chat model's readiness changed.
      await readinessChanged();
      // An Answer on its way to a cloud model stops at once, with the reason.
      if (embedding.localOnly()) await answers.stopCloud();
    }
    await dropped;
    await clearFilesOnLocalMode(embedding.localOnly(), toggled);
    return embeddingSettings();
  };

  // Sign-in changes can happen in the middle of a request (a refresh that fails), so they report through events.
  let chatGptChanged = () => {};
  let chatGptLimitsChanged = () => {};
  const chatGptStore = adapters.chatGptStore;
  const chatGpt = createChatGptPlan({
    endpoints: { ...CHATGPT_PLAN_ENDPOINTS, ...adapters.chatGptPlan },
    secrets,
    ...(chatGptStore && {
      sharedStore: {
        secrets: createSecrets(chatGptStore.keychain, settings, rememberSecret),
        refreshLock: createFileLock(chatGptStore.lockFile),
      },
    }),
    settings,
    browser: adapters.browser,
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    onChange: () => chatGptChanged(),
    onLimitsChange: () => chatGptLimitsChanged(),
  });
  // What the experimental ChatGPT provider left on this device goes (see migration 53).
  chatGpt.forgetCodexSignIn().catch((error: unknown) => {
    console.error("The experimental ChatGPT provider's sign-in couldn't be removed.", error);
  });
  let claudeAccountChanged = () => {};
  const claudeProfile = adapters.claudeAccount ?? ANTHROPIC_OAUTH;
  const claudeAccount = createClaudeAccount({
    config: claudeProfile,
    secrets,
    language: () => settings.get().language,
    browser: adapters.browser,
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    onChange: () => claudeAccountChanged(),
  });
  let copilotChanged = () => {};
  const copilotProfiles = adapters.copilotProfiles ?? COPILOT_PROFILES;
  const copilot = createCopilotAccount({
    profiles: copilotProfiles,
    secrets,
    browser: adapters.browser,
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    onChange: () => copilotChanged(),
  });
  const meter = createMeter({
    db,
    now: () => adapters.now?.() ?? new Date(),
    cap: () => settings.get().user.monthlyCap,
    timings,
  });
  // Nothing is in flight yet: what is still reserved was left by a crash.
  meter.settleOpen();
  const unsupportedSettings = createUnsupportedSettings();
  const chat = createChat({
    db,
    now,
    settings,
    secrets,
    consent,
    createModel: (spec) =>
      unsupportedSettings.wrap(
        (adapters.createChatModel ?? createAiSdkChatModel)(spec),
        `${spec.kind}\n${spec.modelId}`,
      ),
    chatGpt,
    claudeAccount,
    copilot,
    ollamaModels: adapters.ollamaModels ?? createOllamaModels(),
    localOnly: () => embedding.localOnly(),
    meter,
    ...(adapters.modelFacts && {
      modelFacts: (provider, modelId) => adapters.modelFacts?.(provider, modelId),
    }),
  });

  /** Set once readiness can be reported: Connectors turned on or off change what chat sends. */
  let connectorsToggled = () => {};
  const connectors = createConnectors({
    db,
    now,
    clock: () => (adapters.now?.() ?? new Date()).getTime(),
    secrets,
    processes: adapters.processes,
    browser: adapters.browser,
    consent,
    localOnly: () => embedding.localOnly(),
    signInPages: (name) => {
      const { language } = settings.get();
      return {
        success: {
          title: translate(language, "remoteConnectors.page.success.title", { name }),
          body: translate(language, "remoteConnectors.page.success.body"),
        },
        failure: {
          title: translate(language, "remoteConnectors.page.failure.title", { name }),
          body: translate(language, "remoteConnectors.page.failure.body"),
        },
      };
    },
    onChange: (list) => events.emit("connectors.changed", list),
    onEnabledChange: () => connectorsToggled(),
    reportError: (error) => console.error(error),
    fetch: adapters.connectorFetch ?? globalThis.fetch,
    ...(adapters.connectorSignInTimeoutMs !== undefined && {
      timing: { signInTimeoutMs: adapters.connectorSignInTimeoutMs },
    }),
  });
  connectorsLocalModeChanged = () => connectors.localModeChanged();
  /** Skill scripts can run: the User hasn't turned them off, and a Skill that is on has some. */
  const scriptsOffered = () =>
    settings.get().device.skillScriptsEnabled && skills.anyEnabledWithScripts();
  /**
   * With a Connector on, Answers send the chat model what its Tools return,
   * so the chat flow sends "tool-results" too, and asks again for it. So do
   * Skill scripts that can run (#41): what they print could be anything.
   *
   * Skills alone don't add "tool-results": their Tools (`use_skill`,
   * `read_skill_file`) return only a Skill's own instructions and files, which
   * the chat flow names as "skill-files".
   */
  const sendsToolResults = () => connectors.anyEnabled() || scriptsOffered();
  /** Whether the chat flow sends "tool-results", as last registered. */
  let toolResultsSent: boolean | null = null;
  /** Registers what the chat flow sends now; true if "tool-results" came or went. */
  const syncChatFlow = (): boolean => {
    const flow = consent.registry.get("chat");
    if (!flow) return false;
    const withResults = sendsToolResults();
    const sends = withResults ? [...CHAT_FLOW_SENDS, "tool-results" as const] : CHAT_FLOW_SENDS;
    consent.registry.register({ ...flow, sends });
    const changed = toolResultsSent !== null && toolResultsSent !== withResults;
    toolResultsSent = withResults;
    return changed;
  };
  syncChatFlow();

  // The programs Tools start go through one Executor (#61): by default the local one, at
  // sandbox level "none".
  const executor =
    adapters.executor ??
    createLocalExecutor({
      processes: adapters.processes,
      tempDir: adapters.paths.tempDir ?? tmpdir(),
      reportError: (error) => console.error(error),
    });
  // Code on whole Documents, in the OS sandbox only (ADR-0025): Python is IncarnaMind's own,
  // downloaded the first time code needs it.
  const codeHost =
    executor.level === "os"
      ? adapters.codeRuntime?.start({
          executor,
          dataDir,
          tempDir: adapters.paths.tempDir ?? tmpdir(),
          fetch: adapters.modelDownloads?.fetch ?? fetch,
          emitStatus: (status) => events.emit("pythonRuntime.status", status),
          ...(adapters.log && { log: adapters.log }),
        })
      : undefined;
  const pythonRuntime = codeHost?.python ?? null;
  const codeRunner = codeHost?.runner;
  // Running Skill scripts (#41), each in its own temporary folder.
  const scriptRunner = createScriptRunner({
    executor,
    runtimes: adapters.scriptRuntimes,
    python: () => pythonRuntime?.installed() ?? null,
  });

  // Asking the User before a Connector Tool that may change something runs (#38).
  const approvals = createApprovals({
    db,
    events,
    now,
    owners: {
      connectors: () => new Map(connectors.list().map((each) => [each.id, each.name])),
      skills: () => new Map(skills.list().map((each) => [each.id, each.name])),
    },
  });

  const questions = createQuestions(events);
  const windowCommands = createWindowCommands(events);

  // Requests to one service kept apart, as its operator asks: Look up and Find sources share them.
  const paceTimers = adapters.paceTimers ?? realTimers;
  const pace = createPace(paceTimers);
  // Find sources (#296): searches Source providers with consent, never in local mode, and adds
  // what the User chooses to the Library, as Documents (open copies) or reference records.
  const sources = createSources({
    db,
    now,
    clock: () => paceTimers.now(),
    consent,
    localOnly: () => embedding.localOnly(),
    secrets,
    providers: createSourceProviders(adapters.sourceProviders, async (id) => {
      try {
        return storedApiKey(await secrets.tryGet(sourceKeySecret(id)));
      } catch (error) {
        if (error instanceof KeyCharacterError)
          throw new SourceError("key-rejected", error.message);
        throw error;
      }
    }),
    http: createSourceHttp(pace, paceTimers),
    folder: join(dataDir, "Sources"),
    checkFolder: (folderId) => {
      library.target({ groupId: folderId });
    },
    async addFile(path, folderId, added) {
      const batchId = batches.begin(folderId);
      try {
        const result = await documents.add([path], (documentId) => {
          batches.added(batchId, documentId);
          added(documentId);
        });
        return result.documents[0] ?? null;
      } finally {
        batches.done(batchId);
      }
    },
    async savePage(address, folderId, added) {
      // A found source's copy is the text the User asked for, not how its page looks.
      const result = await webPages.save({ address, keepLook: false }, added);
      if (result.outcome === "failed") return null;
      if (!result.existing && folderId !== null) library.assign(result.document.id, folderId);
      return { document: documents.get(result.document.id), existing: result.existing };
    },
    document: (id) => documents.get(id),
    signal: lifetime.signal,
    reportError: (error) => console.error(error),
  });
  // A provider is asked only once the User searches it, as Look up's services are: the Privacy
  // page lists each one the User has decided on, to revoke.
  consent.registry.register({
    id: "find-sources",
    sends: FIND_SOURCES_SENDS,
    sendsTo: (serviceId) => sources.sendsTo(serviceId),
    services: async () => [],
  });
  sources.dropPurged().catch((error: unknown) => console.error(error));
  /** The User's Documents searched as an Answer searches them: the search Tool, reranked as the User chose unless `rerank` is false. */
  const timedRerank = (reranker: Reranker | undefined): Reranker | undefined =>
    reranker &&
    ((query, candidates, signal, background) =>
      timings.local(
        "rerank",
        rerank.usesBuiltIn() ? BUILT_IN_RERANKING_MODEL.name : "rerank service",
        () => reranker(query, candidates, signal, background),
        () => candidates.length,
      ));
  const searchDocuments = (
    query: string,
    documentIds: readonly string[] | null,
    signal?: AbortSignal,
    { rerank: reranking = true, parameters, background }: AnswerSearchOptions = {},
  ) => {
    const options = {
      signal,
      rerank: reranking ? timedRerank(adapters.reranker ?? rerank.active()) : undefined,
      documentIds: documentIds ?? undefined,
      ...(parameters && { parameters }),
      ...(background === true && { background }),
    };
    const tuning = adapters.answerSearch;
    return tuning
      ? tunedSearch(tuning, query, options, (tuned) => documents.searchTool(query, tuned))
      : documents.searchTool(query, options);
  };
  // The fingerprints of the files IncarnaMind writes (#80).
  const ownFiles = createOwnFiles(db, now);
  const folderOfNote = (mindId: string | null): string | null => {
    if (mindId === null) return null;
    // A file's check reads from the file's own Folder (#4170).
    if (fileCheckIdOf(mindId) !== null) return checkTargets.folderOf(mindId);
    return mindExists(mindId) ? minds.get(mindId).folderId : null;
  };
  /** The Folder of a Question's place, as the web tools take it; null once the place is deleted. */
  const folderOfPlace = (place: AnswerPlace): string | null => {
    try {
      if (place.mindId !== null) return minds.get(place.mindId).folderId;
      return place.conversationId ? conversations.get(place.conversationId).folderId : null;
    } catch (error) {
      // Deleted while the Answer was written: the page stays in no Folder.
      if (error instanceof NotFoundError) return null;
      throw error;
    }
  };
  /** A Note and a conversation as the API takes them: an id or null each, neither left out. */
  const parseTurnPlace = (input: unknown): TurnPlace => {
    const idOf = (value: unknown) => {
      if (value === null) return null;
      if (typeof value === "string" && value !== "") return value;
      throw new InvalidInputError({ key: "error.turnPlace" });
    };
    const place = isRecord(input) ? input : {};
    return { mindId: idOf(place.mindId), conversationId: idOf(place.conversationId) };
  };
  /**
   * "Every Document" for a search with no Search scope: the examples' until the User has a
   * Document of their own, and from then on theirs and the examples `mindId` cites (#1942, #3083).
   * Null: all of them, as an example's own Note always searches. `focusOnly`: `mindId` is only the
   * Note in focus of a Question asked in the assistant, so an example's is not the User's work and
   * adds none of the examples (#3487).
   */
  const unscopedDocuments = (mindId: string | null, focusOnly = false): string[] | null => {
    const made = examples.made();
    const exampleNote = mindId !== null && made.mindIds.includes(mindId);
    if (made.documentIds.length === 0) return null;
    const left = new Set(made.documentIds);
    // The examples are the User's Library until a Document of their own exists (#1942), a
    // meeting's Transcript among them: a first meeting's Note searches its own words only.
    const own = documents.ids({}).filter((id) => !left.has(id));
    // An example Note searches the User's own Documents and its own example's Documents, never
    // another example's (#3819), so lending that one example keeps Check within reach.
    if (exampleNote && !focusOnly) {
      return [...new Set([...own, ...(examples.documentsOf(mindId) ?? [])])];
    }
    if (own.length === 0) return null;
    if (mindId === null || exampleNote || fileCheckIdOf(mindId) !== null) return own;
    // A Note the User wrote against an example is their own work, so what it cites stays in its
    // reach, for its checks, Answers and assistant alike (#3083).
    const cited: CitedUnits[] = [];
    content.peek(mindId, (blocks) => addCitedUnits(blocks, left, cited));
    return [...new Set([...own, ...cited.map((each) => each.documentId)])];
  };
  const wall = createWorkWall({
    library: () => library,
    documents,
    linkedFolders: folders,
    ownFiles,
    folderOfNote,
    folderOfTurn: ({ mindId, conversationId }) => {
      if (mindId !== null) return minds.get(mindId).folderId;
      return conversationId === null ? null : conversations.get(conversationId).folderId;
    },
    unscopedDocuments,
    readableNote: (mindId) => readableMindName(mindId) !== null,
  });
  const {
    constrainedScope,
    resolveScope,
    folderIdsInScope,
    walledFolderId,
    walledDocument,
    walledDocuments,
    deletedWall,
    walledFolderName,
    hasWallOutside,
    turnWall,
    walledFolder,
    mayRecheckIn,
    mayRecheckFrom,
    filedWithin,
    mayFileWithin,
    fileWithin,
    filedInWall,
    scopeDocuments,
    documentsToSearch,
    searchedScope,
  } = wall;
  /** A search's place from input; null when it has none. */
  const parsePassagePlace = (input: unknown): PassageSearchPlace | null => {
    if (input === undefined || input === null) return null;
    const invalid = () => new InvalidInputError({ key: "error.search.place" });
    if (!isRecord(input)) throw invalid();
    if (input.kind === "turn") return { kind: "turn", ...parseTurnPlace(input) };
    if (input.kind !== "asked") throw invalid();
    let askedFrom: { mindId: string | null; deleted?: boolean } | null = null;
    if (input.askedFrom !== undefined && input.askedFrom !== null) {
      if (!isRecord(input.askedFrom)) throw invalid();
      const { mindId, deleted } = input.askedFrom;
      if (mindId !== null && (typeof mindId !== "string" || mindId === "")) throw invalid();
      if (deleted !== undefined && typeof deleted !== "boolean") throw invalid();
      askedFrom = { mindId, ...(deleted !== undefined && { deleted }) };
    }
    const { folderAskedIn } = input;
    if (folderAskedIn !== undefined && typeof folderAskedIn !== "string") throw invalid();
    return {
      kind: "asked",
      askedFrom,
      ...(folderAskedIn !== undefined && { folderAskedIn }),
    };
  };
  // A scope's Folder is a Library Folder, or one of a Linked folder's (the "@" picker offers both).
  const scopeItemName = (kind: ScopeKind, id: string): string | null =>
    kind === "folder"
      ? ([...library.folders(), ...folders.list()].find((folder) => folder.id === id)?.name ?? null)
      : kind === "tag"
        ? (tags.list().find((tag) => tag.id === id)?.name ?? null)
        : (documents.getMany([id])[0]?.name ?? null);
  // A Folder of the Library holds no file that isn't a Document, so it names the folders on disk
  // its Documents are in: a Linked folder filed into it whole names the Linked folder.
  const foldersOnDisk = (folderIds: readonly string[]) => {
    const all = folders.list();
    const named = all.filter((folder) => folderIds.includes(folder.id));
    const filed = new Set(
      folderIds
        .filter((id) => !named.some((folder) => folder.id === id))
        .flatMap((id) => documents.getMany(library.treeDocumentIds(id)))
        .map((document) => document.folderId),
    );
    return [...named, ...all.filter((folder) => filed.has(folder.id))];
  };
  const unreadIn = (wanted: SearchScope | null): UnreadFile[] => {
    const inScope = scopeDocuments(wanted);
    const unread = documents.unreadFiles(inScope ?? undefined);
    // Files in a format not read belong to folders on disk only: a Tag or a Document can't name
    // them. A folder holds those in it and under it, even where no Document is.
    const named = wanted ? foldersOnDisk(wanted.folderIds) : null;
    const files = documents.linkedFolders
      .unsupportedFiles()
      .filter(
        (file) =>
          named === null ||
          named.some(
            (folder) =>
              folder.linkedFolderId === file.linkedFolderId &&
              (folder.relativePath === "" ||
                file.relativeFolder === folder.relativePath ||
                file.relativeFolder.startsWith(`${folder.relativePath}/`)),
          ),
      )
      .map(
        (file): UnreadFile => ({
          id: file.path,
          name: file.name,
          reason: "format",
          extension: file.extension,
          documentId: null,
          pages: [],
        }),
      );
    // By name, the same in every interface language: the order they were added in can tie.
    return [...unread, ...files].sort(
      (a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.id.localeCompare(b.id),
    );
  };
  // What checks and comparison tables search (#80): as Answers do, without IncarnaMind's own
  // files and the document being checked. Answers themselves search everything, as before.
  const evidence = createEvidence({
    db,
    textCopies: documents.textCopies,
    textFingerprinted: () => documents.fillTextFingerprints(),
    readImported: (sha256) => {
      const kept = wordImports.keptFile(sha256);
      return kept === null ? null : documents.readFileText(kept, "docx");
    },
    log: adapters.log ?? silentLogger,
    leaveOutOwnFiles: () => settings.get().user.leaveOutOwnFiles,
    search: (query, { checkRank, ...options }) =>
      (checkRank ? documents.searchCheckPassages : documents.searchTool)(query, {
        ...options,
        rerank: options.rerank ?? timedRerank(adapters.reranker ?? rerank.active()),
      }),
    best: (query, limit, documentIds) => documents.bestCheckPassages(query, limit, documentIds),
  });

  // Web search through the Answer's model's provider (#128): asked for once per provider, as
  // Find sources' are, so the Privacy page lists each one the User has decided on.
  consent.registry.register({
    id: "web-search",
    sends: WEB_SEARCH_SENDS,
    services: async () => [],
  });
  const webSearch = createWebSearch({
    enabled: () => settings.get().user.webSearch && !embedding.localOnly(),
    readiness: (model) => chat.readiness(model),
    prepare: (model) => chat.prepareModel(model, "web-search", "off"),
    // A page an Answer saves is never loaded whole: that is for the User to ask for, page by page.
    savePage: (address, fetch, reuse, added) =>
      webPages.save({ address, keepLook: false }, added, fetch, "search", reuse),
    folderOf: (place) => folderOfPlace(place),
    wall,
    document: (id) => documents.get(id),
    onStatus: (listener) => events.on("document.status", listener),
    ...(adapters.web && { fetch: adapters.web }),
  });

  const answerEngine =
    adapters.answerEngine ?? createAiSdkAnswerEngine({ runEngine: adapters.runEngine });
  // The assistant's commands go through the core's own interface, as the window's clicks do (#1110).
  let api: Core | null = null;
  const commandSteps = createCommandSteps();
  const commandsHost: CommandsHost = {
    get core() {
      if (!api) throw new Error("The core isn't ready for commands yet.");
      return api;
    },
    organizeAtOnce: (ids, signal, wall, permit, runId) => {
      const allowed = new Set(
        library
          .folders()
          .filter((folder) => filedWithin(wall, folder.id)?.folderId === folder.id)
          .map((folder) => folder.id),
      );
      // Inside a wall it proposes only the wall's own Folders, never one proposed by name (#1934).
      return library.organizeAtOnce(ids, signal, allowed, permit, {
        origin: "assistant",
        runId,
        newFolders: wall === null,
      });
    },
    organizeByPlan: async (ids, signal, permit, runId) => {
      const outside = new Set(
        library
          .folders()
          .filter((folder) => filedWithin(null, folder.id)?.folderId === folder.id)
          .map((folder) => folder.id),
      );
      try {
        return await libraryOrganizer.organize(
          { documentIds: [...ids] },
          { run: { origin: "assistant", runId }, permit, signal, folders: outside },
        );
      } catch (error) {
        // A model that can't name Folders still sorts into those there are, one Document at a time.
        const cantPlan =
          error instanceof InvalidInputError && error.wording?.key === "error.library.cantPropose";
        if (cantPlan && outside.size > 0) return null;
        throw error;
      }
    },
    taggingOn: (id) => library.taggingOn(id),
    tagByRun: (ids, signal, runId) =>
      libraryOrganizer.tag(
        { documentIds: [...ids] },
        { run: { origin: "assistant", runId }, signal },
      ),
    proposeFolder: (name, about) =>
      organizeReview.proposeFolders([{ name, description: about }])[0] ?? null,
    withdrawOrganizeRun: (runId, folderIds) => organizeReview.withdraw(runId, folderIds),
    allowCloudRead: (service) => allowOrganizeRead(service),
    offeredOrganizeModel: async () => {
      const offered = await organizeOffer();
      return offered && { classifier: offered, route: routeOf(offered) };
    },
    keepOrganizeModel: (classifier) => keepOrganizeModel(classifier),
    localOnly: () => embedding.localOnly(),
    lendOrganizeModel: (classifier) => library.lendOrganizeModel(classifier),
    allows: async (input, touches, mindId, wallOverride) => {
      const wallId = wallOverride === undefined ? walledFolder(mindId) : wallOverride;
      const refuse = () => {
        throw new InvalidInputError({ key: "error.folder.wall" });
      };
      // Default deny: an id that is one of the kinds the command declares must be on the turn's
      // side of the wall. One that is none of them names nothing to reach, and the command itself
      // says it isn't found.
      const deleted = touches.includes("deleted") ? await commandsHost.core.listDeleted() : [];
      const wallOf = (id: string): string | null | undefined => {
        for (const kind of touches) {
          if (kind === "mind" && mindExists(id)) return walledFolder(id);
          if (kind === "document" && documents.getMany([id]).length > 0) {
            return walledDocument(id);
          }
          if (kind === "folder" && library.folders().some((folder) => folder.id === id)) {
            return walledFolderId(id);
          }
          if (kind === "tag" && tags.list().some((tag) => tag.id === id)) return null;
          const item = kind === "deleted" ? deleted.find((each) => each.id === id) : undefined;
          if (item) return deletedWall(item);
        }
        return undefined;
      };
      for (const id of input.ids) {
        const wall = wallOf(id);
        if (wall !== undefined && wall !== wallId) refuse();
      }
      // With no ids it sorts every Document in no Folder: outside work, never a walled turn's.
      if (input.command === "documents.organize" && input.ids.length === 0 && wallId !== null) {
        refuse();
      }
      // A move files what it moves, so it goes where `filedWithin` would file it or not at all: a
      // walled turn's only into its wall, never into a Folder the move makes (#1934).
      if (input.command === "document.moveTo" || input.command === "mind.moveTo") {
        const target =
          library.folders().find((folder) => same(folder.name, input.folder ?? ""))?.id ?? null;
        if (filedWithin(wallId, target)?.folderId !== target) {
          throw new InvalidInputError({ key: "error.folder.wallMove" });
        }
      }
    },
    outputFolder: async () => outputs.settings().location,
    window: (request, signal, ended) => windowCommands.run(request, signal, ended),
    exportMind: async (mindId, format, folder, approved, marking, approvedFiles) => {
      const options = optionsFor(format, settings.get().user.exportOptions);
      let written = options;
      let settled: MarkingSettled | null = null;
      let oneOff: MarkAiTextChoice | null = null;
      if (format === "docx") {
        const saved = settings.get().user.exportOptions.docx.markAiText;
        const choice = marking.named ?? saved ?? "mark";
        written = { ...options, markAiText: choice === "mark" };
        // A marking the request names settles its own file only, whatever the saved choice says.
        oneOff = marking.named;
        settled = {
          choice,
          how: oneOff !== null ? "this-file" : saved === null ? "default" : "earlier",
        };
      }
      const exported = await mindExports.export(mindId, written);
      // The window's Saved line lists what a Word file couldn't keep (#105); the assistant has no
      // such line, so it sends the User there.
      if (exported.word && exported.word.notKept.length > 0) {
        throw new InvalidInputError({ key: "error.commands.wordLoses" });
      }
      // The name this folder gives the file now, as the card worked it out, must be the one the
      // User allowed; a Note renamed or a name taken since asks again (#2514).
      if (
        approvedFiles &&
        (folder === null ||
          (await freeFileName(folder, exported.fileName)) !== approvedFiles.fileName)
      )
        throw new ExportChangedError();
      const file = await outputs.save({
        name: approvedFiles?.fileName ?? exported.fileName,
        data: exported.data,
        ownFile: ownFileOf(written),
        fromFolder: folderOfNote(mindId),
        ...(folder !== null && { folder, approved }),
        ...(approvedFiles !== undefined && { exact: true }),
      });
      try {
        await saveExportFiles(
          exported.files,
          folder ?? file.folder,
          typeof mindId === "string" ? mindId : null,
          approvedFiles?.pictures,
        );
      } catch (error) {
        // A file that would link pictures none can see is taken back: the export didn't happen.
        await outputs.remove(file.path, fingerprintOf(exported.data)).catch(() => undefined);
        throw error;
      }
      await rememberExportChoices(
        exported,
        oneOff,
        format === "docx" ? written.markAiText === true : null,
      );
      recordExport(written);
      return { file, marking: settled };
    },
  };

  const askedChanges = createAskedChanges(content, {
    now,
    requireMind: (mindId) => writableMind(mindId).id,
    recordAiUse: (inputs) => recordAllAiUse(inputs),
    checkpoint: (mindId, requests) => checkpoints.saveBeforeAccept(mindId, requests),
    afterApply: (mindId, turnId) =>
      refreshNoteOutput(db, mindId, turnId, content.storedState(mindId), now(), aiOutputs.notify),
    reportError: (mindId, error) =>
      console.error(`AI use recording failed for Mind ${mindId}:`, error),
  });
  /**
   * Call help's models their provider refused, by provider and model (#2526), until the provider
   * is saved again, so each press doesn't wait on the refusal first.
   */
  const refusedHelp = new Set<string>();
  const helpKey = ({ providerId, modelId }: ChatModelChoice) => `${providerId}\n${modelId}`;
  /**
   * The quick model call help may be set to answer on under `answers`, where the list beside the
   * catalog offers one for its provider (#2526); null where none is, or the provider refused it.
   */
  const offeredHelp = (answers: ChatModelChoice | null): ChatModelChoice | null => {
    const fastest = chat.fastestHelpModel(answers);
    if (
      !answers ||
      !fastest ||
      (fastest.providerId === answers.providerId &&
        withoutDateSuffix(fastest.modelId) === withoutDateSuffix(answers.modelId)) ||
      refusedHelp.has(helpKey(fastest))
    ) {
      return null;
    }
    const asked = chat.describeModel(answers);
    const quick = chat.describeModel(fastest);
    return asked &&
      quick &&
      offersQuickHelp(
        { catalogId: asked.catalogId, modelId: answers.modelId },
        { catalogId: quick.catalogId, modelId: fastest.modelId },
      )
      ? fastest
      : null;
  };
  // An Answer marks its provider while it is written, and a write's check waits behind it (#2830).
  const repliesOut = createRepliesOut();
  const capLeft = () => {
    const { cap, spentTowardCap, setAsideTowardCap } = meter.summary();
    if (!cap) return null;
    const used = (spentTowardCap?.amount ?? 0) + (setAsideTowardCap?.amount ?? 0);
    return { currency: cap.currency, amount: cap.amount - used };
  };
  const answers = createAnswers({
    content,
    changes,
    events,
    repliesOut,
    timers: paceTimers,
    waiting: (id, until) =>
      events.emit("rateLimit.waiting", {
        id,
        resumesAt: until === null ? null : new Date(until).toISOString(),
      }),
    engine: answerEngine,
    ...(adapters.analysisRuntime && { analysisRuntime: adapters.analysisRuntime }),
    ...(codeRunner && {
      code: {
        runner: codeRunner,
        file: async (documentId: string) => ({
          path: await documents.filePath(documentId),
          readHiddenSheets: documents.get(documentId).readHiddenSheets,
        }),
      },
    }),
    requireMind: (mindId) => writableMind(mindId).id,
    mindExists,
    readableMindName,
    liveTranscript: (mindId, question) => liveTranscriptOf(mindId, question),
    noteCall: (mindId) => noteCallOf(mindId),
    meetingHelp: (mindId, question) => meetingHelpOf(mindId, question),
    otherCallTranscripts: (mindId) => otherCallTranscripts(db, mindId),
    helpFormJudged: () => adapters.helpFormJudged?.() ?? false,
    quotesAsGiven: () => adapters.quotesAsGiven?.() ?? false,
    callsUnmarked: () => adapters.callsUnmarked?.() ?? false,
    providerExists: (providerId) => chat.exists(providerId),
    checkAnswer: (input) => checks.checkAnswer(input),
    estimateAnswerCheck: (input) => checks.estimateAnswerCheck(input),
    defaultModel: () => settings.get().user.chatModel,
    readsImages: (choice) => chat.readsImages(choice),
    readiness: async (choice) => chat.readiness(await chat.answeringModel(choice)),
    prepareModel: (choice, thinking, options) =>
      chat.prepareModel(choice, "chat", thinking, options),
    // A Meeting's notes read up to FILL_PARTS_AT_ONCE parts at once and each sets its whole reply
    // aside: under a cap that can't hold them the notes keep the room every call has, where a
    // wider one would be refused. The prompt is counted as long as the reply, far above a part's.
    capHolds(choice, outputTokens) {
      const left = capLeft();
      const metered = left && chat.metered(choice);
      if (!left || !metered) return true;
      const reply = { inputTokens: outputTokens, outputTokens };
      const estimate = meter.estimateRead(metered, {
        likely: [reply],
        most: Array.from({ length: FILL_PARTS_AT_ONCE }, () => reply),
      });
      const most = estimate.billing === "per-token" ? (estimate.upTo?.cost ?? null) : null;
      return !most || inCurrency(most.amount, most.currency, left.currency) <= left.amount;
    },
    helpModel(answers) {
      if (settings.get().user.callHelpModel !== "fastest") return null;
      return offeredHelp(answers);
    },
    helpModelGaveWay(model, answers, error, why) {
      const { kind, status } = classifyProviderError(error);
      (adapters.log ?? silentLogger).warn("callHelp.modelGaveWay", {
        model: model.modelId,
        answeredOn: answers.modelId,
        why,
        kind,
        status,
      });
    },
    helpModelRefused: (model) => void refusedHelp.add(helpKey(model)),
    writesThenCites: ({ provider, modelId }, flow) =>
      writesThenCites({ catalogId: provider.catalogId, modelId }, flow, adapters.answerPaths),
    retrievesFirst: ({ provider, modelId }, flow) =>
      retrievesFirst({ catalogId: provider.catalogId, modelId }, flow, adapters.answerPaths),
    // The ChatGPT plan has no catalog entry of its own: it serves OpenAI's models through the same API.
    answersInOneReply: ({ provider, modelId }, flow) =>
      answersInOneReply(
        { catalogId: provider.kind === "chatgpt" ? "openai" : provider.catalogId, modelId },
        flow,
        adapters.answerPaths,
      ),
    async prepareQuickModel(answers, prepared, own = false, preparation) {
      const quick = own ? null : chat.quickTasksModel(answers);
      // An Answer on this computer keeps its small calls there too.
      const stayHere =
        !quick ||
        (prepared.provider.service === null && chat.describeModel(quick)?.service !== null);
      // Even the Answers model is prepared again: as the Answer's it thinks, and that fills a small call.
      return (await chat.prepareModel(stayHere ? answers : quick, "chat", "off", preparation))
        .model;
    },
    documents: {
      searchableCount: (documentIds) => documents.searchableCount(documentIds ?? undefined),
      // The Library's count is what its page shows: the examples until the User has a Document of
      // their own, and theirs alone from then on (#1942); a meeting is a Note, its Transcript no
      // Document of the page's (#2528).
      libraryCount: () => {
        const example = new Set(examples.made().documentIds);
        const all = documents.ids({ listed: true });
        const own = all.filter((id) => !example.has(id));
        return own.length > 0 ? own.length : all.length;
      },
      names: () => documents.names(),
      searchableNames: (documentIds, limit) =>
        documents.searchableNames(documentIds ?? undefined, limit),
      searchableBySize: (documentIds) => documents.searchableBySize(documentIds ?? undefined),
      searchableHasSheets: (documentIds, workbooksOnly) =>
        documents.searchableHasSheets(documentIds ?? undefined, workbooksOnly),
      searchableHasTables: (documentIds) => documents.searchableHasTables(documentIds ?? undefined),
      passage: (passageId) => documents.passage(passageId),
      passagesBetween: (documentId, from, to) => documents.passagesBetween(documentId, from, to),
      passagesCovering: (documentId, from, to, overlapping) =>
        documents.passagesCovering(documentId, from, to, overlapping),
      recheckWhereSelected: (quote) => recheckWhereSelected(documents, quote),
      searchableLanguages: (documentIds) => documents.searchableLanguages(documentIds ?? undefined),
      unread: (documentIds) => documents.unreadFiles(documentIds ?? undefined),
      reading: (documentIds) => documents.readingNames(documentIds ?? undefined),
      search: searchDocuments,
      highlightText: (documentIds, query) => {
        const wanted = documentIds === null ? null : new Set(documentIds);
        const matches = annotations
          .search(query, 8)
          .filter((match) => wanted === null || wanted.has(match.documentId));
        if (matches.length === 0) return "";
        const lines = matches.map((match) => {
          const where = match.location
            ? formatLocation(
                match.location,
                (key: MessageKey, params?: MessageParams) => translate("en", key, params),
                {
                  speakers:
                    match.location.kind === "time" ? documents.speakersOf(match.documentId) : null,
                },
              )
            : "";
          const note = match.note === null ? "" : ` — the User's note: ${match.note}`;
          return `- ${match.documentName}${where ? `, ${where}` : ""}: “${match.excerpt}”${note}`;
        });
        return `The User's own highlights and notes on these words, already checked against the Documents:\n${lines.join("\n")}`;
      },
      webAddress: (documentId) => documents.getMany([documentId])[0]?.web?.address ?? null,
      citationSource: (passageId) => documents.citationSource(passageId),
      pageTexts: (documentId, contentHash, from, to) =>
        documents.pageTexts(documentId, contentHash, from, to),
      wholeFile: (source, signal) =>
        documents.readWholeTable(source.documentId, source.contentHash, signal),
      unreadParts: (documentId) => {
        const doc = documents.getMany([documentId])[0];
        return doc ? { parts: doc.unreadParts, unknown: doc.unreadPartsUnknown } : null;
      },
      documentDate: (documentId) => documents.documentDate(documentId),
      speakers: (documentId) => documents.speakersOf(documentId),
      callOf: (documentId) => {
        const call = callOfTranscript(db, documentId);
        return (
          call && {
            note:
              minds.locate(call.mindId)?.name ||
              translate(settings.get().language, "mind.untitled"),
            startedAt: call.startedAt,
          }
        );
      },
    },
    toolProviders: [
      {
        kind: "connector",
        tools: async (signal) =>
          (await connectors.tools(signal)).filter(
            (tool) =>
              tool.provider.kind !== "connector" ||
              !approvals.turnedOff({
                kind: "tool",
                connectorId: tool.provider.id,
                tool: tool.providerTool,
              }),
          ),
      },
      { kind: "sources", tools: async (_signal, turn) => sources.tools(turn) },
    ],
    connectorsNeedingSignIn: () => connectors.needingSignIn(),
    web: webSearch,
    commands: {
      host: commandsHost,
      findable: async (mindId: string | null, wallOverride?: string | null) => {
        const { core } = commandsHost;
        const wallId = wallOverride === undefined ? walledFolder(mindId) : wallOverride;
        const [listed, mindsNow, libraryNow, tagsNow, deletedNow] = await Promise.all([
          core.listDocuments(),
          core.listMinds(),
          core.getLibrary(),
          core.listTags(),
          core.listDeleted(),
        ]);
        const allowed = wallId ? filedInWall(wallId) : resolveScope(NO_SCOPE, mindId);
        // Only what is on the turn's side of the wall can be found, named or offered (#1934).
        const shown = allowed === null ? null : new Set(allowed);
        const onSide = (wall: string | null) => wall === wallId;
        return {
          documents: shown === null ? listed : listed.filter((document) => shown.has(document.id)),
          minds: mindsNow.filter((mind) => onSide(walledFolder(mind.id))),
          library: {
            groups: libraryNow.groups.filter((group) => onSide(walledFolderId(group.id))),
            assignments: libraryNow.assignments.filter(
              (each) => shown === null || shown.has(each.documentId),
            ),
          },
          tags: wallId === null ? tagsNow : [],
          deleted: deletedNow.filter((item) => onSide(deletedWall(item))),
        };
      },
      steps: commandSteps,
    },
    // The assistant changes Minds and makes them, as Proposals (#202).
    minds: {
      list: () =>
        minds.list().flatMap((mind) =>
          isKnownKind(mind.kind)
            ? [
                {
                  id: mind.id,
                  name: mindName(mind) || translate(settings.get().language, "mind.untitled"),
                  titled: mind.title !== "",
                  folderId: mind.folderId,
                  changedAt: mind.updatedAt,
                },
              ]
            : [],
        ),
      read: (mindId, look) => content.read(mindId, look),
      edit: (mindId, change) => content.edit(mindId, change),
      text: (mindId, name, tokens, ids, applied) => {
        const section = content
          .peek(mindId, (blocks) =>
            readMind(
              blocks,
              name,
              null,
              null,
              ids,
              true,
              applied,
              missingNumberWords(settings.get().language),
            ),
          )
          .section(tokens);
        return { text: section.text, origins: section.origins };
      },
      checkpoint: (mindId) => {
        checkpoints.save(mindId, "accept");
      },
      now: () => adapters.now?.() ?? new Date(),
      create: (title, folderId, headed, model) => {
        const mind = makeMind({ title, kind: DEFAULT_MIND_KIND, folderId }, { headed, model });
        return { id: mind.id, name: mindName(mind) || title };
      },
      discard: (mindId) => {
        if (!mindExists(mindId)) return;
        const { title } = minds.get(mindId);
        if (content.read(mindId, (blocks) => holdsOnlyItsTitle(blocks, title))) removeMind(mindId);
      },
      folderName: (folderId) =>
        library.folders().find((folder) => folder.id === folderId)?.name ?? null,
      writing: (mindId, place) => events.emit("mind.writing", { mindId, place }),
      proposeInMind: (input) => edits.proposeInMind(input),
      checkWritten: (input) => checks.checkWritten(input),
      checksWritten: () => settings.get().user.checkAssistantWrites,
    },
    withdrawChanges: (changes) => {
      // Last first: a revision taken back brings back what it replaced, which an earlier call of
      // the same Answer may have written, and a Mind its first call made is empty only once the
      // calls after it are taken back.
      for (const change of [...changes].reverse()) {
        if (!mindExists(change.mindId)) continue;
        const { title } = minds.get(change.mindId);
        const emptied = content.edit(change.mindId, (blocks) => {
          resolveProposals(blocks, (ref) => ref.request === change.request, "reject");
          if (change.revised) restoreRevised(blocks, change.request);
          return holdsOnlyItsTitle(blocks, title);
        });
        if (change.created && emptied) removeMind(change.mindId);
      }
    },
    approvals: {
      decide: (call) => approvals.decide(call),
      request: (call, signal) => approvals.request(call, signal),
    },
    questions: { ask: (request, signal) => questions.ask(request, signal) },
    scripts: {
      enabled: () => settings.get().device.skillScriptsEnabled,
      timeoutSeconds: () => settings.get().device.skillScriptTimeoutSeconds,
      check: (script) => scriptRunner.check(script),
      access: (skillDir) => scriptRunner.access(skillDir),
      run: (request) => scriptRunner.run(request),
    },
    skills: {
      availability: (name) => skills.availability(name),
      openSession: (forced) => skills.openSession(forced),
    },
    // Every window hears of each message as it is added or written.
    conversations: {
      add: (input, answerModel, read, emit = true, askedIn, pressed) => {
        const added = conversations.add(input, answerModel, read, askedIn, pressed);
        if (emit) publishConversation(added.turn);
        return added;
      },
      publish: publishConversation,
      discard: (added) => conversations.discard(added),
      questionOf: (input) => conversations.questionOf(input),
      setQuestionModel: (questionId, model) => {
        const question = conversations.setQuestionModel(questionId, model);
        if (question) events.emit("conversation.message", question);
        return question;
      },
      clearScope: (questionId) => {
        const question = conversations.clearScope(questionId);
        if (question) events.emit("conversation.message", question);
        return question;
      },
      restartAnswer: (answerId, answerModel, read, emit = true, origin, pressed) => {
        const turn = conversations.restartAnswer(answerId, answerModel, read, origin, pressed);
        if (emit) {
          // An origin and the Answer it resets were written together: both changed at once.
          if (origin) events.emit("conversation.message", turn.question);
          events.emit("conversation.message", turn.answer);
        }
        return turn;
      },
      writeAnswer: (answerId, write) => {
        const answer = conversations.writeAnswer(answerId, write);
        if (answer) events.emit("conversation.message", answer);
        return answer !== null;
      },
      answer: (answerId) => conversations.answer(answerId),
      writeCitations: (answerId, text, citations, marked, uncited) => {
        const answer = conversations.writeCitations(answerId, text, citations, marked, uncited);
        if (answer) events.emit("conversation.message", answer);
        return answer !== null;
      },
      writeToolCalls: (answerId, toolCalls) => {
        const answer = conversations.writeToolCalls(answerId, toolCalls);
        if (answer) events.emit("conversation.message", answer);
        return answer !== null;
      },
    },
    wall,
    workingCopyOf: (mindId) => wordImports.importedAsOf(mindId),
    mindFolder: (mindId) => (mindExists(mindId) ? minds.get(mindId).folderId : null),
    scopeItemName,
    libraryFolders: () =>
      library.folders().map((folder) => ({
        id: folder.id,
        name: folder.name,
        keepInside: folder.keepInside,
      })),
    exampleDocuments: (mindId) => examples.documentsOf(mindId),
    unscopedDocuments,
    interfaceLanguage: () => settings.get().language,
    emptyScopeAnswer: () => translate(settings.get().language, "scope.answer.empty"),
    liveTextBehind: (lines) =>
      translate(
        settings.get().language,
        lines ? "meetings.help.textBehind.some" : "meetings.help.textBehind",
      ),
    onWritingChange: (writing) => {
      background.setAnswering(writing);
      tasks.setAnswering(writing);
    },
    reportError: (error) => console.error(error),
  });

  // Compare Documents (#98): each cell an Answer from one Document, its evidence as a check's.
  const comparisons = createComparisons({
    content,
    requireMind: (mindId) => writableMind(mindId).id,
    mindExists,
    answers,
    chat: {
      providerExists: (providerId) => chat.exists(providerId),
      readiness: (choice) => chat.readiness(choice),
      prepareModel: (choice) => chat.prepareModel(choice),
      runsLocally: (choice) => chat.metered(choice)?.billing === "free",
    },
    documents: {
      live: (ids) => documents.getMany(ids),
      searchableCount: (ids) => documents.searchableCount(ids),
    },
    evidence: (ids, mindId) => {
      const allowed =
        resolveScope({ folderIds: [], tagIds: [], documentIds: [...ids] }, mindId) ?? [];
      const permitted = ids.filter((id) => allowed.includes(id));
      return evidence.scope(mindId, permitted).documentIds ?? [...permitted];
    },
    changes,
    tasks: {
      start: (kind, mindId, input) => tasks.start(kind, mindId, input),
      unfinished: () => tasks.unfinished(),
      isLive: (taskId) => tasks.isLive(taskId),
      updateInput: (taskId, input) => tasks.updateInput(taskId, input),
      resume: (taskId) => tasks.resume(taskId),
      stop: (taskId) => tasks.stop(taskId),
    },
    emit: (event, payload) => events.emit(event, payload),
    reportError: (error) => console.error(error),
  });

  /** A Task's name, as its notification says it. */
  const taskName = (kind: string) =>
    translate(
      settings.get().language,
      kind === COMPARISON_TASK
        ? "task.kind.comparison"
        : kind === RESEARCH_TASK
          ? "task.kind.research"
          : "task.kind.other",
    );
  /** Whether a Mind is the tab shown in a group of one of these windows. */
  const mindShown = (mindId: string | null, windowIds: readonly string[]) =>
    mindId !== null &&
    windowIds.some((windowId) =>
      layouts
        .get(windowId)
        .groups.some((group) =>
          group.tabs.some(
            (tab) =>
              tab.id === group.activeTabId &&
              tab.item.kind === "mind" &&
              tab.item.mindId === mindId,
          ),
        ),
    );
  const notifyTask = ({ task, what }: TaskNotice) => {
    const notifications = adapters.notifications;
    if (!notifications || !settings.get().user.taskNotifications) return;
    const language = settings.get().language;
    const name = taskName(task.kind);
    const title = translate(
      language,
      what === "needs-you"
        ? "task.notify.needsYou"
        : task.status === "failed"
          ? "task.notify.failed"
          : "task.notify.finished",
      { task: name },
    );
    let mind = "";
    try {
      mind = task.mindId ? mindName(minds.get(task.mindId)) : "";
    } catch {
      mind = "";
    }
    const body = [mind, what === "finished" ? task.summary : null].filter(Boolean).join(" · ");
    notifications.show(
      { title, body: body || translate(language, "task.notify.body") },
      (windowIds) => mindShown(task.mindId, windowIds),
      () =>
        events.emit("task.shown", { taskId: task.id, mindId: task.mindId, blockId: task.blockId }),
    );
  };
  const research = createResearch({
    requireMind: (mindId) => writableMind(mindId).id,
    wall,
    mindExists,
    mindName: (mindId) => (mindExists(mindId) ? mindName(minds.get(mindId)) || null : null),
    folderOfMind: (mindId) => (mindExists(mindId) ? minds.get(mindId).folderId : null),
    createMind: (title, folderId, model) =>
      makeMind({ title, kind: DEFAULT_MIND_KIND, folderId }, { model }).id,
    moveMind: (mindId, folderId) => {
      if (minds.move([mindId], folderId).some((item) => item.from !== folderId)) mindsChanged();
    },
    documents: {
      webPagesSince: (ids, since) =>
        documents
          .getMany(ids)
          .filter((document) => document.kind === "web" && document.createdAt >= since)
          .map((document) => ({ id: document.id, name: document.name })),
      live: (ids) => documents.getMany(ids).map((document) => document.id),
    },
    library: {
      folderExists: (folderId) => library.folders().some((folder) => folder.id === folderId),
      folderName: (folderId) =>
        library.folders().find((folder) => folder.id === folderId)?.name ?? null,
      folderNames: () => library.folders().map((folder) => folder.name),
      createFolder: (name, description) => library.create({ name, description }).id,
      file: (documentIds, folderId) => {
        db.transaction(() => library.move(documentIds, folderId));
        library.moved([...documentIds]);
        organizeReview.filedByHand(documentIds, folderId);
      },
    },
    tags: {
      list: () => tags.list().map((tag) => ({ id: tag.id, name: tag.name })),
      create: (name, description) => {
        // Research makes this one, not the User: at 0 it waits in Manage Tags.
        const tag = tags.create({ name, description }, false);
        tagsChanged();
        return tag.id;
      },
      apply: (documentId, tagIds) => {
        if (tags.addAutomatic(documentId, tagIds)) announceTagged([documentId]);
      },
    },
    notes: {
      proposed: (mindId, request) => noteAdding.proposed(mindId, request),
      propose: (mindId, blocks, request, made) => noteAdding.propose(mindId, blocks, request, made),
    },
    now: () => adapters.now?.() ?? new Date(),
    reportError: (error) => console.error(error),
    chat: {
      providerExists: (providerId) => chat.exists(providerId),
      readiness: (choice) => chat.readiness(choice),
      prepareModel: (choice, thinking) => chat.prepareModel(choice, "chat", thinking),
      runsLocally: (choice) => chat.metered(choice)?.billing === "free",
    },
    answers,
    tasks: {
      start: (kind, mindId, input) => tasks.start(kind, mindId, input),
      get: (taskId) => tasks.record(taskId),
      steps: (taskId) => tasks.steps(taskId),
    },
    say: (key, params) => translate(settings.get().language, key, params),
  });
  // Tasks (#126): their journal survives a force-quit; comparison tables fill as one, and Research is one.
  const taskKinds: TaskKind[] = [
    comparisons.taskKind,
    research.taskKind,
    ...(adapters.taskKinds ?? []),
  ];
  const tasks = createTasks({
    db,
    now,
    kinds: taskKinds,
    approvals: {
      decide: (call) => approvals.decide(call),
      request: (call, signal) => approvals.request(call, signal),
    },
    retention,
    cost: (taskId) => meter.taskCost(taskId),
    changed: (task) => events.emit("task.changed", task),
    notify: notifyTask,
    stepsRunning: (running) => background.setTasksRunning(running),
    reportError: (error) => console.error(error),
  });

  // Suggest as I write (#282): Passages found and quotes checked as Answers do (see ./answers/citing).
  const citing = createCiting({
    search: (query, documentIds, signal, background) =>
      searchDocuments(query, documentIds, signal, { background }),
    citationSource: (passageId) => documents.citationSource(passageId),
    pageTexts: (documentId, contentHash, from, to) =>
      documents.pageTexts(documentId, contentHash, from, to),
  });
  const suggestions = createSuggestions({
    enabled: () => settings.get().user.suggestWhileWriting,
    model: () => settings.get().user.chatModel,
    chat,
    consent,
    citing,
    requireMind: (mindId) => {
      writableMind(mindId);
    },
    wall,
    searchableCount: (documentIds) => documents.searchableCount(documentIds ?? undefined),
    speakersOf: (documentId) => documents.speakersOf(documentId),
    localOnly: () => embedding.localOnly(),
    events,
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    now: () => adapters.now?.() ?? new Date(),
    reportError: (error) => console.error(error),
  });

  const liveDocument = (id: string): Document | undefined => {
    try {
      return documents.get(id);
    } catch (error) {
      if (error instanceof NotFoundError) return undefined;
      throw error;
    }
  };
  // Citation styles (#289): formatted on their own thread, from the Documents' reference records.
  const citationStyles = createCitationStyles({
    folder: adapters.paths.citationStyles,
    document: liveDocument,
  });
  const storedNotes: NoteReader = {
    mind: (mindId) => minds.get(mindId),
    read: (mindId, look) => content.read(mindId, look),
    readSettings: (mindId, look) => content.readSettings(mindId, look),
  };
  const mindStyleAndText = (mindId: string, notes: NoteReader = storedNotes) => {
    const { folderId } = notes.mind(mindId);
    const { chineseText, cited } = notes.read(mindId, (blocks) => {
      const versions: CitedVersions = new Map();
      try {
        addCitedVersions(blocks, versions);
      } catch (error) {
        // The style is chosen from the Documents read so far; the export says what it can't write.
        console.error(`Mind ${mindId}: reading the Documents its Citations cite failed`, error);
      }
      return {
        chineseText: mindTextLanguage(blocks) === "Chinese",
        cited: [...versions.keys()],
      };
    });
    const citesWorks = cited.some((id) => isPaperOrBook(liveDocument(id)?.reference ?? null));
    const context = { language: settings.get().language, chineseText, citesWorks };
    const style: MindCitationStyle = notes.readSettings(mindId, (mindSettings) => ({
      style: citationStyleIn(mindSettings, context),
      chosen: chosenCitationStyle(mindSettings) !== null,
      folderDefault: folderId === null ? null : library.citationStyle(folderId),
    }));
    return { style, textLanguage: chineseText ? ("zh-CN" as const) : ("en" as const) };
  };
  const mindCitationStyle = (mindId: string): MindCitationStyle => mindStyleAndText(mindId).style;
  /** Sends a Document or several to Recently deleted. */
  const removeDocuments = (ids: readonly string[], at: string = now()) => {
    for (const deleted of documents.delete(ids, at)) activity.documentDeleted(deleted);
  };
  /** Documents the User may delete on their own: a Meeting's Transcript goes with its Note (#2528). */
  const deletable = (ids: readonly string[]): readonly string[] => {
    for (const id of ids) {
      if (typeof id === "string" && liveDocument(id)?.meetingMindId) {
        throw new InvalidInputError({ key: "error.transcript.withNote" });
      }
    }
    return ids;
  };

  /**
   * Sends a Mind to Recently deleted; its tabs close. `at`: Undo of a Restore deleting it again.
   * Its Meeting goes with it, stopped first as Stop stops it, and its Transcript Document (#1253).
   */
  let clearMindsFiles: ((mindIds: readonly string[]) => Promise<void>) | undefined;
  const removeMind = (mindId: unknown, at: string = now(), clearFiles = true) => {
    const recording = typeof mindId === "string" ? meetings.liveOf(mindId) : null;
    if (recording) stopMeeting(recording.id);
    const { deleted, meetingIds } = db.transaction(() => {
      const mind = minds.delete(mindId, at);
      content.remove(mind.id, at);
      const meeting = meetings.deletedWith(mind.id, at);
      removeDocuments(
        meeting.transcripts.filter((id) => liveDocument(id)),
        at,
      );
      return { deleted: mind, meetingIds: meeting.meetingIds };
    });
    for (const meetingId of meetingIds) meetingFill.halt(meetingId);
    content.removed(deleted.id, at);
    mindsChanged();
    layouts.closeDeleted();
    return clearFiles ? clearMindsFiles?.([deleted.id]) : undefined;
  };

  /** Sends a conversation to Recently deleted; what an Answer being written has is kept, before it goes. */
  const removeConversation = (conversationId: unknown, at: string = now()) => {
    answers.stopConversation(conversations.get(conversationId).id);
    conversations.delete(conversationId, at);
    conversationsChanged();
  };

  /** Sends a Folder and the Folders inside it to Recently deleted; what they held goes to Not in a Folder. */
  const removeFolder = (id: unknown, at: string = now()) => {
    const { canvasesLeft, ...deletion } = db.transaction(() => {
      const folder = library.folder(id);
      const leftMinds: Record<string, string[]> = {};
      const leftConversations: Record<string, string[]> = {};
      const leftCanvases: Record<string, string[]> = {};
      const mindIds: string[] = [];
      const conversationIds: string[] = [];
      let canvasesLeft = false;
      for (const folderId of library.subtree(folder.id)) {
        const left = minds.leaveFolder(folderId);
        const leftChats = conversations.leaveFolder(folderId);
        const leftPages = canvases.leaveFolder(folderId);
        leftMinds[folderId] = left.map((mind) => mind.id);
        leftConversations[folderId] = leftChats.map((conversation) => conversation.id);
        leftCanvases[folderId] = leftPages.map((canvas) => canvas.id);
        mindIds.push(...left.filter((item) => item.live).map((item) => item.id));
        conversationIds.push(...leftChats.filter((item) => item.live).map((item) => item.id));
        canvasesLeft ||= leftPages.some((canvas) => canvas.live);
      }
      const { assignments } = library.delete(
        folder.id,
        { minds: leftMinds, conversations: leftConversations, canvases: leftCanvases },
        at,
      );
      return { assignments, mindIds, conversationIds, canvasesLeft };
    });
    if (deletion.mindIds.length > 0) mindsChanged();
    if (deletion.conversationIds.length > 0) conversationsChanged();
    if (canvasesLeft) canvases.announce();
    return deletion;
  };

  /** Sends a Canvas to Recently deleted (#3406); its tabs close in every window, as a Mind's do. */
  const removeCanvas = (canvasId: unknown, at: string = now()) => {
    canvases.remove(typeof canvasId === "string" ? canvasId : "", at);
    layouts.closeDeleted();
  };

  /** Sends a Tag to Recently deleted. */
  const removeTag = (tagId: unknown, at: string = now()) => {
    const documentIds = tags.delete(tagId, at);
    // Tags first, so a listener filtering by the deleted Tag hears it's gone before it refreshes.
    tagsChanged();
    announceTagged(documentIds);
  };

  /**
   * Edits waiting on the User's word before a run in parts starts on a model billed per token
   * (#2348): the answer resolves the ask, and a stopped or closed edit takes it as no.
   */
  const editAsks = new Map<string, (accept: boolean) => void>();

  // Edit with AI (#93): the change comes back as Proposals; Citations it keeps are checked again.
  const edits = createEdits({
    content,
    changes,
    requireMind: (mindId) => {
      writableMind(mindId);
    },
    defaultModel: () => settings.get().user.chatModel,
    chat,
    consent,
    localOnly: () => embedding.localOnly(),
    missingNumber: () => missingNumberWords(settings.get().language),
    // An edit's kept Citations are checked again, but never one the Note may not read (#2746).
    recheck: (attributes, mindId) =>
      typeof attributes.documentId === "string" && mayRecheckIn(mindId, attributes.documentId)
        ? recheckKept(documents, attributes)
        : null,
    writing: (mindId, place, part) =>
      events.emit("mind.writing", { mindId, place, ...(part && { part }) }),
    estimate: (choice, parts) => {
      const chosen = choice ?? settings.get().user.chatModel;
      const metered = chosen ? chat.metered(chosen) : null;
      return metered ? meter.estimate(metered, parts, 0, "edit") : null;
    },
    ask: (mindId, requestId, parts, estimate, signal) =>
      new Promise<boolean>((resolve) => {
        const done = (accept: boolean) => {
          editAsks.delete(requestId);
          signal.removeEventListener("abort", stopped);
          resolve(accept);
        };
        const stopped = () => done(false);
        if (signal.aborted) {
          done(false);
          return;
        }
        signal.addEventListener("abort", stopped);
        editAsks.set(requestId, done);
        events.emit("edits.ask", { mindId, requestId, parts, estimate });
      }),
    checkpoint: (mindId) => {
      checkpoints.save(mindId, "accept");
    },
  });

  // Check against Documents (#96): check Runs that can only search and cite.
  /** The style the User chose for new Notes; null for the default, which a Note doesn't write. */
  const newNoteStyle = () => {
    const style = settings.get().user.newMindStyle;
    return sameStyle(style, DEFAULT_MIND_STYLE) ? null : style;
  };
  const startInWritingStyle = (mindId: string) => {
    const style = newNoteStyle();
    if (style === null) return;
    content.editSettings(mindId, (mindSettings) => writeMindStyle(mindSettings, style));
  };
  /** A new Mind, in the citation style last chosen for a Mind in its Folder, as its own choice (#289). */
  /**
   * With `headed`, the Mind's text starts with its title as a Heading 1 and an
   * empty line under it: a page has no title field (#908), and a Mind made with
   * its name reads as it did with one.
   */
  const makeMind = (
    input: NewMind,
    {
      headed = false,
      model = null,
      scope = null,
    }: { headed?: boolean; model?: ChatModelChoice | null; scope?: SearchScope | null } = {},
  ): Mind => {
    if (input.folderId !== null) library.folder(input.folderId);
    const mind = minds.create(input);
    if (headed) {
      content.edit(mind.id, (note) =>
        insertBlocks(
          note,
          mind.title === ""
            ? [{ type: "heading", attrs: { level: 1 } }]
            : [
                {
                  type: "heading",
                  attrs: { level: 1 },
                  content: [{ type: "text", text: mind.title }],
                },
                { type: "paragraph" },
              ],
        ),
      );
    }
    const style = input.folderId === null ? null : library.citationStyle(input.folderId);
    if (style !== null) {
      content.editSettings(mind.id, (mindSettings) => setCitationStyle(mindSettings, style));
    }
    const keepModel =
      model !== null &&
      chat.exists(model.providerId) &&
      !sameModel(model, settings.get().user.chatModel);
    const keepScope = scope !== null && hasSearchScope(scope);
    if (keepModel || keepScope) {
      content.editSettings(mind.id, (mindSettings) => {
        if (!mindSettings.doc) return;
        if (keepModel) setMindModel(mindSettings.doc, model);
        if (keepScope) setMindScope(mindSettings.doc, scope);
      });
    }
    startInWritingStyle(mind.id);
    mindsChanged();
    usageData.record({ event: "mind_created", fields: {} });
    return mind;
  };

  /** The schedules last given as changes, by token, for the next to be given as what differs. */
  const givenSchedules = new Map<string, { mindId: string; rows: FigureSchedule["rows"] }>();
  let scheduleTokens = 0;
  function figureScheduleChangeFor(mindId: string, since: unknown) {
    const schedule = readFigureSchedule(mindId);
    // A token this core didn't give, or no longer keeps, gets the whole schedule.
    const given = typeof since === "string" ? givenSchedules.get(since) : undefined;
    const token = String(++scheduleTokens);
    givenSchedules.set(token, { mindId: schedule.mindId, rows: schedule.rows });
    // A window keeps one schedule per Note it shows, so a few are enough.
    for (const old of givenSchedules.keys()) {
      if (givenSchedules.size <= 8) break;
      givenSchedules.delete(old);
    }
    return figureScheduleChange(
      schedule,
      token,
      given && typeof since === "string" && given.mindId === schedule.mindId
        ? { token: since, rows: given.rows }
        : null,
    );
  }

  const documentVersions = () =>
    new Map(documents.rows().map((document) => [document.id, document.contentHash]));

  // A walled Folder's Documents, Folders and notes are listed only for a Note inside that wall.
  const libraryListsOf = (mindId: string | null) => {
    const ownWall = walledFolder(mindId);
    const sees = (folderId: string | null) => walledFolderId(folderId) === ownWall;
    const listedRows = documents.rows({ listed: true });
    const scoped = scopeDocuments(null, mindId);
    const scopedSet = scoped === null ? null : new Set(scoped);
    const seen =
      scopedSet === null ? listedRows : listedRows.filter((row) => scopedSet.has(row.id));
    const docTags = tags.linksByDocument();
    const walls = library.folders().filter((folder) => folder.keepInside).length;
    return libraryLists({
      source:
        ownWall !== null
          ? {
              kind: "scope",
              name: library.folders().find((folder) => folder.id === ownWall)?.name ?? "",
              more: 0,
            }
          : walls > 0
            ? { kind: "left-out", folders: walls }
            : { kind: "library" },
      documents: seen.map((row) => ({ ...row, tags: docTags.get(row.id) ?? [] })),
      folders: library.folders().filter((folder) => sees(folder.id)),
      folderOf: new Map(
        library
          .snapshot()
          .assignments.flatMap(({ documentId, groupId }) =>
            groupId === null ? [] : [[documentId, groupId] as const],
          ),
      ),
      tagNames: new Map(tags.list().map((tag) => [tag.id, tag.name])),
      notes: minds
        .list()
        .filter((mind) => mind.id !== mindId && sees(mind.folderId))
        .map((mind) => ({
          name: mindName(mind) || translate(settings.get().language, "mind.untitled"),
          folderId: mind.folderId,
        })),
    });
  };
  const userLibraryVersion = (mindId: string | null) => libraryVersion(libraryListsOf(mindId));
  const versionsFor = (mindId: string | null) =>
    versionsWithLibrary(documentVersions(), () => userLibraryVersion(mindId));

  // One object for the life of the core: a total's source footing is cached by it (#2998).
  const scheduleDocuments = {
    citationSource: (passageId: string) => documents.citationSource(passageId),
    documentDate: (documentId: string) => documents.documentDate(documentId),
    pageTexts: (documentId: string, contentHash: string, from: number | null, to: number | null) =>
      documents.pageTexts(documentId, contentHash, from, to),
  };

  const { gatedAutoTitle, readFigureSchedule } = createFigureScheduleReader({
    hasWallOutside,
    mayRecheckIn,
    walledFolderName,
    documentNames: () => documents.names(),
    getMind: (id) => minds.get(id),
    readMindScope: (id) => content.readSettings(id, mindScopeIn),
    language: () => settings.get().language,
    personId: () => settings.get().user.personId,
    peekBlocks: (id, fn) => content.peek(id, fn),
    readBlocks: (id, fn) => content.read(id, fn),
    versionsFor,
    scheduleDocuments,
  });

  /**
   * The Library's lists as an outside agent may count them (#3363): its Documents, its Folders and
   * the Notes it reaches. A Document is filed under the deepest of its Folders that holds it, as
   * list_minds lists it there, and a Folder sits under another only when the agent has that one too.
   */
  const agentLibraryLists = ({
    source,
    documentIds,
    folderIds,
    mindIds,
  }: AgentReach & { source: LibrarySource }) => {
    const granted = library.folders().filter((folder) => folderIds.includes(folder.id));
    const parentOf = new Map(library.folders().map((folder) => [folder.id, folder.parentId]));
    const grantedAbove = (folderId: string | null): string | null => {
      for (let at = folderId; at !== null; at = parentOf.get(at) ?? null) {
        if (folderIds.includes(at)) return at;
      }
      return null;
    };
    const assigned = new Map(
      library
        .snapshot()
        .assignments.flatMap(({ documentId, groupId }) =>
          groupId === null ? [] : [[documentId, groupId] as const],
        ),
    );
    // A meeting is counted once, as its Note (#2528, #3384).
    const grantedIds = new Set(documentIds);
    const docTags = tags.linksByDocument();
    const listed = documents
      .rows()
      .filter((document) => grantedIds.has(document.id) && document.meetingMindId === null)
      .map((document) => ({ ...document, tags: docTags.get(document.id) ?? [] }));
    return libraryLists({
      source,
      documents: listed,
      folders: granted.map((folder) => ({ ...folder, parentId: grantedAbove(folder.parentId) })),
      folderOf: new Map(
        listed.flatMap(({ id: documentId }) => {
          const folder = grantedAbove(assigned.get(documentId) ?? null);
          return folder ? [[documentId, folder] as const] : [];
        }),
      ),
      tagNames: new Map(tags.list().map((tag) => [tag.id, tag.name])),
      notes: minds
        .list()
        .filter((mind) => mindIds.includes(mind.id))
        .map((mind) => ({
          name: mindName(mind) || translate(settings.get().language, "mind.untitled"),
          folderId:
            mind.folderId !== null && folderIds.includes(mind.folderId) ? mind.folderId : null,
        })),
    });
  };
  let replyTurns: OwnAiConversations | null = null;
  const replyContent = createReplyContent({
    turn: (turnId) => replyTurns?.turnForCheck(turnId) ?? null,
    saveCheckDoc: (turnId, bytes) => replyTurns?.saveCheckDoc(turnId, bytes),
    turnIdOf: replyTurnIdOf,
  });
  const checks = createChecks({
    repliesOut,
    onRunning: (event) => events.emit("check.running", event),
    usageEnabled: () => usageData.isSending(),
    onCheckRun: (run) =>
      usageData.record({
        event: "check_run",
        fields: checkRunFields({
          startedBy: "button",
          program: "in-app",
          outcome: run.outcome,
          durationMs: run.durationMs,
          verdicts: run.verdicts,
        }),
      }),
    replyTarget: {
      content: replyContent,
      scopeMindId: (turnId) => replyTurns?.mindIdOfTurn(turnId) ?? null,
    },
    // The call a Transcript's Passage is from, for an Answer asked in a Note that holds a call (#3005).
    callMark: (callIn, documentId) => {
      const own = callIn === null ? null : noteCallOf(callIn);
      const call = own ? callOfTranscript(db, documentId) : null;
      return call && own
        ? {
            thisCall: own.transcript === documentId,
            note:
              minds.locate(call.mindId)?.name ||
              translate(settings.get().language, "mind.untitled"),
            startedAt: call.startedAt,
          }
        : null;
    },
    closed: lifetime.signal,
    language: () => settings.get().language,
    // What a check reads of the Documents as it runs: their words, names and whether it may use
    // them. Its scope, their Folders and Tags are taken when the run starts (#2532).
    libraryState: () =>
      JSON.stringify(
        documents
          .rows()
          .map((document) => [
            document.id,
            document.name,
            document.title,
            document.contentHash,
            document.status,
            document.notCited,
            document.ownFile,
            document.readHiddenSheets,
          ]),
      ),
    content,
    fileTarget: { content: fileChecks.content },
    requireMind: (mindId) => {
      if (fileCheckIdOf(mindId) === null) writableMind(mindId);
      else if (!checkTargets.exists(mindId))
        throw new NotFoundError({ key: "error.check.notFound" });
    },
    createCheck: (documentId, contentHash) => fileChecks.create(documentId, contentHash).targetId,
    document: (documentId) => documents.get(documentId),
    onStatus: (listener) => events.on("document.status", listener),
    readText: (documentId) => documents.readText(documentId),
    readUnits: (documentId) => documents.readUnits(documentId),
    readScanned: (documentId) => documents.readScannedText(documentId),
    ...createFileShapes({
      document: (documentId) => documents.get(documentId),
      filePath: (documentId) => documents.filePath(documentId),
      pdfPassword: (documentId) => pdfPasswords.of(documentId),
      log: adapters.log ?? silentLogger,
    }),
    watch: {
      minds: () => minds.list().map((mind) => ({ id: mind.id, folderId: mind.folderId })),
      documentVersions,
      background,
      runCost: (runId) => meter.taskCost(runId),
      delayMs: adapters.contradictionWatch?.delayMs ?? AFTER_NEW_VERSION_MS,
      log: adapters.log ?? silentLogger,
    },
    claimTimeLimitMs: adapters.contradictionWatch?.claimTimeLimitMs ?? CLAIM_TIME_LIMIT_MS,
    timers: paceTimers,
    ...(adapters.contradictionWatch?.sortTimeLimit && {
      sortTimeLimit: adapters.contradictionWatch.sortTimeLimit,
    }),
    mindFolder: (mindId) =>
      fileCheckIdOf(mindId) === null ? minds.get(mindId).folderId : folderOfNote(mindId),
    mindTitle: checkTargets.title,
    walledFolder,
    walledDocument,
    walledFolderName,
    searchedScope,
    originalOf: (mindId) =>
      checkTargets.originalOf(mindId, wordImports.originalOf(mindId), minds.duplicatedFrom(mindId)),
    defaultModel: () => settings.get().user.chatModel,
    modelInUse: (own) => chat.modelInUse(own),
    recordAiUse: (inputs) => recordAllAiUse(inputs),
    chat,
    ...(adapters.checkPaths && { checkPaths: adapters.checkPaths }),
    consent,
    localOnly: () => embedding.localOnly(),
    resolveScope,
    scopeDocuments,
    unread: unreadIn,
    evidence,
    ...(adapters.analysisRuntime && { analysisRuntime: adapters.analysisRuntime }),
    libraryLists: libraryListsOf,
    documents: {
      searchableCount: (documentIds) => documents.searchableCount(documentIds ?? undefined),
      unsearchable: (documentIds) => documents.unsearchable(documentIds ?? undefined),
      searchableBySize: (documentIds) => documents.searchableBySize(documentIds ?? undefined),
      searchableHasSheets: (documentIds) => documents.searchableHasSheets(documentIds ?? undefined),
      passagesBetween: (documentId, from, to) => documents.passagesBetween(documentId, from, to),
      joinedAfter: (documentIds, since, folderId) =>
        documents.searchableJoinedAfter(documentIds ?? undefined, since, folderId),
      names: () => documents.names(),
      stillReading: () => documents.stillReadingIds(),
      live: (documentIds) => documents.getMany(documentIds),
      passages: (documentId) => documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER),
      batesHolders: (prefix, identifier) => documents.batesHolders(prefix, identifier),
      searchableLanguages: (documentIds) => documents.searchableLanguages(documentIds ?? undefined),
      savedBySearch: (documentId) => documents.getMany([documentId])[0]?.web?.origin === "search",
      getMany: (documentIds) => documents.getMany(documentIds),
      unreadPartial: (documentIds) => documents.unreadPartial(documentIds),
      citationSource: (passageId) => documents.citationSource(passageId),
      pageTexts: (documentId, contentHash, from, to) =>
        documents.pageTexts(documentId, contentHash, from, to),
      wholeFile: (source, signal) =>
        documents.readWholeTable(source.documentId, source.contentHash, signal),
      unreadParts: (documentId) => {
        const doc = documents.getMany([documentId])[0];
        return doc ? { parts: doc.unreadParts, unknown: doc.unreadPartsUnknown } : null;
      },
      documentDate: (documentId) => documents.documentDate(documentId),
      speakers: (documentId) => documents.speakersOf(documentId),
      othersHoldTerms: (text, except, documentIds, leftOut) =>
        documents.othersHoldTerms(text, except, documentIds, leftOut),
    },
    engine: answerEngine,
    ownAiCheckSentences: (input) =>
      dispatchNarrowOwnAiCheck(input, ownAiChecks, acpNarrowChecks, (id) => agents.askable(id)),
    ownAiCheckRunning: (mindId) =>
      ownAiChecks.isRunning(mindId) || (acpNarrowChecks?.isRunning(mindId) ?? false),
    retention,
    recheckCitation: (citation) => recheckCitation(documents, citation),
    estimateRead(model, read) {
      const metered = chat.metered(model ?? undefined);
      return metered && meter.estimateRead(metered, read);
    },
    readSpent: (requestId, currency) => meter.runSpent(requestId, currency),
    capLeft,
    checkingEarly: (event) => events.emit("mindCheck.early", event),
    decision: (service) => decisionChoice.reader(service),
    writtenProgress: (event) => events.emit("writtenCheck.progress", event),
    waiting: (id, until) =>
      events.emit("rateLimit.waiting", {
        id,
        resumesAt: until === null ? null : new Date(until).toISOString(),
      }),
    now: () => adapters.now?.() ?? new Date(),
  });
  retainCheckEvidence = (mindId) => {
    try {
      if (
        content.isLoaded(mindId) &&
        content.read(mindId, (blocks) => blocks.doc !== null && hasPendingMindChanges(blocks.doc))
      )
        return;
      checks.retainEvidence(mindId);
    } catch (error) {
      // Runs inside mindContent's save transaction; bad check-mark evidence must never fail a save.
      (adapters.log ?? silentLogger).warn("checks.retainEvidence.failed", {
        mindId,
        error: error instanceof Error ? error.name : String(error),
      });
    }
  };

  /** What an earlier run, or a check that threw, left as if something still worked on it. */
  const settleUnfinished = (mindId: string) => {
    answers.settleOrphans(mindId);
    checks.settleStale(mindId);
  };

  const windows = createWindowPresence(
    [
      {
        calls: ["askInConversation", "regenerateConversationAnswer"],
        gone: (clientId) => windowCommands.forget(clientId),
        reloaded: (clientId) => windowCommands.forget(clientId),
      },
      {
        calls: ["holdMindCheck"],
        gone: (clientId) => checks.forgetCheckWindow(clientId),
        reloaded: (clientId) => checks.forgetCheckWindow(clientId),
      },
      // A reloaded page keeps its id and its Notes open, so a column change still waits for it.
      { calls: ["watchComparisonMind"], gone: (clientId) => comparisons.forgetWindow(clientId) },
      // A reloaded page shows no editor open, so its held messages wait for none (#3765), and has
      // forgotten the requests it asked, whose changes it would apply once they end (#3901).
      {
        calls: ["editHeldInNote", "askInNote"],
        gone: (clientId) => ownAiConversations.windowGone(clientId),
        reloaded: (clientId) => ownAiConversations.windowGone(clientId),
      },
    ],
    (error) => console.error("A window that went still holds something:", error),
  );

  /**
   * A Citation checked again in the Note or conversation it is shown in: one whose Document is
   * kept inside a walled Folder that place is outside isn't read from there, so the check it was
   * made with stands, as for a Citation made before the wall (#1934, #2782).
   */
  const recheckIn = (input: RecheckCitationInput): RecheckResult => {
    const place = { mindId: input.mindId, conversationId: input.conversationId ?? null };
    if (mayRecheckFrom(place, input.documentId)) return recheckCitation(documents, input);
    return { keptInside: walledFolderName(input.documentId) ?? "" };
  };
  const lookElsewhere = sharedQuoteLooks(documents);
  // "Add to note" into a Mind that isn't open (#201), with its Citations checked where they land.
  const noteAdding = createNoteAdding({
    content,
    requireMind: (mindId) => writableMind(mindId).id,
    recheck: recheckIn,
    askedScope: ({ from }, mindId) => {
      const asked =
        from.artifactKind === "conversation"
          ? conversations.askedScope(from.artifactId, from.anchor.messageId)
          : null;
      // A Note outside a wall never takes a walled Folder or Document into its scope (#1934).
      if (asked === null || walledFolder(mindId) !== null) return asked;
      const walled = new Set(walledDocuments());
      return {
        ...asked,
        folderIds: asked.folderIds.filter((id) => walledFolderId(id) === null),
        documentIds: asked.documentIds.filter((id) => !walled.has(id)),
      };
    },
    mindFolder: (mindId) => minds.get(mindId).folderId,
    recordAiUse: (inputs) => recordAllAiUse(inputs),
    now: () => adapters.now?.() ?? new Date(),
  });

  // The AI use statement (#739): a new Mind, made from what the Mind records.
  const aiUseStatement = createAiUseStatement({
    mind: (mindId) => minds.get(mindId),
    read: (mindId, look) => content.peek(mindId, look),
    entries: (mindId) => aiUse.list(mindId),
    providers: () => chat.list(),
    documents: () => documents.names(),
    libraryVersion: userLibraryVersion,
    keptCitationTexts: () => documents.keptCitationTexts(),
    language: () => settings.get().language,
    createMind: makeMind,
    write: (mindId, blocks) => content.edit(mindId, (note) => void insertBlocks(note, blocks)),
    now,
  });

  const announcedOwnWalls = new Map<string, string>();
  const syncOwnDocumentWalls = (ids: readonly string[]) => {
    let changed = false;
    for (const id of ids) {
      const current = walledDocument(id);
      if ((announcedOwnWalls.get(id) ?? null) !== current) {
        if (current === null) announcedOwnWalls.delete(id);
        else announcedOwnWalls.set(id, current);
        changed = true;
      }
    }
    if (changed) events.emit("library.changed", null);
  };
  // A Document already indexed with the same bytes is marked at once, and every window hears of it.
  const recordOwnFile = (data: Uint8Array, kind: OwnFileKind, folderId: string | null) => {
    const marked = ownFiles.record(data, kind, folderId);
    for (const document of documents.getMany(marked)) events.emit("document.status", document);
    syncOwnDocumentWalls(marked);
  };
  const quoteAsRead = ({
    documentId,
    contentHash,
    pageFrom,
    pageTo,
    quote,
  }: Partial<CitationAttributes>): string | null => {
    if (!quote) return null;
    const fromDocument = documentId
      ? documents.readableQuote({
          documentId,
          contentHash: contentHash ?? null,
          pageFrom: pageFrom ?? null,
          pageTo: pageTo ?? null,
          quote,
        })
      : null;
    return fromDocument ?? readableQuoteText(quote);
  };
  const exportDependenciesOf = (notes: NoteReader): ExportsDependencies => ({
    mind: (mindId) => notes.mind(mindId),
    read: (mindId, look) => notes.read(mindId, look),
    liveDocuments: () => documents.list(),
    libraryVersion: userLibraryVersion,
    keptCitationTexts: () => documents.keptCitationTexts(),
    readableQuote: quoteAsRead,
    language: () => settings.get().language,
    scopeItemName,
    citationStyle: (mindId) => {
      const { style, textLanguage } = mindStyleAndText(mindId, notes);
      return { style: citationStyles.resolve(style.style, textLanguage), textLanguage };
    },
    font: (mindId) => exportedFamily(notes.readSettings(mindId, mindStyleOf).font),
    lineSpacing: (mindId) => {
      const lineSpacing = lineSpacingOf(notes.readSettings(mindId, mindStyleOf));
      return lineSpacing === "default" ? null : lineSpacing;
    },
    bibliography: (mindId) => notes.readSettings(mindId, bibliographyShown),
    exportMarks: (mindId, format) =>
      notes.readSettings(mindId, (settings) => exportMarksOf(settings, format)),
    formatCitations: (request) => citationStyles.format(request),
    citedPage: (citation) => citedPages.image(citation),
    citedUnits: ({ documentId, contentHash, pageFrom, pageTo }) => {
      if (!documentId || !contentHash) return [];
      const from = typeof pageFrom === "number" ? pageFrom : null;
      const to = from === null ? null : Math.max(from, typeof pageTo === "number" ? pageTo : from);
      return documents.pageTexts(documentId, contentHash, from, to);
    },
    recheckCitation: (citation, mindId) => {
      try {
        return recheckIn({ ...citation, mindId });
      } catch (error) {
        // Its card then says the Document changed, as the Note's does when its check can't run.
        (adapters.log ?? silentLogger).warn("export.recheckFailed", {
          documentId: citation.documentId,
          message: error instanceof Error ? error.message : String(error),
        });
        return "failed";
      }
    },
    sharePageTextOnly: (mindId) => notes.readSettings(mindId, textOnlyDocuments),
    printer: adapters.printer ?? null,
    paper: systemPaper,
    ...(adapters.pictures && { pictures: adapters.pictures }),
    wordPackage: (mindId) => notes.wordPackage?.(mindId) ?? wordImports.packageOf(mindId),
    author: () => settings.get().author,
    keptInside: (mindId, documentId) =>
      mayRecheckIn(mindId, documentId) ? null : (walledFolderName(documentId) ?? ""),
    hasWall: (mindId) => hasWallOutside(mindId),
    log: adapters.log ?? silentLogger,
    now,
  });
  const exportDependencies = exportDependenciesOf(checkTargets.exportNotes(storedNotes));
  const mindExports = createExports(exportDependencies);
  const comparisonExport = createComparisonExport(exportDependencies);
  const checkRecord = createCheckRecord({
    mind: (mindId) =>
      (typeof mindId === "string" && checkTargets.mind(mindId)) || minds.get(mindId),
    read: (mindId, look) => checkTargets.peek(mindId, look),
    providers: () => chat.list(),
    documents: () => documents.listForCheckRecord(),
    documentsFor: (refs) => documents.listForCheckRecord(refs),
    libraryVersion: userLibraryVersion,
    keptCitationTexts: () => documents.keptCitationTexts(),
    readableQuote: ({ documentId, contentHash, pageFrom, pageTo, quote }) =>
      documentId && quote
        ? documents.readableQuote({
            documentId,
            contentHash: contentHash ?? null,
            pageFrom: pageFrom ?? null,
            pageTo: pageTo ?? null,
            quote,
          })
        : null,
    scopeItemName,
    localMode: () => embedding.localOnly(),
    language: () => settings.get().language,
    printer: adapters.printer ?? null,
    paper: systemPaper,
    now,
    figures: (mindId, known) =>
      fileCheckIdOf(mindId) === null ? readFigureSchedule(mindId, known).rows : [],
    personId: () => settings.get().user.personId,
    keptInside: (mindId, documentId) =>
      mayRecheckIn(mindId, documentId) ? null : (walledFolderName(documentId) ?? ""),
    hasWall: (mindId) => hasWallOutside(mindId),
  });
  const verificationOfNote = (mindId: string) =>
    content.read(mindId, (blocks) => (blocks.doc ? verificationOf(blocks.doc) : null));
  const setNoteComments = (mindId: string, on: boolean) => {
    const verifying = content.edit(mindId, (blocks) => {
      const settings = blocks.doc?.getMap<unknown>(MIND_SETTINGS_FIELD);
      const now = settings && readVerification(settings);
      if (!settings || !now) return false;
      if (now.comments !== on) writeVerification(settings, { ...now, comments: on });
      return true;
    });
    if (!verifying) throw new InvalidInputError({ key: "error.verify.notVerifying" });
  };
  /**
   * Sent as Word or PDF (#1933): History keeps the Note as it went, with the file's name. False
   * when it couldn't, which the result line says; the file is saved all the same.
   */
  const keepSent = (
    mindId: string,
    options: ExportMindOptions,
    name: string,
    read: NonNullable<ReturnType<typeof content.storedState>>,
  ): boolean => {
    if (options.format !== "docx" && options.format !== "pdf") return true;
    try {
      checkpoints.sent(mindId, name, read);
      return true;
    } catch (error) {
      console.error(
        `export: History couldn't keep Mind ${mindId} as it was sent as ${name}`,
        error,
      );
      return false;
    }
  };
  /**
   * Keeps where Citations went and whether a Word file marks AI text, the first time an export
   * settles them, so Export options and the next file say the choice rather than the default
   * again (#1945). A request that named the marking for its own file leaves the saved choice as
   * it was.
   */
  async function rememberExportChoices(
    exported: Pick<MindExportPreview, "citationPlace">,
    named: MarkAiTextChoice | null,
    chosenMarkAiText: boolean | null,
  ): Promise<void> {
    const preferences = settings.get().user.exportOptions;
    const markAiText =
      named === null && chosenMarkAiText !== null && preferences.docx.markAiText === null
        ? chosenMarkAiText
          ? "mark"
          : "leave"
        : null;
    const citationPlace =
      exported.citationPlace !== null && preferences.citationPlace === undefined
        ? exported.citationPlace
        : null;
    if (markAiText === null && citationPlace === null) return;
    await api?.updateSettings({
      user: {
        exportOptions: {
          ...preferences,
          ...(citationPlace !== null && { citationPlace }),
          docx: { ...preferences.docx, ...(markAiText !== null && { markAiText }) },
        },
      },
    });
  }
  /** Usage data: which format, and whether Questions went with it. */
  const recordExport = (options: ExportMindOptions) =>
    usageData.record({
      event: "mind_exported",
      fields: {
        format: options.format,
        // Questions are in a Markdown export unless left out, and in a .docx only if asked for.
        questions:
          typeof options.includeQuestions === "boolean"
            ? options.includeQuestions
            : options.format === "markdown",
      },
    });
  const ownModelIn = (mindId: string) =>
    content.readSettings(mindId, (mindSettings) =>
      mindSettings.doc ? mindModelOf(mindSettings.doc) : null,
    );
  const modelInUseIn = (mindId: string) => chat.modelInUse(ownModelIn(mindId));
  // Make this a Skill: the chat model drafts it from the Mind, on the chat flow's consent.
  const skillDrafts = createSkillDrafts({
    mindMarkdown: async (mindId) => {
      const mind = new TextDecoder().decode(
        (await mindExports.export(mindId, { format: "markdown", includeQuestions: true })).data,
      );
      // Questions are asked in the assistant (#201): those asked from this Mind are its work too.
      const label = translate(settings.get().language, "export.question");
      const asked = conversations
        .askedFromMind(mindId)
        .map(({ question, answer }) => [`**${label}** ${question}`, answer].filter(Boolean));
      return [mind, ...asked.flat()].join("\n\n");
    },
    modelFor: modelInUseIn,
    chat,
  });
  // New files: in the Output location, or inside a Linked folder the User allowed.
  const outputs = createOutputFiles({
    db,
    events,
    now,
    settings,
    get suggested() {
      return join(adapters.paths.documents, "IncarnaMind");
    },
    linkedFolders: () => documents.linkedFolders.list(),
    recordOwnFile,
    log: adapters.log ?? silentLogger,
  });
  const exportLedger = createExportLedger({ outputs, folderOf: folderOfNote });
  /** A Note as read_mind gives it to an agent, its Citations as `footnote` writes them. */
  const agentMarkdown = (
    mindId: string,
    footnote: (attributes: Record<string, unknown>) => Footnote,
  ): string => {
    const mind = checkTargets.mind(mindId) ?? minds.get(mindId);
    const { language } = settings.get();
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const wallWriting = hasWallOutside(mind.id)
      ? {
          gate: createWallGate({
            documents: documents.names(),
            keptInside: (documentId) =>
              mayRecheckIn(mind.id, documentId) ? null : (walledFolderName(documentId) ?? ""),
            hasWall: true,
          }),
          withheldLabel: (folder: string) => withheldDocumentLabel(folder, t),
          partsSeparator: t("export.parts.separator"),
        }
      : null;
    // Someone's changes from a Word file read as changes, as the assistant reads them (#734).
    const { blocks, title } = checkTargets.peek(mind.id, (fragment) => {
      // A Note's first tab starts at its first Block (#3414): the heading after it opens it.
      const [start, next] = fragment.toArray();
      const first =
        start instanceof Y.XmlElement && start.nodeName === NOTE_TAB_NODE ? next : start;
      const isTitled = first instanceof Y.XmlElement && first.nodeName === "heading";
      const resolvedTitle = isTitled
        ? ""
        : mind.title ||
          (wallWriting
            ? mind.autoTitle !== ""
              ? firstLineOf(fragment, {
                  figureText: (element) => gatedFigureText(element, wallWriting),
                })
              : ""
            : mind.autoTitle);
      return {
        blocks: readBlocks(fragment, {
          includeQuestions: true,
          footnote,
          ...(wallWriting && {
            withheldFootnote: (element) => withheldFootnoteText(element, wallWriting),
          }),
          trimBeforeCitation: true,
          ...(fragment.doc && wordFileOf(fragment.doc)
            ? { review: theirChangesReading(fragment.doc) }
            : {}),
        }),
        title: resolvedTitle,
      };
    });
    const safeBlocks = wallWriting ? withholdWalledTextFigures(blocks, wallWriting) : blocks;
    // Each tab starts as the agent writes one (#3414), and the title is in the first tab.
    const parts = withTabFences(safeBlocks, (n) =>
      translate(language, "noteTabs.defaultTitle", { n }),
    );
    const inTab = title !== "" && safeBlocks[0]?.kind === "tab";
    if (inTab) {
      const text = { kind: "text", text: title, marks: NO_MARKS } as const;
      parts.splice(1, 0, { kind: "heading", level: 1, content: [text] });
    }
    return renderMarkdown(inTab ? "" : title, parts, exportLabels(language), {
      agent: true,
    }).text;
  };
  const agentWordFiles = createAgentWordFiles({
    mind: (mindId) => minds.get(mindId),
    noteState: (mindId) =>
      content.read(mindId, (blocks) => (blocks.doc ? Y.encodeStateAsUpdate(blocks.doc) : null)),
    wordPackage: (mindId) => wordImports.packageOf(mindId),
    given: (mindId) =>
      agentMarkdown(mindId, (attributes) => ({
        source: typeof attributes.documentName === "string" ? attributes.documentName : "",
        unverified: false,
      })),
    wordOf: async (notes, mindId, options, at) => {
      const named = new Set<string>();
      const exported = await createExports({
        ...exportDependenciesOf(notes),
        now: () => at,
      }).export(mindId, options, false, named);
      return { exported, named: [...named] };
    },
    isDocument: (documentId) => liveDocument(documentId) !== undefined,
    wordChoices: () => optionsFor("docx", settings.get().user.exportOptions),
    startSettings: (mindSettings, folderId) => {
      const style = folderId === null ? null : library.citationStyle(folderId);
      if (style !== null) setCitationStyle(mindSettings, style);
      const writing = newNoteStyle();
      if (writing !== null) writeMindStyle(mindSettings, writing);
    },
    outputs,
    say: (key, params) => translate(settings.get().language, key, params),
    newId: () => crypto.randomUUID(),
    log: adapters.log ?? silentLogger,
  });
  /** A file IncarnaMind saved, still where it saved it; refused in plain words once moved or deleted. */
  const stillSaved = async (path: string): Promise<void> => {
    try {
      if ((await stat(path)).isFile()) return;
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          "code" in error &&
          ["ENOENT", "ENOTDIR"].includes(String(error.code))
        )
      )
        throw error;
    }
    throw new NotFoundError({ key: "error.files.savedGone" });
  };
  /**
   * Where a handed-over file came from, for a request about its check: its path, or the Note or
   * text `save_as_word` wrote it from, with the Folder a save must name to reach the same item, and
   * whether the agent wrote that Note, as `pairingWrote` decides it (./agents/access).
   */
  const wordFileFrom = (file: StoredHandedFile): HandedFileAsked["from"] => {
    const item = wordItemOf(file.path);
    const folderId = file.folderId ?? NOT_IN_A_FOLDER_ID;
    if (item === null) return { kind: "path", path: file.path };
    if (item.kind === "text") return { kind: "text", folderId };
    const note = minds.list().find((mind) => mind.id === item.mindId);
    if (!note) {
      // Saved under a title the agent's own text has there, the fix would be that file's next version.
      const taken = handedFiles
        .list()
        .filter((each) => each.pairingId === file.pairingId)
        .flatMap((each) => textTitleOf(each.path, file.folderId) ?? []);
      return {
        kind: "deletedNote",
        folderId,
        title: numberedName(file.title, taken) ?? file.title,
      };
    }
    const writer = content.read(item.mindId, (blocks) =>
      blocks.doc ? noteWriterOf(blocks.doc) : null,
    );
    const own =
      writer?.pairingId === file.pairingId &&
      (writer.mindId === undefined
        ? minds.duplicatedFrom(item.mindId) === null
        : writer.mindId === item.mindId);
    return {
      kind: "note",
      mindId: item.mindId,
      own,
      // A plain save keeps a Note's file in the Note's own Folder.
      folderId: note.folderId === file.folderId ? null : folderId,
    };
  };
  /**
   * The files an export writes beside its own, in the folder it went to (#1937): a Markdown
   * export's pictures. The User let that folder take the export, so it takes these too.
   */
  const saveExportFiles = async (
    files: readonly ExportFile[] | undefined,
    folder: string,
    from: string | null,
    /** The names the User allowed, in the order the pictures to write were listed (#2514). */
    approvedNames?: readonly string[],
  ): Promise<void> => {
    let next = 0;
    for (const file of files ?? []) {
      // A picture named after its content: the file there already holds these bytes, so it is
      // linked, not copied again as "picture-… 2.png" (#1937).
      if (await outputs.holds(folder, file.name, file.data)) continue;
      const name = approvedNames?.[next];
      if (approvedNames) {
        // A picture changed since the card, or the list did: nothing is written under a new name.
        if (name === undefined || name !== (await freeFileName(folder, file.name)))
          throw new ExportChangedError();
        next++;
      }
      await outputs.save({
        name: name ?? file.name,
        data: file.data,
        ownFile: "export",
        fromFolder: folderOfNote(from),
        folder,
        approved: true,
        exact: approvedNames !== undefined,
      });
    }
    if (approvedNames && next !== approvedNames.length) throw new ExportChangedError();
  };
  /**
   * Saves an export in the Output location, as the window's save: what went wrong is a result, not
   * an error. `from`: the Note it was written from, whose Folder wall it stays behind; null for none.
   */
  const saveExport = async (
    name: string,
    data: Uint8Array,
    from: string | null,
    after: () => void = () => undefined,
    ownFile: OwnFileKind = "export",
  ): Promise<SavedExport> => {
    try {
      const file = await outputs.save({ name, data, ownFile, fromFolder: folderOfNote(from) });
      after();
      return { status: "saved", file };
    } catch (error) {
      if (error instanceof FileWriteCancelledError) return { status: "cancelled" };
      if (error instanceof LinkedFolderWritesDeclinedError) {
        return {
          status: "not-allowed",
          linkedFolderId: error.linkedFolderId,
          linkedFolderPath: error.linkedFolderPath,
        };
      }
      throw error;
    }
  };
  const unlinkFolder = (linkedFolderId: string, keep: readonly string[] = []) => {
    const own = documents.linkedFolders.list().find((each) => each.id === linkedFolderId)?.folderId;
    const unbound = own ? library.unbindLinkedFolder(linkedFolderId, own) : [];
    documents.linkedFolders.remove(linkedFolderId, keep);
    outputs.forgetLinkedFolder(linkedFolderId);
    // Its Folder keeps the User's Notes (ADR-0030); remove empty child Folders before their parents.
    removeEmptyFolders(unbound, library.isEmpty, library.removeQuietly);
  };

  // Automatic tagging: Jev when it is set up on this device, otherwise the
  // default chat model; either way its own data flow and consent.
  const jev = createJevTagging({
    settings,
    secrets,
    consent,
    hostedUrl: adapters.jevHostedUrl,
    signal: lifetime.signal,
    localOnly: () => embedding.localOnly(),
  });
  // Decision models on other hosts (#1907): the same flows and consent as Jev, per host.
  const decisionHosts = createDecisionHosts({
    settings,
    secrets,
    consent,
    providerKey: (catalogId) => chat.apiKeyOf(catalogId),
    localOnly: () => embedding.localOnly(),
    signal: lifetime.signal,
    ...(adapters.decisionOrigins && { origins: adapters.decisionOrigins }),
  });
  const decisionChoice = createDecisionChoice({
    chosen: () => settings.get().device.checkDecisionModel,
    hosts: decisionHosts,
    consent,
    localOnly: () => embedding.localOnly(),
    checksService: () => chat.defaultService(),
    ...(adapters.decisionReadsByDefault !== undefined && {
      readsByDefault: adapters.decisionReadsByDefault,
    }),
  });
  // Tagging on a plan goes gently, and waits while the plan's limit holds.
  const planPaceFor = (plan: Plan) =>
    createPlanPace({
      plan,
      pace,
      timers: paceTimers,
      resumed: () => {
        tagger.resume();
        library.resume();
      },
      signal: lifetime.signal,
    });
  const chatGptPace = planPaceFor("chatgpt");
  const claudePace = planPaceFor("claude-account");
  const planPaceOf = (kind: ChatProviderKind) =>
    kind === "chatgpt" ? chatGptPace : kind === "claude-account" ? claudePace : null;
  const rateLimit = createRateLimitPause({
    timers: paceTimers,
    resumed: () => {
      tagger.resume();
      library.resume();
    },
    signal: lifetime.signal,
  });
  // The one Tagging setting: the model automatic tagging uses, and Organize when picked by hand.
  const tagging = createTagging({
    setting: () => library.settings().classifier,
    chat: {
      list: () => chat.chatList(),
      defaultModel: () => settings.get().user.chatModel,
      describeModel: (choice) => chat.describeModel(choice),
      quickTasksModel: (answers) => chat.quickTasksModel(answers),
    },
    jev,
    decisions: decisionHosts,
    localOnly: () => embedding.localOnly(),
    ollamaUrl: adapters.ollamaUrl ?? defaultOllamaUrl(),
    localModels: adapters.localModels ?? installedOllamaModels,
    planPausedUntil: () => chatGptPace.pausedUntil() ?? claudePace.pausedUntil(),
    now: () => paceTimers.now(),
  });
  const tagsWith = (): TaggingClassifier | null => {
    const setting = library.settings().classifier;
    return setting.kind === "automatic" ? tagging.lastResolved() : setting;
  };
  const taggingServices = async (): Promise<ExternalService[]> => {
    const classifier = await tagging.resolve();
    const service = classifier && tagging.service(classifier);
    return service ? [service] : [];
  };
  consent.registry.register({
    id: "tagging",
    sends: TAGGING_FLOW_SENDS,
    background: true,
    services: taggingServices,
  });
  /** Pushes "documents.tagged" for those of these Documents that still exist. */
  const announceTagged = (documentIds: readonly string[]) => {
    const live = documents.getMany(documentIds);
    if (live.length > 0) events.emit("documents.tagged", live);
  };
  /** A Document the User may tag; a Meeting's Transcript has no Tags of its own (#2528). */
  const taggable = (documentId: unknown): Document => {
    const document = documents.get(documentId);
    if (document.meetingMindId !== null) {
      throw new InvalidInputError({ key: "error.transcript.tagWithNote" });
    }
    return document;
  };
  /**
   * The User's change to one Tag on several Documents: all of it or nothing,
   * in one transaction, then one "documents.tagged" event for those that changed.
   */
  const tagMany = (documentIds: unknown, change: (documentId: string) => boolean) => {
    if (
      !Array.isArray(documentIds) ||
      !documentIds.every((id) => typeof id === "string" && id !== "")
    )
      throw new InvalidInputError("documentIds must be a list of Document ids.");
    const ids = [...new Set(documentIds as string[])];
    const changed = db.transaction(() => ids.filter((id) => change(documents.get(id).id)));
    if (changed.length > 0) events.emit("documents.tagged", documents.getMany(changed));
    return documents.getMany(ids);
  };
  const organizing = () =>
    organizeModelOf(library.settings()) !== null &&
    !!db.get("SELECT 1 FROM library_groups WHERE deleted_at IS NULL LIMIT 1");
  /**
   * Organize tags and files new Documents itself only while it does so automatically; otherwise
   * automatic tagging tags them, and they wait for Organize to be moved. Automatic covers tagging only.
   */
  const organizesNewDocuments = () => organizing() && library.backgroundTagging();
  // Ollama's decision models run only on this computer, as when one is picked by hand: elsewhere
  // they would get Document text with no consent asked.
  const decisionModelElsewhere = (classifier: TaggingClassifier) =>
    (classifier.kind === "auto" || classifier.kind === "ollama") &&
    tagging.service(classifier) !== null;
  const notOnThisComputer = (classifier: TaggingClassifier) =>
    new TaggingNotReadyError({
      key:
        classifier.kind === "auto" ? "error.library.autoNotLocal" : "error.library.ollamaNotLocal",
    });
  /** The tagger for a resolved choice of model (see `prepare` below). */
  const prepareTagger = async (classifier: TaggingClassifier): Promise<TagClassifier> => {
    switch (classifier.kind) {
      case "jev":
        return jev.prepare();
      case "decision":
        return decisionHosts.prepare(classifier.host, classifier.modelId);
      case "auto": {
        const model = await tagging.textDecisionModel(classifier.baseUrl);
        if (!model)
          throw new TaggingNotReadyError({
            key: "error.tagging.installModel",
            values: { model: "tev1:4b" },
          });
        return decisionModelTagger({ baseUrl: classifier.baseUrl, model });
      }
      case "ollama":
        return decisionModelTagger({ baseUrl: classifier.baseUrl, model: classifier.modelId });
      case "chat": {
        const prepared = await chat.prepareModel(classifier.choice, "tagging");
        if (embedding.localOnly() && prepared.provider.service)
          throw new TaggingNotReadyError({ key: "error.tagging.cloudPaused" });
        // No service to send to: the model runs on a server on this computer.
        const chosen = chatClassifier(prepared.model, {
          local: prepared.provider.service === null,
          language: settings.get().language,
        });
        const plan = planPaceOf(prepared.provider.kind);
        const { decideMany } = chosen;
        if (!plan || !decideMany) return chosen;
        return {
          ...chosen,
          decide: (input) => plan.run(() => chosen.decide(input), input.signal),
          decideMany: (input) => plan.run(() => decideMany(input), input.signal),
        };
      }
    }
  };
  /** The tagger in use, once the User accepted the tagging flow to its service; throws when it can't be used. */
  const prepareTagging = async (): Promise<TagClassifier> => {
    const classifier = await tagging.resolve();
    if (!classifier) throw new TaggingNotReadyError({ key: "error.tagging.noModel" });
    if (decisionModelElsewhere(classifier)) throw notOnThisComputer(classifier);
    if (embedding.localOnly() && tagging.service(classifier))
      throw new TaggingNotReadyError({ key: "error.tagging.cloudPaused" });
    return { ...(await prepareTagger(classifier)), service: tagging.service(classifier) };
  };
  // A Document filed inside a walled Folder goes to no cloud service by itself (#2308).
  const taggingMaySend = (id: string, service: ExternalService, pressed: boolean) =>
    !library.inWall(id) && (pressed || mayBackgroundSend(db, id, [service], library.turnedOnSeq));
  const tagsOfferedTo: TagsOfferedTo = (ids, own, known) =>
    offeredTags(db, ids, now(), wall.documentWalls, own, known);
  const tagger = createTagger({
    maySend: taggingMaySend,
    heldBack: (id) => {
      const classifier = tagsWith();
      const service = classifier && tagging.service(classifier);
      return !!service && !taggingMaySend(id, service, false);
    },
    db,
    now,
    offered: (id, text) =>
      tagsOfferedTo([id], undefined, new Map([[id, text]])).offered.get(id) ?? [],
    kinds: () => offeredKinds(db),
    language: () => settings.get().language,
    propose: (run, proposals) => {
      organizeReview.proposeTags(run, proposals);
    },
    enabled: () => !organizesNewDocuments(),
    automatic: () => library.backgroundTagging(),
    organizing: (id) => organizing() && library.isOrganizing(id),
    stopped: (id) => library.taggingStoppedFor(id),
    canRun: async () => {
      const classifier = await tagging.resolve();
      if (!classifier) return false;
      if (classifier.kind === "jev") return jev.canRun();
      if (classifier.kind === "decision") return decisionHosts.canRun(classifier.host);
      if (classifier.kind === "chat") {
        const readiness = await chat.readiness(classifier.choice, "tagging");
        return readiness.ready && readiness.consent !== "needed";
      }
      return !decisionModelElsewhere(classifier);
    },
    mightBeReady: () => {
      const classifier = tagsWith();
      if (!classifier || decisionModelElsewhere(classifier)) return false;
      if (embedding.localOnly() && tagging.service(classifier)) return false;
      if (classifier.kind === "jev") return jev.mightBeReady();
      if (classifier.kind === "decision") return decisionHosts.mightBeReady(classifier.host);
      if (classifier.kind === "chat") return chat.mightBeReady("tagging", classifier.choice);
      return true;
    },
    prepare: prepareTagging,
    announce: announceTagged,
    reportError: (error) => console.error(error),
    background,
    rateLimit,
    timers: paceTimers,
    head: (id) => documents.head(id),
    stillReading: (id) => documents.stillReading(id),
    headIds: () => documents.headIds(),
  });
  /** The classifier Organize uses with these settings, through the consent its service needs. */
  async function prepareOrganize(
    settings: LibrarySettings,
    permit?: CloudReadPermit,
  ): Promise<GroupClassifier> {
    const classifier = organizeModelOf(settings);
    if (!classifier) throw new TaggingNotReadyError({ key: "error.library.noClassifier" });
    if (decisionModelElsewhere(classifier)) throw notOnThisComputer(classifier);
    if (classifier.kind === "auto") {
      let automatic = automaticClassifiers.get(classifier.baseUrl);
      if (!automatic) {
        automatic = automaticGroupClassifier(classifier.baseUrl);
        automaticClassifiers.set(classifier.baseUrl, automatic);
      }
      return automatic;
    }
    if (classifier.kind === "ollama")
      return decisionGroupClassifier({
        baseUrl: classifier.baseUrl,
        model: classifier.modelId,
        apiKey: "ollama",
        local: true,
        usePageImages: classifier.usePageImages,
      });
    if (classifier.kind === "jev") {
      if (embedding.localOnly() && jev.service())
        throw new TaggingNotReadyError({ key: "error.tagging.cloudPaused" });
      const prepared = await jev.prepareGroups(permit);
      if (embedding.localOnly() && !prepared.local)
        throw new TaggingNotReadyError({ key: "error.tagging.cloudPaused" });
      return prepared;
    }
    if (classifier.kind === "decision") {
      if (embedding.localOnly())
        throw new TaggingNotReadyError({ key: "error.tagging.cloudPaused" });
      return decisionHosts.prepareGroups(classifier.host, classifier.modelId, permit);
    }
    const { choice } = classifier;
    const ready = await chat.readiness(choice, "classification");
    if (embedding.localOnly() && "provider" in ready && ready.provider.service)
      throw new TaggingNotReadyError({ key: "error.tagging.cloudPaused" });
    const prepared = await chat.prepareModel(choice, "classification", undefined, { permit });
    if (embedding.localOnly() && prepared.provider.service)
      throw new TaggingNotReadyError({ key: "error.tagging.cloudPaused" });
    // A scan's page images go only where the User allowed them (the "scan-images" flow).
    const images = readsImages(prepared.capabilities) && scanImagesAllowed(choice);
    let chosen: GroupClassifier = {
      ...chatGroupClassifier(prepared.model, prepared.provider.service === null, images),
      model: { id: choice.modelId, images, reason: "selected" as const },
    };
    // A scan goes to the image model when this one can't read its pages.
    const imageModel = readsImages(prepared.capabilities) ? null : chat.imageModel(choice);
    if (imageModel && scanImagesAllowed(imageModel)) {
      chosen = withPageReader(chosen, async () => {
        const reader = await chat.prepareModel(imageModel, "classification", undefined, {
          permit,
        });
        return {
          ...chatGroupClassifier(reader.model, reader.provider.service === null, true),
          model: { id: imageModel.modelId, images: true, reason: "selected" as const },
        };
      });
    }
    const plan = planPaceOf(prepared.provider.kind);
    return plan ? pacedBy(chosen, plan.run) : chosen;
  }
  const automaticClassifiers = new Map<string, ReturnType<typeof automaticGroupClassifier>>();
  // Set below, once the examples are made: Organize leaves the example's Documents alone (#1942).
  let isExampleDocument: (documentId: string) => boolean = () => false;
  const library = createLibrary({
    db,
    backgroundTagging: () => adapters.backgroundTagging === true,
    offeredTags: tagsOfferedTo,
    tags,
    tagged: announceTagged,
    tagsMade: tagsChanged,
    now,
    settings,
    background,
    isExampleDocument: (documentId) => isExampleDocument(documentId),
    head: (id) => documents.head(id),
    stillReading: (id) => documents.stillReading(id),
    localOnly: () => embedding.localOnly(),
    reviewCount: () => organizeReviewCount(db),
    review: {
      propose: (run, proposals) => organizeReview.propose(run, proposals),
      offeredFolders: () => organizeReview.offeredFolders(),
    },
    changed: () => {
      events.emit("library.changed", null);
      batches.libraryChanged();
    },
    assigned: (assignments) => {
      events.emit("library.assignments", assignments);
      batches.changed(assignments.map((each) => each.documentId));
    },
    documentWalls: () => wall.walledByDocument(),
    providerExists: (id) => chat.exists(id),
    rateLimit,
    readsPages: (classifier) => {
      switch (classifier.kind) {
        case "auto":
          return true;
        case "ollama":
          return supportsLibraryImages(classifier.modelId) && classifier.usePageImages === true;
        case "jev":
        case "decision":
          return false;
        case "chat": {
          const reader = chat.imageModel(classifier.choice);
          return reader !== null && scanImagesAllowed(reader);
        }
      }
    },
    sendsTo: ({ classifier, organizeWith }) => {
      const services = new Map<string, ExternalService>();
      const add = (service: ExternalService | null | undefined) => {
        if (service) services.set(service.id, service);
      };
      if (classifier.kind !== "automatic") {
        add(tagging.service(classifier));
        return [...services.values()];
      }
      if (organizeWith) add(tagging.service(organizeWith));
      const picked = tagging.lastResolved();
      if (picked) {
        add(tagging.service(picked));
      } else {
        // Not worked out yet: Jev, else the chat model, where Automatic looks first.
        const chosen = settings.get().user.chatModel;
        add(jev.service() ?? (chosen && chat.describeModel(chosen)?.service));
      }
      return [...services.values()];
    },
    organizeService: (settings) => {
      const classifier = organizeModelOf(settings);
      return classifier && tagging.service(classifier);
    },
    taggingAllowed: (service) => consent.allows("tagging", service),
    consentTakenBack: (service) =>
      consent.takenBack("tagging", service) || consent.takenBack("classification", service),
    pagesWaitFor: (classifier) => {
      if (classifier.kind !== "chat") return null;
      const reader = chat.imageModel(classifier.choice);
      const service = reader && chat.describeModel(reader)?.service;
      return service && !scanImagesAllowed(reader) ? service : null;
    },
    async pageImages(id, contentHash, signal) {
      try {
        return await documentPageImages(
          await documents.filePath(id),
          contentHash,
          signal,
          await pdfPasswords.of(id),
        );
      } catch (error) {
        // A missing source file is a visible classification failure, not a retry loop.
        throw new Error(error instanceof Error ? error.message : String(error), { cause: error });
      }
    },
    prepare: prepareOrganize,
  });
  /** The Folder a Linked folder's file is filed in as it arrives (ADR-0030); null for none. */
  const boundFolderAt = (path: string) => library.boundTo(documents.foldersAbove(path));
  /**
   * Files a Linked folder's Document in its bound Folder, as the User's, unless it has a filing.
   * Returns the change, null for none.
   */
  const fileInBoundFolder = (documentId: string) => {
    const [document] = documents.getMany([documentId]);
    if (!document?.linkedFolderId || library.hasFiling(documentId)) return null;
    const groupId = boundFolderAt(document.path);
    return groupId === null ? null : library.file(documentId, groupId);
  };
  /**
   * Files each Document under these folders on disk that has no filing of its own in the Project
   * nearest above it, as binding does (ADR-0030). Returns the changes, for Undo.
   */
  const fileUnder = (folderIds: readonly string[]) =>
    documents.list({}).flatMap((document) => {
      const above = document.linkedFolderId ? documents.foldersAbove(document.path) : [];
      if (!above.some((id) => folderIds.includes(id))) return [];
      const change = fileInBoundFolder(document.id);
      return change ? [change] : [];
    });
  /**
   * Makes a Folder bound to a folder on disk, named after it, inside `parentId` (#3613): a Linked
   * folder's own Folder, known before a scan has made its row, or one inside it. One already bound
   * to it is returned as it is, filing nothing.
   */
  const bindFolderOnDisk = (folderId: string, parentId: string | null) => {
    const linked = documents.linkedFolders.list().find((each) => each.folderId === folderId);
    const folder = linked
      ? { id: folderId, name: basename(linked.path) || linked.path }
      : folders.get(folderId);
    const already = library.folders().find((each) => each.id === library.boundTo([folder.id]));
    if (already) return { folder: already, filed: [] };
    const name = (folder.name.trim() || linked?.path || folder.id).slice(0, 100).trim();
    const made = library.create(
      { name: freeFolderName(name, parentId), description: "", parentId },
      true,
    );
    return { folder: library.bind(made.id, folder.id), filed: fileUnder([folder.id]) };
  };
  /** The name, or the first of "name 2", "name 3"… that no other Folder beside it has. */
  const freeFolderName = (name: string, parentId: string | null, self?: string) => {
    const beside = library
      .folders()
      .filter((each) => each.parentId === parentId && each.id !== self);
    const taken = (candidate: string) => beside.some((each) => sameName(each.name, candidate));
    let free = name;
    for (let n = 2; taken(free); n += 1) free = `${name.slice(0, 96)} ${n}`;
    return free;
  };
  /** Whether a Document is in this folder on disk: a Linked folder's own Folder or one inside it. */
  const inFolderOnDisk = (documentId: string, folderId: string) => {
    const [document] = documents.getMany([documentId]);
    return !!document?.linkedFolderId && documents.foldersAbove(document.path).includes(folderId);
  };
  /** See `CoreApi.unbindFolder`. */
  const unbindFolder = (groupId: string, filed: unknown): UnboundFolder => {
    const { boundFolderId } = library.folder(groupId);
    return db.transaction(() => {
      const back =
        boundFolderId === null
          ? []
          : library.unfileBound(groupId, filed, (id) => inFolderOnDisk(id, boundFolderId));
      if (boundFolderId !== null) library.unbind(groupId);
      const removed = library.isEmpty(groupId);
      if (removed) library.removeQuietly(groupId);
      // Each has no filing of its own again, so a Folder bound further up takes it (ADR-0030).
      const refiled = back.flatMap((id) => fileInBoundFolder(id) ?? []);
      return { groupId, boundFolderId, removed, refiled };
    });
  };
  /** Brings back a Folder taken away quietly, under a free name, unless it was purged since. */
  const restoreRemoved = (groupId: string): boolean => {
    if (!library.restoreQuietly(groupId)) return false;
    // A Folder made beside it since may have its name: it takes the next free one.
    const back = library.folder(groupId);
    const name = freeFolderName(back.name, back.parentId, back.id);
    if (name !== back.name) library.update(back.id, { ...back, name });
    return true;
  };
  /** See `CoreApi.rebindFolder`. */
  const rebindFolder = (input: unknown): BoundFolderChange => {
    const unbound = parseUnboundFolder(input);
    return db.transaction(() => {
      if (unbound.removed && !restoreRemoved(unbound.groupId)) {
        // Purged since: binding makes a Folder again, as linking does.
        if (unbound.boundFolderId === null)
          throw new NotFoundError({ key: "error.folder.notFound" });
        return bindFolderOnDisk(unbound.boundFolderId, null);
      }
      if (unbound.boundFolderId === null) {
        return { folder: library.folder(unbound.groupId), filed: [] };
      }
      const folder = library.bind(unbound.groupId, unbound.boundFolderId);
      // What a Folder further up took when this one let go goes back to no filing, for this one.
      const live = new Set(library.folders().map((each) => each.id));
      for (const [to, ids] of refiledByFolder(unbound.refiled)) {
        if (live.has(to)) library.unfileBound(to, unbound.refiled, (id) => ids.includes(id));
      }
      return { folder, filed: fileUnder([unbound.boundFolderId]) };
    });
  };
  /**
   * Binds the Folders of the Linked folders a link around them merged to the same folders inside
   * the new one (#3613), whose ids are its own, and says where each was.
   */
  const rebindMerged = (
    before: readonly LinkedFolder[],
    bindings: ReadonlyMap<string, readonly { id: string; relativePath: string }[]>,
    linked: LinkedFolder,
  ): MergedFolder[] => {
    const live = new Set(documents.linkedFolders.list().map((each) => each.id));
    return before.flatMap((inner) => {
      const inside = relative(linked.path, inner.path);
      if (live.has(inner.id) || inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
        return [];
      }
      const base = inside.split(sep).join("/");
      // Its own Folder and any bound to a folder inside it, as each was before the merge.
      return (bindings.get(inner.id) ?? []).map(({ id, relativePath }) => {
        const { parentId } = library.folder(id);
        library.bind(id, folderIdFor(linked.id, relativePath ? `${base}/${relativePath}` : base));
        return { path: inner.path, groupId: id, parentId };
      });
    });
  };
  /**
   * Binds the folders linked before that migration 162 chose, as linking binds one now, so each
   * Document is filed as the bind files it (#3613). A connection that read Not in a Folder, where
   * their files were, is given their new Folders, so it reads them still. Tidying up after an
   * upgrade never stops a start: a folder that fails is logged and tried again at the next start,
   * up to `BIND_TRIES` starts, and meanwhile shows as one whose filing as one Folder is off.
   */
  const bindFoldersLinkedBefore = () => {
    const log = adapters.log ?? silentLogger;
    const failure = (error: unknown) => ({
      error: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message : String(error),
    });
    try {
      const toBind = parseFoldersToBind(settings.readDeviceValue(LINKED_FOLDERS_TO_BIND));
      if (!toBind) return;
      const tries = toBind.tries + 1;
      const failed: string[] = [];
      for (const linked of documents.linkedFolders.list()) {
        if (!toBind.linkedFolderIds.includes(linked.id)) continue;
        try {
          db.transaction(() => {
            if (library.boundTo([linked.folderId]) !== null) return;
            const made = bindFolderOnDisk(linked.folderId, null).folder.id;
            db.run(
              `UPDATE agent_pairings SET
                 folder_ids = (SELECT json_group_array(value) FROM (
                   SELECT value FROM json_each(agent_pairings.folder_ids) UNION ALL SELECT ?)),
                 updated_at = ?
               WHERE deleted_at IS NULL AND json_valid(folder_ids)
                 AND EXISTS (SELECT 1 FROM json_each(agent_pairings.folder_ids) WHERE value = ?)`,
              [made, now(), NOT_IN_A_FOLDER_ID],
            );
          });
        } catch (error) {
          failed.push(linked.id);
          log.error("linkedFolder.bind.failed", {
            linkedFolderId: linked.id,
            tries,
            ...failure(error),
          });
        }
      }
      if (failed.length > 0 && tries < BIND_TRIES) {
        settings.writeDeviceValue(LINKED_FOLDERS_TO_BIND, { linkedFolderIds: failed, tries });
      } else settings.deleteDeviceValue(LINKED_FOLDERS_TO_BIND);
    } catch (error) {
      log.error("linkedFolder.bind.failed", failure(error));
    }
  };
  /** Puts each merged Folder that was at the top level inside the new Folder, as on disk. */
  const nestMerged = (merged: readonly MergedFolder[], outerId: string) => {
    for (const each of merged) {
      if (each.parentId !== null) continue;
      try {
        library.moveGroups([{ id: each.groupId, parentId: outerId }]);
      } catch (error) {
        // A Folder of the same name is there already: it stays where it was, still bound.
        console.error(`A merged Folder couldn't move inside the new one (${each.groupId}).`, error);
      }
    }
  };
  const mindSources = createMindSources({
    dataDir,
    now,
    language: () => settings.get().language,
    minds,
    content,
    documents,
    assign: (documentId, folderId) => library.assign(documentId, folderId),
    removeDocument: (documentId) => removeDocuments([documentId]),
  });
  function scanImagesAllowed(reader: ChatModelChoice): boolean {
    const service = chat.describeModel(reader)?.service;
    return !service || consent.allows("scan-images", service);
  }
  /** The services Organize sends to: its model's, and the image model's for the scans it can't read. */
  const classificationServices = async (): Promise<ExternalService[]> => {
    const classifier = organizeModelOf(library.settings());
    const service = classifier && tagging.service(classifier);
    const reader =
      classifier?.kind === "chat" && !chat.readsImages(classifier.choice)
        ? chat.imageModel(classifier.choice)
        : null;
    const pages = reader && chat.describeModel(reader)?.service;
    return [...(service ? [service] : []), ...(pages && pages.id !== service?.id ? [pages] : [])];
  };
  /** The model the Library offers Organize, Automatic's pick; null when one is chosen or none. */
  const organizeOffer = async (): Promise<TaggingClassifier | null> =>
    organizeModelOf(library.settings())
      ? null
      : ((await taggingModels()).automatic?.classifier ?? null);
  /**
   * Keeps `classifier`, the model Organize was offered, as the Library's one choice for Organize
   * and Tags when none is chosen: Organize keeps no model of its own (#2835). It records no
   * consent, and the switch for new Documents stays as shown.
   */
  const keepOrganizeModel = async (classifier: TaggingClassifier) => {
    const saved = library.settings();
    if (organizeModelOf(saved)) return;
    library.saveSettings({ ...saved, classifier });
    await dataFlowsChanged();
    await taggingChanged();
  };
  /** The User allowed Organize to send to `service` where its words said what goes (ADR-0022). */
  const allowOrganizeRead = async (service: ExternalService) => {
    consent.choose(["classification"], service);
    await dataFlowsChanged().catch((error: unknown) =>
      console.error("The window couldn't be told which services may read the Documents.", error),
    );
  };
  /** What Organize needs before the User's own run, and the model the Library offers (#1569). */
  const organizeNeeds = async (): Promise<{
    start: OrganizeStart;
    offered: TaggingClassifier | null;
  }> => {
    const offered = await organizeOffer();
    const classifier = organizeModelOf(library.settings()) ?? offered;
    // Local mode sends nothing to a cloud service, so nothing asks: it says so, as the run would.
    const paused = () => new TaggingNotReadyError({ key: "error.tagging.cloudPaused" });
    if (!classifier) {
      const readiness = await chat.readiness();
      const noProvider = !readiness.ready && readiness.reason === "no-provider";
      // Automatic offers no cloud model in Local mode, though one is set up.
      if (embedding.localOnly() && !noProvider) throw paused();
      return { start: { ready: false, needs: "model", noProvider }, offered };
    }
    const route = routeOf(classifier);
    if (route.where === "cloud") {
      if (embedding.localOnly()) throw paused();
      const decided = consent.status("classification", route.service);
      if (decided !== "accepted")
        return {
          start: {
            ready: false,
            needs: "consent",
            service: route.service,
            declined: decided === "declined",
            model: classifier.kind,
          },
          offered,
        };
    }
    return { start: { ready: true, model: classifier.kind }, offered };
  };
  /**
   * A run the User allowed alone under their earlier no (#2252, ADR-0022): a permit for the
   * service they allowed, on the model the Library offers there, lent for the run when none is
   * chosen. Nothing is kept.
   */
  const allowedOnce = async (
    input: unknown,
  ): Promise<{ permit: CloudReadPermit; giveBack(): void } | null> => {
    if (!isRecord(input) || input.once === undefined || input.once === false) return null;
    if (input.once !== true || typeof input.forService !== "string" || input.forService === "")
      throw new InvalidInputError({ key: "error.organize.invalid" });
    const offered = await organizeOffer();
    return {
      permit: { flow: "classification", serviceId: input.forService },
      giveBack:
        offered && tagging.service(offered)?.id === input.forService
          ? library.lendOrganizeModel(offered)
          : () => {},
    };
  };
  consent.registry.register({
    id: "classification",
    sends: CLASSIFICATION_FLOW_SENDS,
    background: true,
    services: classificationServices,
  });
  // The page images of a scan with no text, a flow of their own that choosing a provider doesn't allow.
  consent.registry.register({
    id: "scan-images",
    sends: SCAN_IMAGES_FLOW_SENDS,
    background: true,
    services: async () => {
      const classifier = organizeModelOf(library.settings());
      const reader = classifier?.kind === "chat" ? chat.imageModel(classifier.choice) : null;
      const service = reader && chat.describeModel(reader)?.service;
      return service ? [service] : [];
    },
  });
  for (const [id, entry] of Object.entries(wall.walledByDocument())) {
    announcedOwnWalls.set(id, entry.wallId);
  }
  libraryDocumentChanged = (document) => {
    library.documentChanged(document.id);
    if (
      document.ownFile !== null ||
      document.meetingMindId !== null ||
      announcedOwnWalls.has(document.id)
    ) {
      syncOwnDocumentWalls([document.id]);
    }
  };

  // Reference records (#286): read from files as they're processed, edited by the User, and
  // filled by Look up, which sends a DOI or an arXiv id only, with consent, never in local mode.
  const references = createReferences({
    db,
    now,
    consent,
    localOnly: () => embedding.localOnly(),
    urls: { ...REFERENCE_SERVICE_URLS, ...adapters.referenceLookup },
    document: (id) => documents.get(id),
    changed: (list) => events.emit("references.changed", list),
    signal: lifetime.signal,
    pace,
  });
  // Checking a Mind's reference list sends each reference only, to Crossref, OpenAlex
  // and arXiv, once the User starts it where a line says so; never in local mode.
  const referenceChecks = createReferenceChecks({
    consent,
    localOnly: () => embedding.localOnly(),
    http: createSourceHttp(pace, paceTimers),
    urls: adapters.referenceLookup,
    content: withFileChecks(content, fileChecks.content),
    db,
    now,
    progress: (event) => events.emit("referenceCheck.progress", event),
    signal: lifetime.signal,
  });
  // Importing references (#287) reads a file the User chose and sends nothing.
  const referenceImport = createReferenceImport({
    db,
    now,
    documents: () => documents.list({}),
    document: (id) => documents.get(id),
    addDocuments: (paths) => addDocuments(paths),
    changed: (list) => events.emit("references.changed", list),
    progress: (done, total) => events.emit("references.importProgress", { done, total }),
  });
  // Look up goes to Crossref or arXiv only when the User asks, so the flow goes nowhere until
  // then; the Privacy page lists each service once the User has decided on it.
  consent.registry.register({
    id: "reference-lookup",
    sends: REFERENCE_LOOKUP_SENDS,
    services: async () => [],
  });

  const wordImports = createWordImports({
    db,
    dataDir,
    content,
    minds,
    requireFolder: (folderId) => void library.folder(folderId),
    async addOriginal(path, folderId) {
      const added = await addDocuments([path], folderId === null ? {} : { groupId: folderId });
      const [document] = added.documents;
      if (!document) throw new Error(`The Library skipped it: ${added.skipped[0]?.reason}.`);
      return document.id;
    },
    newVersion: (documentId, path) => documents.newVersionFrom(documentId, path),
    documentChanged: (documentId) => events.emit("document.status", documents.get(documentId)),
    mindsChanged,
    now,
    log: adapters.log ?? silentLogger,
    canConvert: async () =>
      adapters.officeConverter ? await adapters.officeConverter.available() : false,
  });
  wordImports.resume();
  wordImports.dropPurged().catch((error: unknown) => console.error(error));
  wordImports
    .addLooks()
    .catch((error: unknown) =>
      (adapters.log ?? silentLogger).error("word.look.failed", wordErrorFields(error)),
    );

  const recentlyDeleted = createRecentlyDeleted({
    db,
    now,
    documentText: (documentIds) => {
      const wanted = new Set(documentIds);
      const cited: CitedUnits[] = [];
      eachCitingMind((fragment) => addCitedUnits(fragment, wanted, cited));
      conversations.addCitedUnits(wanted, cited);
      addOwnAiReplyCitedUnits(db, wanted, cited, adapters.log);
      retention.addRetainedUnits(wanted, cited);
      documents.purgeText(documentIds, cited);
    },
    say: (key, params) => translate(settings.get().language, key, params),
    minds,
    content,
    conversations,
    documents,
    tags,
    library,
    mindsChanged,
    meetings: {
      transcriptsDeletedWith: (mindId, deletedAt) =>
        meetings.transcriptsDeletedWith(mindId, deletedAt),
      recordingDeletedWith: (mindId, deletedAt) => meetings.recordingDeletedWith(mindId, deletedAt),
      restoreWith: (mindId, deletedAt) => meetings.restoreWith(mindId, deletedAt),
      restored: (restoredMeetings) => {
        const audio = meetings.restored(restoredMeetings);
        const meetingIds = restoredMeetings.map((each) => each.meetingId);
        meetingFill.restored(meetingIds);
        return {
          lost: audio.lost,
          expired: audio.expired.map(({ mindId, meetingId, memo }) => {
            const documentId = meetings.transcriptOf(meetingId);
            return { mindId, memo, transcript: !!documentId && !!liveDocument(documentId) };
          }),
        };
      },
    },
    mindsRestored: (mindIds, reopen) => {
      // A Mind deleted before a restart has no lines in the index's memory, and a restore stores nothing.
      for (const mindId of mindIds) mindIndex.contentStored(mindId);
      wordImports.resume(mindIds);
      if (reopen) layouts.reopenClosed(mindIds);
      else layouts.forgetClosed(mindIds);
    },
    canvases,
    canvasesRestored: (canvasIds, reopen) => {
      if (reopen) layouts.reopenClosed(canvasIds);
      else layouts.forgetClosed(canvasIds);
    },
    forgotten: (ids) => {
      layouts.forgetClosed(ids);
      aiUse.forget(ids);
    },
    foldersRestored: (folderIds) => {
      const live = library.folders();
      const bound: string[] = [];
      for (const each of live) {
        if (!folderIds.includes(each.id) || !each.boundFolderId) continue;
        const taken = live.some(
          (other) => !folderIds.includes(other.id) && other.boundFolderId === each.boundFolderId,
        );
        // One Folder a folder (ADR-0030): one bound to it since keeps it, and this comes back plain.
        if (taken) library.unbind(each.id);
        else bound.push(each.boundFolderId);
      }
      if (bound.length > 0) fileUnder(bound);
    },
    conversationsChanged,
    tagsChanged,
    tagged: announceTagged,
  });
  const organizeReview = createOrganizeReview({
    db,
    now,
    library,
    tags,
    removeFolder: (id, at) => {
      removeFolder(id, at);
    },
    removeTag: (id, at) => removeTag(id, at),
    restoreDeleted: (refs) => {
      recentlyDeleted.restore(refs);
    },
    folderIsEmpty: (id) =>
      library.allDocumentIds(id).length === 0 &&
      library.subtree(id).length === 1 &&
      !db.get("SELECT 1 FROM minds WHERE folder_id = ? AND deleted_at IS NULL", [id]) &&
      !db.get("SELECT 1 FROM conversations WHERE folder_id = ? AND deleted_at IS NULL", [id]) &&
      !db.get("SELECT 1 FROM canvases WHERE folder_id = ? AND deleted_at IS NULL", [id]),
    saved: ({ filed, folderIds, tagged, tagsMade }) => {
      library.moved(filed);
      for (const folderId of folderIds) checks.folderContentsChanged(folderId);
      if (tagsMade) tagsChanged();
      announceTagged(tagged);
    },
    changed: (count) => events.emit("organizeReview.changed", { count }),
    language: () => settings.get().language,
  });
  // Organize of the whole Library, or of one Folder, planned at any size into the Review (#1569).
  const libraryOrganizer = createLibraryOrganizer({
    db,
    offeredTags: tagsOfferedTo,
    folders: () => library.folders(),
    settings: () => library.settings(),
    language: () => settings.get().language,
    isExampleDocument: (id) => isExampleDocument(id),
    taggingOn: (id) => library.taggingOn(id),
    wallOf: (folderId) => library.wallOf(folderId),
    embedding: embedding.model,
    organizeService: (chosen) => {
      const classifier = organizeModelOf(chosen);
      return classifier && tagging.service(classifier);
    },
    prepare: (chosen, permit) => prepareOrganize(chosen, permit),
    localOnly: () => embedding.localOnly(),
    // Tagging after the plan (`settled`) goes on the Organize model when tagging picks no other.
    // The run's tagging goes on the Organize model when tagging picks no other, `TAG_BATCH` a request.
    // Automatic may tag on a paid chat model of its own: counted on Organize's, the $1 gate asks
    // early rather than miss it.
    taggingRequests: (ids) => {
      const { kind } = library.settings().classifier;
      if (kind !== "chat" && kind !== "automatic") return [];
      const listed = approximateTokens(
        [TAGGING_INSTRUCTIONS, JSON.stringify(tagRequest([], settings.get().language))].join("\n"),
      );
      const excerpts = [...ids].map((id) =>
        approximateTokens(
          excerptFromPassages(
            db
              .all<{ text: string }>(
                "SELECT text FROM passages WHERE document_id = ? AND deleted_at IS NULL ORDER BY position LIMIT 6",
                [id],
              )
              .map((row) => row.text),
            BATCH_EXCERPT_TOKENS,
          ),
        ),
      );
      const requests: PlanRequest[] = [];
      for (let at = 0; at < excerpts.length; at += TAG_BATCH) {
        const batch = excerpts.slice(at, at + TAG_BATCH);
        requests.push({
          inputTokens: listed + batch.reduce((sum, tokens) => sum + tokens, 0),
          outputTokens: outputTokens("tag-batch", batch.length),
        });
      }
      return requests;
    },
    prepareTagging: async (asked) => {
      await lookForTaggingModel();
      let tagger: TagClassifier;
      try {
        tagger = await prepareTagging();
      } catch (error) {
        // Where tagging may not go, Organize proposes Folders only, as on its own it tags nothing.
        const held =
          error instanceof ChatNotReadyError ||
          error instanceof ConsentDeclinedError ||
          error instanceof ConsentNeededError ||
          error instanceof LocalModeError ||
          error instanceof TaggingNotReadyError;
        if (asked || !held) throw error;
        return null;
      }
      const service = tagger.service ?? null;
      return {
        tagger,
        service,
        // Walls and stopped places hold for Organize, as for tagging in the background.
        sends: (id) => asked || (!library.inWall(id) && !library.taggingStoppedFor(id)),
        // Its Documents are tagged, their Tags waiting in the Review, so tagging in the background
        // doesn't send them again. Only the User's Re-tag clears them for the service, as always.
        tagged: (ids) => {
          db.transaction(() => {
            const at = now();
            db.run(
              `UPDATE documents SET tagging_status = 'tagged', tagging_error_kind = NULL,
                 tagging_error_message = NULL, tagging_error_resets_at = NULL, updated_at = ?
               WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`,
              [at, JSON.stringify(ids)],
            );
            if (asked && service) for (const id of ids) clearForService(db, id, [service], at);
          });
          announceTagged(ids);
        },
      };
    },
    proposeTags: (run, proposals) => organizeReview.proposeTags(run, proposals),
    estimate: (chosen, requests) => {
      const classifier = organizeModelOf(chosen);
      const metered = classifier?.kind === "chat" ? chat.metered(classifier.choice) : null;
      return metered && meter.estimateRead(metered, { likely: requests, most: requests });
    },
    inDollars: (estimate) =>
      estimate.billing === "per-token" && estimate.cost
        ? inCurrency(estimate.cost.amount, estimate.cost.currency, "USD")
        : null,
    tokensOf: approximateTokens,
    propose: (run, proposals) => organizeReview.propose(run, proposals),
    settled: (ids) => library.settle(ids),
    progress: (progress) => events.emit("organize.progress", progress),
  });
  try {
    recentlyDeleted.expire();
  } catch (error) {
    // The app still opens; what is due goes at the next start.
    console.error("Deleting what waited 30 days in Recently deleted failed.", error);
  }
  canvases
    .dropPurged()
    .catch((error: unknown) =>
      console.error("Removing the files of Canvases deleted permanently failed.", error),
    );

  /**
   * What tagging may use changed (a model, a key, local mode): Automatic picks
   * again, and Documents waiting may go on, a rate-limit pause ended too, unless
   * this is the start, which keeps the pause a quit interrupted.
   */
  const taggingChanged = async (endsPause = true) => {
    // No newest-read guard: this carries no list, only a "library.changed" that makes the Tagging
    // settings read the models again, so an older list can't be emitted (#2398).
    try {
      await tagging.resolve();
    } catch (error) {
      if (lifetime.signal.aborted) return;
      console.error("The model to tag with couldn't be worked out.", error);
    }
    if (lifetime.signal.aborted) return;
    if (endsPause) rateLimit.resumeNow();
    tagger.resume();
    library.resume();
    // Whether the switch holds, and whom it asks, follow the model and the consents: say when they moved.
    const state = switchState();
    if (state !== lastSwitch) {
      lastSwitch = state;
      events.emit("library.changed", null);
    }
  };
  const switchState = () =>
    JSON.stringify([library.settings().automatic, library.asksFor().map((each) => each.id)]);
  let lastSwitch = switchState();

  /** What the decision model for checks was set to when Settings › Privacy turned it off, for Undo. */
  let checkDecisionTakenBack: { at: string; was: CheckDecisionModel | null } | null = null;
  /** The model chosen for checks goes with its host's key: the AI model checks every sentence again. */
  const checkDecisionKeyGone = (hosts: readonly DecisionHost[]) => {
    const chosen = settings.get().device.checkDecisionModel;
    if (chosen !== null && chosen !== "off" && hosts.includes(chosen.host))
      events.emit("settings.changed", settings.update({ device: { checkDecisionModel: null } }));
  };
  /** A decision model host's key or account was kept or forgotten: say so, and Documents waiting may go on. */
  const decisionsChanged = async (hosts: DecisionHostStatus[]) => {
    if (lifetime.signal.aborted) return hosts;
    events.emit("decisions.changed", hosts);
    await dataFlowsChanged();
    await taggingChanged();
    return hosts;
  };
  /**
   * Before a key, workspace or chat provider goes, sorting stops
   * naming what it reached (#1907, #2693): back to Automatic, which starts no host and turns
   * nothing on. The app never picks another host in its place, so nothing goes anywhere the User
   * hasn't allowed.
   */
  const stopSortingWith = async (
    reached: (classifier: TaggingClassifier) => boolean,
  ): Promise<boolean> => {
    const forgot = library.forgetModel(reached);
    if (forgot) await dataFlowsChanged();
    return forgot;
  };
  /** The hosts that reach their decision models with this chat provider's key: OpenRouter's, OpenAI's, the Qwen key's. */
  const hostsOnKeyOf = async (providerId: string) => {
    const riding: DecisionHost[] = [];
    for (const host of DECISION_HOSTS) {
      const { key, provider } = DECISION_HOST_ENTRIES[host];
      if (key !== "provider" || !provider) continue;
      if ((await chat.apiKeyOf(provider))?.providerId === providerId) riding.push(host);
    }
    return riding;
  };
  /** Jev was set up, changed or removed: say so, and Documents waiting may go on. */
  const jevChanged = async () => {
    const status = await jev.status();
    if (lifetime.signal.aborted) return status;
    events.emit("jev.changed", status);
    await taggingChanged();
    return status;
  };
  /**
   * Automatic found no model to tag with: work it out again, asking Ollama afresh, so a model
   * installed since is picked up without a restart. Waiting Documents then go on. One Ollama list
   * call per lookup, never a model call. A lookup already under way may have asked before what
   * the caller knows changed, so one more follows it, and later callers share that one.
   */
  let lookingForModel: Promise<void> | null = null;
  let lookingAgain: Promise<void> | null = null;
  const lookForTaggingModel = (): Promise<void> => {
    if (tagsWith() !== null) return Promise.resolve();
    if (lookingForModel) {
      lookingAgain ??= lookingForModel.then(() => {
        lookingAgain = null;
        return lookForTaggingModel();
      });
      return lookingAgain;
    }
    lookingForModel = (async () => {
      try {
        await tagging.resolve(undefined, true);
      } catch (error) {
        if (!lifetime.signal.aborted) {
          console.error("The model to tag with couldn't be worked out.", error);
        }
        return;
      } finally {
        lookingForModel = null;
      }
      if (lifetime.signal.aborted || tagsWith() === null) return;
      tagger.resume();
      library.resume();
    })();
    return lookingForModel;
  };
  documentReady = (documentId) => {
    tagger.documentReady(documentId);
    void lookForTaggingModel();
  };

  const settingsChanged = () => events.emit("settings.changed", settings.get());
  const readinessRead = newestReads();
  const readinessChanged = async () => {
    const newest = readinessRead();
    try {
      const readiness = await readNewest(
        newest,
        () => chat.readiness(),
        () => lifetime.signal.aborted,
      );
      if (!lifetime.signal.aborted && newest()) {
        events.emit("chatReadiness.changed", readiness);
        agentsModelChanged(readiness.ready);
      }
    } catch (error) {
      // Reading the keychain is async, so the core may have closed meanwhile: nobody is listening.
      if (!lifetime.signal.aborted) throw error;
    }
    // Documents waiting for a chat model may be able to go on now.
    if (!lifetime.signal.aborted) await taggingChanged();
  };
  const chatGptRead = newestReads();
  chatGptChanged = () => {
    const report = async () => {
      const newest = chatGptRead();
      // The status never rejects: a keychain failure reads as "unreadable" and a model-list
      // failure as the known models, so there is no failed newest read to retry (#2398).
      const status = await chatGpt.status();
      if (lifetime.signal.aborted) return;
      if (newest()) events.emit("chatGptPlan.changed", status);
      await readinessChanged();
    };
    report().catch((error: unknown) => {
      if (!lifetime.signal.aborted) console.error(error);
    });
  };
  claudeAccountChanged = () => {
    const report = async () => {
      const status = await claudeAccount.status();
      if (lifetime.signal.aborted) return;
      events.emit("claudeAccount.changed", status);
      await readinessChanged();
    };
    report().catch((error: unknown) => {
      if (!lifetime.signal.aborted) console.error(error);
    });
  };
  // Not a readiness change: the renderer keeps its model lists.
  chatGptLimitsChanged = () => {
    const newest = chatGptRead();
    // As the plan's status, this read never rejects (#2398).
    chatGpt.status().then(
      (status) => {
        if (!lifetime.signal.aborted && newest()) events.emit("chatGptPlan.changed", status);
      },
      (error: unknown) => {
        if (!lifetime.signal.aborted) console.error(error);
      },
    );
  };
  const copilotRead = newestReads();
  copilotChanged = () => {
    const report = async () => {
      const newest = copilotRead();
      // As the ChatGPT plan's status, this never rejects: a keychain failure reads as "unreadable",
      // so there is no failed newest read to retry (#2398).
      const status = await copilot.status();
      if (lifetime.signal.aborted) return;
      if (newest()) events.emit("copilot.changed", status);
      await readinessChanged();
    };
    report().catch((error: unknown) => {
      if (!lifetime.signal.aborted) console.error(error);
    });
  };

  // Tagging a quit interrupted starts again, once Automatic knows what it tags with;
  // Documents waiting for a model are checked.
  const stillLimited = db.get<{ ends: string | null }>(
    `SELECT max(tagging_error_resets_at) AS ends FROM documents
     WHERE deleted_at IS NULL AND tagging_status = 'waiting-for-provider'
       AND tagging_error_kind = 'rate-limit'`,
  )?.ends;
  if (stillLimited) rateLimit.restore(Date.parse(stillLimited));
  void taggingChanged(false).then(() => {
    if (!lifetime.signal.aborted) tagger.start();
  });

  // Traffic that carries nothing of the User's, for the Privacy page.
  const modelSource = adapters.embeddingModelSource ?? BUILT_IN_EMBEDDING_MODEL.source;
  const modelHost = new URL(modelSource.baseUrl);
  privacy.traffic.register({
    id: "embedding-model",
    service: {
      id: modelHost.origin,
      name: modelHost.host === "huggingface.co" ? "Hugging Face" : modelHost.host,
    },
    // A model with no files to download (the tests' fake) makes no traffic.
    listed: () => modelSource.files.length > 0,
  });
  const rerankingSource = adapters.rerankingModelSource ?? BUILT_IN_RERANKING_MODEL.source;
  const rerankingHost = new URL(rerankingSource.baseUrl);
  privacy.traffic.register({
    id: "reranking-model",
    service: {
      id: rerankingHost.origin,
      name: rerankingHost.host === "huggingface.co" ? "Hugging Face" : rerankingHost.host,
    },
    // While the built-in reranking model reranks: by default, unless the User chose otherwise.
    listed: () => rerankingSource.files.length > 0 && rerank.usesBuiltIn(),
  });
  const textRecognitionSource =
    adapters.textRecognitionModelSource ?? BUILT_IN_TEXT_RECOGNITION_MODEL.source;
  const textRecognitionHost = new URL(textRecognitionSource.baseUrl);
  privacy.traffic.register({
    id: "text-recognition-model",
    service: {
      id: textRecognitionHost.origin,
      name:
        textRecognitionHost.host === "huggingface.co" ? "Hugging Face" : textRecognitionHost.host,
    },
    // Only a copy that reads scans downloads it.
    listed: () => textRecognitionModel !== undefined && textRecognitionSource.files.length > 0,
  });
  const transcriptionSource = adapters.transcriptionModelSource?.model ?? QWEN3_ASR_0_6B.source;
  const transcriptionHost = new URL(transcriptionSource.baseUrl);
  privacy.traffic.register({
    id: "transcription-model",
    service: {
      id: transcriptionHost.origin,
      name: transcriptionHost.host === "huggingface.co" ? "Hugging Face" : transcriptionHost.host,
    },
    listed: () => transcriber !== undefined && transcriptionSource.files.length > 0,
  });
  if (pythonRuntime) {
    const pythonHost = new URL(pythonRuntime.manifest.url);
    privacy.traffic.register({
      id: "python-runtime",
      service: {
        id: pythonHost.origin,
        name: pythonHost.host === "github.com" ? "GitHub" : pythonHost.host,
      },
    });
  }
  // Any built-in model may come from these instead, and the probe asks hf-mirror.com until our
  // ModelScope copy exists (#1578).
  const modelScopeCopy = modelCopyUrl(modelCopies.modelscope);
  const r2Copy = modelCopyUrl(modelCopies.r2);
  const otherSources: { id: NetworkTrafficId; service: ExternalService }[] = [
    ...(modelScopeCopy
      ? [
          {
            id: "model-source-modelscope" as const,
            service: { id: new URL(modelScopeCopy).origin, name: "ModelScope" },
          },
        ]
      : []),
    {
      id: "model-source-hf-mirror",
      service: { id: "https://hf-mirror.com", name: "hf-mirror.com" },
    },
    ...(r2Copy
      ? [
          {
            id: "model-source-copy" as const,
            service: { id: new URL(r2Copy).origin, name: "IncarnaMind" },
          },
        ]
      : []),
  ];
  for (const { id, service } of otherSources) {
    privacy.traffic.register({ id, service, listed: () => modelSource.files.length > 0 });
  }
  privacy.traffic.register({ id: "ollama-pull", service: OLLAMA_REGISTRY });
  const chatGptSignIn = new URL(
    adapters.chatGptPlan?.authorizeUrl ?? CHATGPT_PLAN_ENDPOINTS.authorizeUrl,
  );
  privacy.traffic.register({
    id: "chatgpt-sign-in",
    service: { id: chatGptSignIn.origin, name: "OpenAI" },
    listed: () => chatGpt.used(),
  });
  if (claudeProfile) {
    const { authorizeUrl, tokenUrl, revokeUrl } = claudeProfile;
    const signInHosts = new Map(
      [authorizeUrl, tokenUrl, revokeUrl]
        .filter((url): url is string => url !== undefined)
        .map((url) => new URL(url))
        .map((url) => [url.origin, url.host]),
    );
    privacy.traffic.register({
      id: "claude-sign-in",
      services: () => [...signInHosts].map(([id, name]) => ({ id, name })),
      listed: () => claudeAccount.used(),
    });
  }
  const copilotHosts = new Map(
    Object.values(copilotProfiles)
      .flatMap((profile) => [
        profile.deviceCodeUrl,
        profile.tokenUrl,
        profile.tokenExchange?.url,
        profile.apiBaseUrl,
        profile.accountUrl,
      ])
      .filter((url): url is string => url !== undefined)
      .map((url) => new URL(url))
      .map((url) => [url.origin, url.host]),
  );
  privacy.traffic.register({
    id: "copilot-sign-in",
    services: () => [...copilotHosts].map(([id, name]) => ({ id, name })),
    listed: () => copilot.used(),
  });
  privacy.traffic.register({
    id: "remote-connectors",
    services: () => connectors.remoteTraffic(),
  });
  const usageSender = adapters.usageData;
  if (usageSender) {
    privacy.traffic.register({
      id: "usage-data",
      service: usageSender.service,
      enabled: () => usageData.status().enabled,
    });
  }
  // Crash reports start now if the User opted in before; otherwise not at all.
  privacy.start();
  // So does usage data: if the User agreed before, or, in a test build, hasn't said no.
  usageData.start();
  const stopTrackingUsage = trackUsage(events, (event) => usageData.record(event), {
    chatProvider: (providerId) => chat.describe(providerId),
    connectorIsRemote: (connectorId) => {
      const connector = connectors.list().find((each) => each.id === connectorId);
      return connector ? connector.transport === "http" : null;
    },
    skillIsBuiltIn: (name) => skills.list().some((skill) => skill.name === name && skill.builtIn),
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    answerStarted: () => modelSpend.answerStarted(),
  });
  usageData.record({ event: "app_opened", fields: { language: settings.get().language } });
  modelSpend.start();
  const dataFlowsRead = newestReads();
  /** After the User allows or revokes a flow: the flows as they are now, and what that changes. */
  const dataFlowsChanged = async () => {
    const newest = dataFlowsRead();
    const flows = await readNewest(
      newest,
      () => consent.listRegistered(),
      () => lifetime.signal.aborted,
    );
    if (lifetime.signal.aborted) return;
    if (newest()) events.emit("dataFlows.changed", flows);
    await readinessChanged();
  };

  connectorsToggled = () => {
    syncChatFlow();
    readinessChanged().catch((error: unknown) => console.error(error));
  };
  // Connectors that are on start with the app.
  connectors.startAll();
  const directory = connectorDirectory(adapters.connectorDirectory);
  const registry = createConnectorRegistry({
    baseUrl: adapters.connectorRegistryUrl ?? REGISTRY.id,
    consent,
    localOnly: () => embedding.localOnly(),
  });
  // Asked only once the User searches, as Find sources' providers are.
  consent.registry.register({
    id: "connector-registry",
    sends: REGISTRY_SENDS,
    services: async () => [],
  });
  const layouts = createLayouts({
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    deleteValue: (key) => settings.deleteDeviceValue(key),
    defaultSidebar: () => {
      const { sidebarHidden, sidebarWidth } = settings.get().device;
      return { hidden: sidebarHidden, width: sidebarWidth };
    },
    mindExists: (mindId) => {
      try {
        minds.get(mindId);
        return true;
      } catch {
        return false;
      }
    },
    documentExists: (documentId) => documents.getMany([documentId]).length > 0,
    canvasExists: (canvasId) => canvases.get(canvasId) !== null,
    changed: (windowId, layout) => events.emit("layout.changed", { windowId, layout }),
    leftEmpty: () => leftEmptyNotes,
  });
  const parts = { db, content, minds, layouts, recentlyDeleted, removeMind, now };
  const leftEmptyNotes = createLeftEmptyNotes(parts, () => ownAiConversations.noteDrafts());
  // The example Mind: its Citations are checked once its Documents have been read.
  const examples = createExamples({
    source: adapters.paths.examples,
    dataDir,
    language: () => settings.get().language,
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    createMind: (title) => {
      const mind = minds.create(parseCreateMindInput({ title }));
      mindsChanged();
      return mind;
    },
    renameMind: (mindId, title) => {
      minds.rename(mindId, title);
      mindsChanged();
    },
    mindTitle: (mindId) => minds.list().find((mind) => mind.id === mindId)?.title ?? "",
    mindExists: (mindId) => minds.list().some((mind) => mind.id === mindId),
    deleteMind: (mindId) => {
      const at = now();
      const deleted = db.transaction(() => {
        const mind = minds.delete(mindId, at);
        content.remove(mind.id, at);
        return mind;
      });
      content.removed(deleted.id, at);
      mindsChanged();
      layouts.closeDeleted();
      void clearMindsFiles?.([deleted.id]);
    },
    restoreMind: (mindId) =>
      recentlyDeleted.restore([{ kind: "mind", id: mindId }], { reopen: true }),
    editMind: (mindId, change) => content.edit(mindId, change),
    linkFolder: (path) => documents.linkedFolders.add(path, true),
    unlinkFolder,
    restoreFolder: (linkedFolderId) => {
      db.transaction(() => {
        const { went } = documents.linkedFolders.restore(linkedFolderId);
        if (went.length > 0) {
          recentlyDeleted.restore(went.map((id) => ({ kind: "document" as const, id })));
        }
      });
    },
    linkedFolderExists: (linkedFolderId) => documents.linkedFolders.has(linkedFolderId),
    documentsIn: (linkedFolderId) => documents.list({ linkedFolderId }),
    mindFolder: (mindId) => minds.get(mindId).folderId,
    now,
    checksRelyOn: (documentIds, exceptMindId) =>
      retention.isRetained("check-result", documentIds, exceptMindId),
    citationsRelyOn: (documentIds, exceptMindId) => {
      const wanted = new Set(documentIds);
      const cited: CitedUnits[] = [];
      eachCitingMind((fragment) => addCitedUnits(fragment, wanted, cited), exceptMindId);
      conversations.addCitedUnits(wanted, cited);
      addOwnAiReplyCitedUnits(db, wanted, cited, adapters.log);
      return cited.length > 0;
    },
    cite: (input) => {
      const hash = documents.currentVersion(input.documentId);
      const units = hash ? documents.pageTexts(input.documentId, hash, null, null) : [];
      const at = locateQuote(units, input.quote, matchingOf(units));
      const checked = recheckCitation(documents, {
        ...input,
        pageFrom: at?.pageFrom ?? null,
        pageTo: at?.pageTo ?? null,
      });
      return at || checked.check !== "found"
        ? checked
        : { ...checked, check: "not-found", checkReason: "quote-not-on-pages" };
    },
    changed: (value) => events.emit("examples.changed", value),
  });
  events.on("document.status", () => examples.documentChanged());
  isExampleDocument = (documentId) => examples.made().documentIds.includes(documentId);
  const firstRun = createFirstRun({
    settings,
    examples,
    usageData,
    hasMinds: () => minds.list().length > 0,
    offered: adapters.setupOnFirstRun !== false,
    settingsChanged,
  });
  bindFoldersLinkedBefore();
  // Started here, not with the rest of the Library, so a Document an earlier version filed as an
  // example's is never worked on again (#1942).
  library.start();
  // A new version of a Document in a Folder: its Minds' cited claims are checked for contradictions (#112).
  checks.startWatching();
  events.on("document.status", (document) => checks.documentChanged(document));
  // Linked folders and single files are compared with the disk, then watched.
  documents.start();

  const ollamaUrl = (input: unknown) => {
    if (input !== undefined && !isRecord(input)) throw new InvalidInputError("Expected an object.");
    return ollamaBaseUrl(input?.baseUrl);
  };
  const ollamaInstalled = async () => (await adapters.ollamaApp?.installed()) ?? false;
  const localServers = adapters.localServers ?? createLocalServers();

  // Transcripts (#136): a Meeting is transcribed on this computer as it records, where this copy can.
  let listMeetings: (() => Meeting[]) | undefined;
  /** See `AnswersOptions.meetingHelp`; set once Meetings are. */
  let meetingHelpOf = (
    _mindId: string,
    _question: { id?: string; text: string },
  ): CallHelpKind | null => null;
  /** See `AnswersOptions.liveTranscript`; set once Meetings are. */
  let liveTranscriptOf = async (
    _mindId: string,
    _question: string,
  ): Promise<LiveTranscript | null> => null;
  /** See `AnswersOptions.noteCall`; set once Meetings are. */
  let noteCallOf = (_mindId: string): { live: boolean; transcript: string | null } | null => null;
  let transcriptSaved = (_meetingId: string) => {};
  // A pass run again at start, by the Meetings' sweep, begins before the notes can hear of it.
  const writtenAtStart: string[] = [];
  let transcriptWritten = (meetingId: string) => {
    writtenAtStart.push(meetingId);
  };
  /** "Transcript · {meeting}", named for its note, in Recently deleted too, in the interface's language. */
  const transcriptName = (meeting: ReturnType<typeof meetingRecord>) => {
    const language = settings.get().language;
    // A voice memo's Mind is named by its note, which is written from the saved Transcript.
    const title =
      (meeting ? (minds.locate(meeting.mindId)?.name ?? "") : "") ||
      (meeting?.kind === "memo"
        ? memoTitle(language, Date.parse(meeting.startedAt ?? meeting.createdAt))
        : "");
    return title
      ? translate(language, "meetings.transcript.name", { meeting: title })
      : translate(language, "meetings.transcript.nameAlone");
  };
  const meetingsChanged = () => {
    if (listMeetings) events.emit("meetings.changed", listMeetings());
  };
  const captureHealth = createCaptureHealth({
    dataDir,
    now,
    log: adapters.log ?? silentLogger,
    changed: meetingsChanged,
  });
  const transcriber = adapters.transcriber;
  const speeds = transcriptionSpeeds(settings);
  const transcriptionModel =
    transcriber &&
    createTranscriptionModel({
      dataDir,
      transcriber,
      sources: modelSources,
      ...(adapters.transcriptionModelSource && { source: adapters.transcriptionModelSource }),
      speed: speeds.read,
      emitStatus: (status) => {
        events.emit("transcriptionModel.status", status);
        meetingsChanged();
      },
      log: adapters.log ?? silentLogger,
    });
  // Where meeting audio is transcribed (#141): this computer, or the cloud service the User chose.
  const cloudTranscription = createCloudTranscription({
    settings,
    secrets,
    consent,
    meter,
    localOnly: () => embedding.localOnly(),
    providerKey: (catalogId) => chat.apiKeyOf(catalogId),
    languages: () => [settings.get().language, ...adapters.systemLanguages()],
    log: adapters.log ?? silentLogger,
    ...(adapters.transcriptionKeyFetch && { fetch: adapters.transcriptionKeyFetch }),
    vadFile: async () => {
      if (!transcriptionModel) throw new Error("This copy can't transcribe.");
      return transcriptionModel.vadFile();
    },
  });
  const speakerModel =
    adapters.speakerSeparator &&
    createSpeakerModel({
      dataDir,
      sources: modelSources,
      ...(adapters.speakerModelSource && { source: adapters.speakerModelSource }),
      log: adapters.log ?? silentLogger,
    });
  const speakerPass =
    adapters.speakerSeparator &&
    speakerModel &&
    createSpeakerPass({
      separator: adapters.speakerSeparator,
      model: speakerModel,
      partsOf: (meetingId) => listParts(meetingFolder(dataDir, meetingId)),
      log: adapters.log ?? silentLogger,
    });
  let loadedInScript: typeof import("./transcription/script").inScript | null = null;
  let scriptLoad: Promise<boolean> | null = null;
  const transcripts =
    transcriber &&
    transcriptionModel &&
    createTranscripts({
      dataDir,
      transcriber,
      model: transcriptionModel,
      timers: paceTimers,
      cloud: cloudTranscription,
      ...(speakerPass && { speakers: speakerPass }),
      documents: {
        add: (meetingId, id, file) => {
          const meeting = meetingRecord(db, meetingId);
          const name = transcriptName(meeting);
          const link = () => linkTranscript(db, meetingId, id);
          if (meeting?.deletedAt) {
            documents.addDeletedTranscript(id, name, file, link, meeting.deletedAt);
            return;
          }
          documents.addSnapshot(id, name, file, link, "transcript");
        },
        check: (path) => documents.check(path),
        checkNow: async (documentId, path) => {
          if (documentId) {
            const staleHash = await documents.refreshSnapshot(documentId, path);
            await processed(documentId, staleHash ?? undefined);
            return;
          }
          await documents.checkNow(path);
        },
        refresh: async (documentId, path, waitForPassages) => {
          const staleHash = await documents.refreshSnapshot(documentId, path);
          if (waitForPassages) await processed(documentId, staleHash ?? undefined);
          return staleHash;
        },
        find: (id) => {
          try {
            return documents.get(id);
          } catch {
            return null;
          }
        },
        setSpeakers: (id, speakers) => {
          const updated = documents.setToldApart(id, speakers);
          if (updated) events.emit("documents.speakersChanged", [updated]);
        },
      },
      partsOf: (meetingId) => listParts(meetingFolder(dataDir, meetingId)),
      audioDeleted: (meetingId) =>
        listMeetings?.().find((each) => each.id === meetingId)?.audio.deletedAt != null,
      decoded: (modelId, decodeMs, audioSeconds) =>
        timings.step("transcribe", modelId, decodeMs, audioSeconds),
      recordSpeed: speeds.record,
      health: captureHealth,
      memo: (meetingId) => isMemo(db, meetingId),
      wordsOf: (meetingId, first) =>
        meetingWords(
          {
            db,
            meetingId,
            userName: settings.get().user.authorName,
            userWords: settings.get().user.meetingWords,
            folderName: (folderId) =>
              library.folders().find((folder) => folder.id === folderId)?.name ?? null,
            folderDocuments: (folderId) => library.treeDocumentIds(folderId),
            attendees: (mindId) => calendars.attendeesOf(mindId),
          },
          first,
        ),
      prepareLineText: () => {
        if (loadedInScript) return Promise.resolve(true);
        scriptLoad ??= import("./transcription/script")
          .then((mod) => {
            loadedInScript = mod.inScript;
            return true;
          })
          .catch((error: unknown) => {
            scriptLoad = null;
            (adapters.log ?? silentLogger).warn("transcript.scriptLoadFailed", {
              error: error instanceof Error ? error.name : "unknown",
            });
            return false;
          });
        return scriptLoad;
      },
      lineText: (text, words) => {
        const spelled = inToldSpelling(text, words);
        return loadedInScript
          ? loadedInScript(spelled, settings.get().chineseScript, words)
          : spelled;
      },
      lineWords: (text, heard, words) =>
        wordsInToldSpelling(text, heard, words).map((word) =>
          loadedInScript ? loadedInScript(word, settings.get().chineseScript, words) : word,
        ),
      purgedPaths: () =>
        db
          .all<{ path: string }>(
            `SELECT path FROM documents
             WHERE kind = 'transcript' AND source_kind = 'data-folder' AND purged_at IS NOT NULL`,
          )
          .map((row) => row.path),
      saved: (meetingId) => transcriptSaved(meetingId),
      written: (meetingId) => transcriptWritten(meetingId),
      changed: meetingsChanged,
      log: adapters.log ?? silentLogger,
    });

  // The shared screen (ADR-0031): one window a recording Meeting reads, in memory only.
  const screenCapture = adapters.screenCapture;
  const screens =
    screenCapture && textRecognitionModel
      ? createSharedScreens({
          capture: screenCapture,
          reader: textRecognitionModel,
          now,
          asks: () => settings.get().device.meetingScreenAsk,
          pictureLimit: () => settings.get().device.meetingScreenPictureLimit,
          providerId: (mindId) => modelInUseIn(mindId)?.providerId ?? null,
          searchLibrary: async (meetingId, text) => {
            const scope = resolveScope(NO_SCOPE, meetingOf(meetingId).mindId);
            const found = await documents.search(text, {
              mode: "keyword",
              limit: 5,
              ...(scope && { documentIds: scope }),
            });
            return found.flatMap((passage) => documents.passage(passage.passageId) ?? []);
          },
          passage(meetingId, passageId) {
            const found = documents.passage(passageId);
            return found &&
              !documents.get(found.documentId).notCited &&
              documents.searchableCount([found.documentId]) > 0 &&
              walledDocument(found.documentId) === walledFolder(meetingOf(meetingId).mindId)
              ? found
              : null;
          },
          changed: meetingsChanged,
          log: adapters.log ?? silentLogger,
        })
      : undefined;
  events.on("textRecognitionModel.status", () => {
    if (screens?.waitingForModel()) meetingsChanged();
  });

  if (transcripts) readsTimedByWriter = (path) => transcripts.timesReads(path);
  transcripts?.dropPurged();
  // Meetings (#135): while audio is being captured, background model work holds back.
  let reviewMeetingChanged = () => {};
  let recording = false;
  let readingHeld = adapters.readingHeldUntil !== undefined;
  if (adapters.readingHeldUntil) {
    documents.hold(true);
    const release = () => {
      readingHeld = false;
      documents.hold(recording);
    };
    adapters.readingHeldUntil.then(release, (error) => {
      console.error("The test's hold on reading ended with an error:", error);
      release();
    });
  }
  const notesReady = createNotesReady({
    db,
    notifications: adapters.notifications,
    language: () => settings.get().language,
    name(mindId) {
      try {
        return mindName(minds.get(mindId));
      } catch {
        return "";
      }
    },
    meetingOf: (mindId) => listMeetings?.().find((each) => each.mindId === mindId),
    shown: mindShown,
    open: (mindId) => events.emit("meetings.notesShown", { mindId }),
  });
  const meetings = createMeetings({
    db,
    dataDir,
    now,
    capture: adapters.audioCapture,
    transcriptVersion: documents.currentVersion,
    writeupTemplateForMind(mindId) {
      const event = calendars.noteEvent(mindId);
      const name = event && calendarTemplate(event);
      return name
        ? (skills.list().find((skill) => skill.name === name && skill.builtIn && skill.enabled)
            ?.id ?? null)
        : null;
    },
    helpForWriteupTemplate(skillId) {
      const template = skills.list().find((skill) => skill.id === skillId && skill.meetingTemplate);
      return helpTemplateForWriteup(template?.builtIn ? template.name : null);
    },
    recorded: () => {
      if (settings.get().device.meetingNoticeAccepted) return;
      const updated = settings.update({ device: { meetingNoticeAccepted: true } });
      // Home's line offering to take notes in calls waits for this, in the window too.
      return () => events.emit("settings.changed", updated);
    },
    systemAudioByDefault: () => settings.get().device.meetingSystemAudio,
    keepAudioByDefault: () => settings.get().device.keepMeetingAudio,
    language: () => settings.get().language,
    createMind: (title, folderId) => {
      const mind = minds.create(parseCreateMindInput({ title, folderId }));
      startInWritingStyle(mind.id);
      mindsChanged();
      return mind;
    },
    mindExists: (mindId) => {
      try {
        minds.get(mindId);
        return true;
      } catch {
        return false;
      }
    },
    removeMind,
    changed: (list) => {
      reviewMeetingChanged();
      events.emit("meetings.changed", list);
    },
    level: (level) => events.emit("meetings.level", level),
    onCapturingChange: (capturing) => {
      background.setRecording(capturing);
      tasks.setRecording(capturing);
      recording = capturing;
      documents.hold(recording || readingHeld);
    },
    ...(transcripts && { transcripts }),
    ...(screens && { screens }),
    health: captureHealth,
    log: adapters.log ?? silentLogger,
  });
  listMeetings = () => meetings.list();
  const meetingOf = (meetingId: string): Meeting => {
    const meeting = meetings.list().find((each) => each.id === meetingId);
    if (!meeting) throw new NotFoundError({ key: "error.meeting.notFound" });
    return meeting;
  };
  noteReadAgain = (mindId) => {
    if (!transcripts || lifetime.signal.aborted) return;
    const meeting = meetings.liveOf(mindId);
    if (meeting) transcripts.noteRead(meeting.id);
  };
  // Calendars (#190): Meetings coming up, and a Note started for one.
  const googleCalendarSecret = adapters.calendarServices?.google?.clientSecret;
  if (googleCalendarSecret) rememberSecret(googleCalendarSecret);
  const calendars = createCalendars({
    db,
    now,
    clock: () => (adapters.now?.() ?? new Date()).getTime(),
    secrets,
    consent,
    localOnly: () => embedding.localOnly(),
    browser: adapters.browser,
    services: adapters.calendarServices ?? {},
    system: adapters.systemCalendar,
    fetch: adapters.calendarFetch ?? globalThis.fetch,
    ...(adapters.calendarSync?.intervalMs !== undefined && {
      intervalMs: adapters.calendarSync.intervalMs,
    }),
    ...(adapters.calendarSync?.retryMs && { retryMs: adapters.calendarSync.retryMs }),
    language: () => settings.get().language,
    createNote: (title) => {
      const mind = minds.create(parseCreateMindInput({ title }));
      startInWritingStyle(mind.id);
      mindsChanged();
      return mind.id;
    },
    noteLive: (mindId) => {
      try {
        minds.get(mindId);
        return true;
      } catch {
        return false;
      }
    },
    changed: (state) => events.emit("calendars.changed", state),
    eventsChanged: () => events.emit("calendarEvents.changed", null),
    log: adapters.log ?? silentLogger,
  });
  calendarsLocalModeChanged = () => calendars.localModeChanged();
  calendars.start();
  // One meeting is one item (#2528): a pair an earlier version left apart is put right first.
  db.transaction(() => {
    for (const { deletedAt, documentIds } of transcriptsApart(db, now())) {
      removeDocuments(documentIds, deletedAt);
    }
  });
  const speakerReview = createMeetingSpeakerReview({
    heardCallAudio: (id) => transcripts?.heardCallAudio(id) ?? true,
    parts: (id) => listParts(meetingFolder(dataDir, id)),
    recording: sourceRecording,
    roomReviewer: adapters.roomSpeakerReviewer,
    now,
    settings,
    cloud: cloudTranscription,
    meeting: meetings.get,
    document: (id) => documents.getMany([id])[0],
    cues: async (doc) => {
      const bytes = await readFile(await documents.filePath(doc.id));
      if (hashBytes(bytes) !== doc.contentHash)
        throw new InvalidInputError({ key: "error.meeting.reviewChanged" });
      return readVtt(bytes.toString("utf8")).cues;
    },
    localOnly: () => embedding.localOnly(),
    lifetime: lifetime.signal,
    request: adapters.transcriptionReviewFetch ?? fetch,
    log: adapters.log ?? silentLogger,
  });
  reviewMeetingChanged = speakerReview.changed;
  transcriptionGateChanged = () => {
    speakerReview.changed();
    void speakerReview.recover();
    return transcripts?.recheckCloud() ?? Promise.resolve();
  };
  /**
   * The Questions typed in each live Meeting's panel (#2925), by id, not words: written again they
   * are its help still, while the same words asked anywhere else, or a button's name pressed after
   * it was typed, are not.
   */
  const typedQuestions = new Map<string, Set<string>>();
  meetingHelpOf = (mindId, question) => {
    const meeting = meetings.liveOf(mindId);
    if (!meeting) return null;
    if (question.id !== undefined && typedQuestions.get(meeting.id)?.has(question.id)) {
      return "question";
    }
    return (
      helpKindsFor(meeting.helpTemplate).find((kind) =>
        LANGUAGES.some((language) => translate(language, helpLabel(kind)) === question.text),
      ) ?? null
    );
  };
  /** The conversation each live Meeting's help went to last: the panel's goes on there. */
  const helpConversations = new Map<string, string>();
  /** The Meeting of a call that records or is paused, whose help this is; never a voice memo's. */
  const liveCall = (meetingId: unknown): Meeting => {
    const meeting = meetings.get(meetingId);
    if (meeting.status !== "recording" && meeting.status !== "paused") {
      throw new InvalidInputError({ key: "error.meeting.notBeingRecorded" });
    }
    if (meeting.kind === "memo") {
      throw new InvalidInputError({ key: "error.meeting.memoHelp" });
    }
    return meeting;
  };
  type AgentPress = ReturnType<typeof prepareAgentPress>;
  interface CallAsk {
    conversationId?: unknown;
    typed?: boolean;
    kind?: MeetingHelpKind;
  }
  /** Each live Meeting's ask under way, which the next waits for: so it goes on in its conversation. */
  const asking = new Map<string, Promise<unknown>>();
  /**
   * Asks `text` from a live call's Mind, in `conversationId`, or where its help went last (a new
   * conversation if that one was deleted), which the next ask goes on in; `typed`, as a question
   * typed in its panel. Once the Meeting's ask before it has begun its Answer, and only while the
   * call is still live.
   */
  const askInCall = (meeting: Meeting, text: string, how: CallAsk = {}) => {
    const pairingId = settings.get().device.meetingCallHelpAgentId;
    const selectedAgent = pairingId ? prepareAgentPress(meeting, pairingId, text, how.kind) : null;
    let ownAgent: AgentPress | null = null;
    const ask = (asking.get(meeting.id) ?? Promise.resolve())
      .then(async () => {
        if (!selectedAgent) ownAgent = await ownCallAgent(liveCall(meeting.id), text, how.kind);
        return askNow(liveCall(meeting.id), text, how, selectedAgent ?? ownAgent);
      })
      .finally(() => (selectedAgent ?? ownAgent)?.close());
    // A failed ask is its caller's to tell; the next one goes on.
    asking.set(
      meeting.id,
      ask.catch(() => undefined),
    );
    return ask;
  };
  const askNow = async (
    meeting: Meeting,
    text: string,
    { conversationId, typed = false, kind }: CallAsk,
    selectedAgent: AgentPress | null,
  ): Promise<ConversationAskResult> => {
    const { folderId } = minds.get(meeting.mindId);
    const kept = (questionId: string) => {
      typedQuestions.set(meeting.id, new Set(typedQuestions.get(meeting.id)).add(questionId));
    };
    const question = (id: unknown): QuestionInput => ({
      ...conversations.parseQuestion({
        conversationId: id,
        text,
        mindId: meeting.mindId,
        scope: folderId ? { folderIds: [folderId], tagIds: [], documentIds: [] } : null,
        model: selectedAgent ? null : modelInUseIn(meeting.mindId),
      }),
      ...(typed && { kept }),
    });
    let asked: QuestionInput;
    if (conversationId !== undefined) asked = question(conversationId);
    else {
      try {
        asked = question(helpConversations.get(meeting.id) ?? null);
      } catch (error) {
        // The conversation it went to last was deleted: a new one.
        if (!(error instanceof NotFoundError)) throw error;
        asked = question(null);
      }
    }
    const result = selectedAgent
      ? await askSelectedCallAgent(meeting, selectedAgent, asked, kind)
      : await answers.askInConversation(asked);
    if (result.asked) helpConversations.set(meeting.id, result.conversation.id);
    return result;
  };
  /** What call help through the User's own AI sends it: the question typed and the speech. */
  const CALL_HELP_SENDS: readonly DataKind[] = ["note-requests", "scoped-passages"];
  /**
   * Whether the User's own AI may answer call help they didn't choose it for: its consent to run in
   * the background, given where they connected it, already covers what call help sends (#3762).
   */
  const ownCallAgentAllowed = (pairing: AgentPairing) =>
    (pairing.client === "claude-code" || pairing.client === "codex") &&
    consent.covers("hosted-agents", serviceOf(pairing), CALL_HELP_SENDS);
  /**
   * With no model set up and no AI chosen for call help, the User's own AI a request at this
   * meeting's Note would run, reading the Note and its Transcript, within the consent it has; it
   * asks nothing (#3762). Null for none: the ask goes on to say a model is needed.
   */
  async function ownCallAgent(
    meeting: Meeting,
    text: string,
    kind?: MeetingHelpKind,
  ): Promise<AgentPress | null> {
    if (!adapters.summarizeWithMeetingAgent || embedding.localOnly()) return null;
    if (settings.get().device.meetingCallHelpAgentId !== null) return null;
    const documentId = meeting.transcript?.documentId ?? undefined;
    // Refused for the AI chosen for call help too: the Transcript is gone or kept from citing.
    if (documentId && liveDocument(documentId)?.notCited !== false) return null;
    const own = agents.askable(meeting.mindId, documentId).filter(ownCallAgentAllowed);
    if (own.length === 0) return null;
    const choice = await chat.answeringModel(modelInUseIn(meeting.mindId) ?? undefined);
    const readiness = await chat.readiness(choice);
    if (readiness.ready || readiness.reason !== "no-provider") return null;
    for (const pairing of own) {
      const client = pairing.client === "codex" ? "codex" : "claude-code";
      if (!((await adapters.ownAi?.installed(client)) ?? true)) continue;
      return prepareAgentPress(meeting, pairing.id, text, kind, false);
    }
    return null;
  }
  /** `chosen`: the AI the User chose for call help; otherwise their own AI it falls back to. */
  function prepareAgentPress(
    meeting: Meeting,
    pairingId: string,
    text: string,
    kind?: MeetingHelpKind,
    chosen = true,
  ) {
    const documentId = meeting.transcript?.documentId ?? null;
    const selectedClient = () => {
      const document = documentId ? liveDocument(documentId) : undefined;
      const current = meetings.list().find((each) => each.id === meeting.id);
      const callHelpAgent = settings.get().device.meetingCallHelpAgentId;
      if (
        !current ||
        (current.status !== "recording" && current.status !== "paused") ||
        current.mindId !== meeting.mindId ||
        (current.transcript?.documentId ?? null) !== documentId ||
        callHelpAgent !== (chosen ? pairingId : null) ||
        (documentId && (!document || document.notCited))
      )
        return null;
      const pairing = agents
        .askable(current.mindId, documentId ?? undefined)
        .find((each) => each.id === pairingId);
      if (!pairing) return null;
      if (chosen && consent.takenBack("hosted-agents", serviceOf(pairing)))
        return "consent" as const;
      if (!chosen && !ownCallAgentAllowed(pairing)) return null;
      return pairing.client === "claude-code" || pairing.client === "codex" ? pairing.client : null;
    };
    const client = selectedClient();
    const run = adapters.summarizeWithMeetingAgent;
    if (client === "consent") throw agentHelp.deniedCallHelpConsent();
    if (!client || !run) throw agentHelp.deniedCallHelp();
    const request = agentHelp.prepareCallHelp(
      documentId ? (transcripts?.confirmedCues(meeting.id) ?? []) : [],
      text,
      kind ?? "question",
      meeting.transcript?.partials ?? [],
    );
    return {
      pairingId,
      documentId,
      client,
      request,
      run,
      ...agentHelp.watchCallHelpAccess(events, lifetime.signal, documentId, () => {
        const nowClient = selectedClient();
        return nowClient === "consent" ? "consent" : nowClient === client;
      }),
    } as const;
  }
  async function askSelectedCallAgent(
    meeting: Meeting,
    { pairingId, documentId, request, signal, run, client, check }: AgentPress,
    question: QuestionInput,
    kind?: MeetingHelpKind,
  ): Promise<ConversationAskResult> {
    try {
      const sentAt = now();
      check();
      signal.throwIfAborted();
      const reply = await agentHelp.answerWithMeetingAgent({
        request,
        client,
        run,
        signal,
        insufficient: translate(settings.get().language, "meetings.help.agent.insufficient"),
        async cite(sources) {
          if (!documentId) return [];
          const version = await transcripts?.refresh(meeting.id);
          signal.throwIfAborted();
          const indexed = await transcriptCues(documentId, version ?? undefined);
          return sources.map((source) => {
            const matches = indexed.filter(
              (cue) =>
                cue.target === cueTarget(source.startMs, source.endMs) && cue.text === source.text,
            );
            const [cue] = matches;
            return cue && matches.length === 1
              ? citing.citeUnit(cue.passageId, cue.text, cue.page, cue.at)
              : null;
          });
        },
      });
      check();
      signal.throwIfAborted();
      const { turn, answer } = db.transaction(() => {
        const { turn } = conversations.add(
          {
            ...question,
            scope: documentId ? { folderIds: [], tagIds: [], documentIds: [documentId] } : null,
            model: null,
          },
          null,
          null,
          undefined,
          kind ?? null,
        );
        const answer = conversations.writeAnswer(turn.answer.id, {
          text: reply.text,
          citations: reply.citations,
          figures: [],
          analyses: [],
          toolCalls: [],
          support: null,
          textOrigin: null,
          read: null,
          steps: {
            sentAt: reply.sent ? sentAt : null,
            finishedAt: now(),
            phases: [],
            reasoning: null,
            meetingHelpAgent: { meetingId: meeting.id, pairingId, client },
            ...(kind && { pressed: kind }),
          },
          outcome: { status: "done", error: null },
        });
        return { turn, answer };
      });
      question.kept?.(turn.question.id);
      publishConversation({ ...turn, answer: answer ?? turn.answer });
      return {
        asked: true,
        conversation: turn.conversation,
        questionId: turn.question.id,
        answerId: turn.answer.id,
      };
    } catch (error) {
      if (signal.aborted) {
        throw signal.reason instanceof InvalidInputError
          ? signal.reason
          : agentHelp.deniedCallHelp();
      }
      if (error instanceof InvalidInputError) throw error;
      (adapters.log ?? silentLogger).warn("meeting.callHelpAgentFailed", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      throw new InvalidInputError({ key: "error.meeting.callHelpAgentFailed" });
    }
  }

  const askMeetingHelp = async (given: unknown): Promise<ConversationAskResult> => {
    const input = isRecord(given) ? given : {};
    const meeting = liveCall(input.meetingId);
    const { kind } = input;
    if (!isMeetingHelpKind(kind) || !helpKindsFor(meeting.helpTemplate).includes(kind)) {
      throw new InvalidInputError({ key: "error.meeting.helpButton" });
    }
    const result = await askInCall(meeting, translate(settings.get().language, helpLabel(kind)), {
      conversationId: input.conversationId,
      kind,
    });
    if (result.asked) {
      const from = HEARD_FROM[kind];
      const newest = (speaker?: string) => transcripts?.newestLine(meeting.id, speaker) ?? null;
      meetings.helped(meeting.id, {
        kind,
        question: null,
        conversationId: result.conversation.id,
        answerId: result.answerId,
        heard:
          from === undefined
            ? null
            : from === "anyone"
              ? newest()
              : (newest(from === "me" ? SPEAKER_ME : SPEAKER_THEM) ?? newest()),
      });
    }
    return result;
  };
  const askMeetingQuestion = async (given: unknown): Promise<ConversationAskResult> => {
    const input = isRecord(given) ? given : {};
    const meeting = liveCall(input.meetingId);
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (text === "") throw new InvalidInputError({ key: "error.meeting.questionEmpty" });
    const result = await askInCall(meeting, text, { typed: true });
    if (result.asked) {
      meetings.helped(meeting.id, {
        kind: "question",
        question: text,
        conversationId: result.conversation.id,
        answerId: result.answerId,
        heard: null,
      });
    }
    return result;
  };
  /**
   * Resolves once a Document is no longer queued or being read, at `version` when given, or is
   * removed; `ms` null waits as long as it takes.
   */
  const settled = (documentId: string, ms: number | null, version?: string, staleHash?: string) =>
    new Promise<void>((resolve) => {
      const waiting = (document: Pick<Document, "status" | "contentHash" | "fileStatus">) =>
        document.fileStatus === "available" &&
        (document.status === "queued" ||
          document.status === "extracting" ||
          (document.status !== "failed" &&
            ((version !== undefined && document.contentHash !== version) ||
              (staleHash !== undefined && document.contentHash === staleHash))));
      let document: Document | null = null;
      try {
        document = documents.get(documentId);
      } catch {
        // Deleted meanwhile: there is nothing to wait for.
      }
      if (!document || !waiting(document)) {
        resolve();
        return;
      }
      const done = () => {
        if (timer !== null) clearTimeout(timer);
        for (const stop of stops) stop();
        resolve();
      };
      const timer = ms === null ? null : setTimeout(done, ms);
      const stops = [
        events.on("document.status", (changed) => {
          if (changed.id === documentId && !waiting(changed)) done();
        }),
        // A Document removed, with its Note or its Folder, has no status again (#1741).
        events.on("documents.removed", (ids) => {
          if (ids.includes(documentId)) done();
        }),
      ];
    });
  /** Resolves once a Document's newest version has its Passages, or after `ms` with the last version's. */
  const extracted = (documentId: string, ms: number, staleHash?: string) =>
    settled(documentId, ms, undefined, staleHash);
  /** Resolves once a Document's newest version is read: its Passages are then the file's text. */
  const processed = (documentId: string, staleHash?: string) =>
    settled(documentId, null, undefined, staleHash);
  /**
   * Where a Meeting's claims are checked: the Search scope the User chose for its Note, else the
   * Note's Folder, never every Document by default. Null: a Note in no Folder, with none chosen,
   * whose claims aren't checked (#2306). `scope` null: every Document, chosen.
   */
  const claimScope = (mindId: string): { scope: SearchScope | null } | null => {
    const { folderId } = minds.get(mindId);
    const chosen = content.readSettings(mindId, mindScopeIn);
    if (chosen === null) return folderId === null ? null : { scope: folderScope(folderId) };
    if (hasSearchScope(chosen)) return { scope: constrainedScope(chosen, mindId) };
    const wall = walledFolderId(folderId);
    return { scope: wall === null ? null : folderScope(wall) };
  };
  async function transcriptCues(documentId: string, expected?: string) {
    await extracted(documentId, LIVE_TRANSCRIPT_WAIT_MS, expected);
    const version = documents.currentVersion(documentId);
    if (!version) return [];
    const passages = await documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
    const covering = (page: number) =>
      passages.filter(
        (passage) =>
          passage.pageFrom !== null &&
          passage.pageTo !== null &&
          page >= passage.pageFrom &&
          page <= passage.pageTo,
      );
    const cues: (MemoCue & { target: string })[] = [];
    for (const unit of documents.pageTexts(documentId, version, null, null)) {
      if (unit.page === null) continue;
      const candidates = covering(unit.page);
      const [first] = candidates;
      if (!first) continue;
      for (const anchor of unit.anchors ?? []) {
        const text = unit.text.slice(anchor.start, anchor.end);
        // A Passage's pages can cover the Unit while its text holds only part of it (#2031).
        const passage = candidates.find((each) => each.text.includes(text)) ?? first;
        cues.push({
          target: anchor.target,
          text,
          passageId: passage.passageId,
          page: unit.page,
          at: { start: anchor.start, end: anchor.end },
        });
      }
    }
    return cues;
  }
  /** A saved Transcript's Passages once its newest lines are read, or after a short wait. */
  const savedTranscript = async (documentId: string) => {
    const meeting = meetings.list().find((each) => each.transcript?.documentId === documentId);
    const version = meeting ? await transcripts?.refresh(meeting.id) : null;
    await extracted(documentId, LIVE_TRANSCRIPT_WAIT_MS, version ?? undefined);
    return documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
  };
  const meetingNotesContext = createMeetingNotesContext({
    listMeetings: () => meetings.list(),
    isLive: (meeting) => isLive(meeting),
    documentName: (documentId) => {
      const [transcript] = documents.getMany([documentId]);
      return transcript ? displayName(transcript) : null;
    },
    listSkills: () => skills.list(),
    skillDraft: (skillId) => skills.draftOf(skillId),
    passagesOf: savedTranscript,
    language: () => settings.get().language,
  });
  const meetingWriteupTemplate = meetingNotesContext.writeupTemplate;
  /** See `OwnAiConversations.runsOn`; set once the Notes' conversations are. */
  let ownAiRunsOn = async (_mindId: string): Promise<AgentPairing | null> => null;
  // After Stop, the notes filled in from the Transcript (#142), on the Answers route.
  const meetingFill = createMeetingFill({
    localOnly: () => embedding.localOnly(),
    notesAgentId: () => settings.get().device.meetingNotesAgentId,
    content,
    meetings,
    userName: () => settings.get().user.authorName,
    writeupTemplate: meetingWriteupTemplate,
    transcript: async (documentId) => {
      const passages = await savedTranscript(documentId);
      // Passages overlap for search: sent whole, the model read two lines in five twice (#3151).
      return adapters.notesLinesRepeated?.() ? passages : withoutOverlap(passages);
    },
    said: ({ documentId, contentHash, pageFrom, pageTo, text }) =>
      saidBetween(text, documents.pageTexts(documentId, contentHash, pageFrom, pageTo)),
    async route(mindId) {
      const language = settings.get().language;
      // Filling in never picks a cloud service for a Note whose own model, on this computer, is gone (#2853).
      if (chat.waitsForRemovedModel(ownModelIn(mindId))) {
        return {
          problem: {
            kind: "model-removed",
            message: reasonAlone(language, "meetings.fill.problem.modelRemoved"),
          },
        };
      }
      const choice = await chat.answeringModel(modelInUseIn(mindId) ?? undefined);
      const readiness = await chat.readiness(choice);
      // Filling in never asks: a service the User hasn't allowed yet waits for an Answer to ask.
      if (
        (readiness.ready && readiness.consent === "needed") ||
        (!readiness.ready && readiness.reason === "consent-declined")
      ) {
        const service = readiness.provider.service?.name ?? readiness.provider.kind;
        const serviceId = readiness.provider.service?.id;
        return {
          problem: {
            kind: "not-allowed",
            message: reasonAlone(language, "meetings.fill.problem.notAllowed", { service }),
            service,
            ...(serviceId && { serviceId, flow: "chat" as const }),
          },
        };
      }
      if (!readiness.ready) {
        if (readiness.reason === "local-mode") {
          return {
            problem: {
              kind: "local-mode",
              message: reasonAlone(language, "meetings.fill.problem.localMode"),
            },
          };
        }
        const noModel = {
          kind: "no-model" as const,
          message: reasonAlone(language, "meetings.fill.problem.noModel"),
        };
        if (readiness.reason !== "no-provider") return { problem: noModel };
        // Write notes runs the User's own AI as the Note's input does, on one that runs here in the
        // background first; one asked only in its own app keeps its link (ADR-0034). Never one that
        // doesn't read this Note: the line says so instead (#3762).
        const agentId =
          settings.get().device.meetingNotesAgentId ??
          ((await ownAiRunsOn(mindId)) ?? agents.askable(mindId)[0])?.id;
        if (agentId) return { agentId, problem: noModel };
        const connected = agents.askable(null);
        const away = connected.find((each) => each.client === "claude-code") ?? connected[0];
        if (!away) return { problem: noModel };
        return {
          problem: {
            ...noModel,
            message: reasonAlone(language, "meetings.fill.problem.agentUnreached", {
              agent: away.name,
            }),
            agent: away.name,
          },
        };
      }
      const model = { providerId: readiness.provider.id, modelId: readiness.modelId };
      const prepared = await chat.prepareModel(model, "chat", undefined, { background: true });
      return {
        model,
        local: chat.metered(model)?.billing === "free",
        windowTokens: prepared.window?.tokens ?? null,
      };
    },
    answers,
    checkable({ mindId, transcriptId }) {
      const place = claimScope(mindId);
      if (!place) return false;
      // Read as the check reads it, so the two never disagree on whether there is anything.
      const scope = evidence.scope(mindId, scopeDocuments(place.scope), {
        documentIds: [transcriptId],
      });
      return documents.searchableCount(scope.documentIds ?? undefined) > 0;
    },
    async supports({ claim, mindId, transcriptId, model, signal }) {
      const place = claimScope(mindId);
      // With no scope the fill never asks (`checkable`), and nothing is listed.
      if (!place) return true;
      const result = await checks.checkClaim(
        {
          claim,
          scope: place.scope,
          mindId,
          checked: { documentIds: [transcriptId] },
          model,
        },
        signal,
        { background: true },
      );
      return result.verdict === "supported";
    },
    citeUnit: (passageId, quote, page, at) => citing.citeUnit(passageId, quote, page, at),
    cues: transcriptCues,
    checkpoint: (mindId) => checkpoints.save(mindId, "enhance"),
    startsBeforeSpeakers: () => adapters.notesBeforeSpeakers?.() ?? true,
    language: () => settings.get().language,
    filled: notesReady.filled,
    log: adapters.log ?? silentLogger,
  });
  transcriptSaved = (meetingId) => meetingFill.transcriptSaved(meetingId);
  transcriptWritten = (meetingId) => meetingFill.transcriptWritten(meetingId);
  syncMeetingTemplate = (mindId) => meetingFill.syncOwnAiTemplate(mindId);
  meetingFill.resume();
  for (const meetingId of writtenAtStart.splice(0)) meetingFill.transcriptWritten(meetingId);
  /**
   * The line typed in the call-help panel's field and not sent, by Meeting (#2925): in memory only,
   * as the User's half-typed text, so the panel going or the recording stopping never drops it.
   */
  const quickNoteDrafts = new Map<string, { text: string; atMs: number | null }>();

  const linesOf = (text: unknown): string[] =>
    typeof text === "string"
      ? text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      : [];

  const noteTimeOf = (atMs: unknown): number | null => {
    if (atMs === null) return null;
    if (typeof atMs !== "number" || !Number.isFinite(atMs) || atMs < 0) {
      throw new InvalidInputError({ key: "error.meeting.quickNoteTime" });
    }
    return atMs;
  };

  const recordsOrPaused = (meeting: Meeting) =>
    meeting.status === "recording" || meeting.status === "paused";

  /** A quick note's lines at the end of a live Meeting's Note, its time capped at the Meeting's now. */
  const writeQuickNote = (meeting: Meeting, lines: readonly string[], atMs: number | null) => {
    const time = atMs === null ? null : Math.min(atMs, meetingTimeAt(meeting, Date.parse(now())));
    const added = noteAdding.addLines(meeting.mindId, lines, time);
    // Forgotten only once it is in: a Note that refused it leaves it for the next try.
    quickNoteDrafts.delete(meeting.id);
    return added;
  };

  /** The Meeting's unsent line, if it has one, into its Note as a quick note; null with none. */
  const addQuickNoteDraft = (meetingId: string): AddedToNote | null => {
    const draft = quickNoteDrafts.get(meetingId);
    if (!draft) return null;
    const meeting = meetings.get(meetingId);
    if (recordsOrPaused(meeting)) return writeQuickNote(meeting, linesOf(draft.text), draft.atMs);
    quickNoteDrafts.delete(meetingId);
    return null;
  };

  /** Before a recording ends: a Note that can't take the line doesn't keep the Meeting from stopping. */
  const keepUnsentLine = (meetingId: string) => {
    try {
      addQuickNoteDraft(meetingId);
    } catch (error) {
      (adapters.log ?? silentLogger).warn("meeting.quickNoteDraftLost", {
        meetingId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /**
   * Stop: a line left unsent in the call-help panel goes into the Note first, then the notes wait
   * for the Transcript, and are filled in from it (#142).
   */
  const stopMeeting = (meetingId: unknown): Meeting => {
    if (typeof meetingId === "string") keepUnsentLine(meetingId);
    const stopped = meetings.stop(meetingId);
    meetingFill.stopped(stopped.id);
    return meetings.get(stopped.id);
  };

  /** Resume, after a pause or after Stop (#3762): what that Stop began for the notes stops. */
  const resumeMeeting = (meetingId: unknown): Meeting => {
    const afterStop = meetings.get(meetingId).status === "stopped";
    const resumed = meetings.resume(meetingId);
    if (!afterStop) return resumed;
    meetingFill.resumed(resumed.id);
    return meetings.get(resumed.id);
  };

  const isLive = (meeting: Meeting) =>
    meeting.status === "recording" || meeting.status === "paused";
  const recordOffer = (mindId?: string) => {
    const existing = mindId ? meetings.list().find((meeting) => meeting.mindId === mindId) : null;
    const meeting = existing ?? meetings.create(mindId ? { mindId } : {});
    layouts.change("main", {
      type: "open",
      item: { kind: "mind", mindId: meeting.mindId },
      where: { in: "group" },
    });
    return meetings.start({ meetingId: meeting.id }).id;
  };
  const liveCalls = (list: readonly Meeting[]) =>
    new Map(
      list
        .filter(isLive)
        .map(
          ({ id, kind, transcript }) =>
            [id, kind === "meeting" ? transcript?.documentId : null] as const,
        ),
    );
  let liveMeetings = liveCalls(meetings.list());
  const meetingOffers = createMeetingOffers({
    watcher: adapters.callWatcher,
    watching: () => settings.get().device.callOffers && adapters.audioCapture !== undefined,
    allowed: (app) => offerAllowed(settings.get().device, { kind: "call", app }),
    calendarAllowed: () =>
      adapters.audioCapture !== undefined &&
      offerAllowed(settings.get().device, { kind: "calendar" }),
    calendarEvents: calendars.reminderEvents,
    markCalendarReminderSeen: calendars.markReminderSeen,
    busy: () => liveMeetings.size > 0,
    live: (meetingId) => liveMeetings.has(meetingId),
    record: () => recordOffer(),
    recordCalendar: (eventId) => {
      const { mindId, joinUrl } = calendars.takeReminderNotes(eventId);
      return { meetingId: recordOffer(mindId), joinUrl };
    },
    stop: (meetingId) => {
      stopMeeting(meetingId);
    },
    changed: (offers) => events.emit("meetings.offers", offers),
    newId: () => crypto.randomUUID(),
    now: () => adapters.now?.() ?? new Date(),
    log: adapters.log ?? silentLogger,
  });
  events.on("settings.changed", () => meetingOffers.refresh());
  events.on("meetings.changed", (list) => {
    liveMeetings = liveCalls(list);
    meetingOffers.refresh();
  });
  events.on("calendarEvents.changed", () => meetingOffers.refresh());
  meetingOffers.refresh();
  const loginItemState = (): OpenAtLogin =>
    adapters.loginItem?.get() ?? { supported: false, on: false, needsApproval: false };

  noteCallOf = (mindId) => {
    const meeting = meetings
      .list()
      .find((each) => each.kind === "meeting" && each.mindId === mindId);
    return meeting
      ? {
          live: meeting.status === "recording" || meeting.status === "paused",
          transcript: meeting.transcript?.documentId ?? null,
        }
      : null;
  };
  liveTranscriptOf = async (mindId, question) => {
    // A voice memo's speech isn't a call's: no Question listens to it (#1568).
    const meeting = meetings
      .list()
      .find(
        (each) =>
          each.kind === "meeting" &&
          each.mindId === mindId &&
          (each.status === "recording" || each.status === "paused"),
      );
    if (!meeting) return null;
    const screen = screens?.forQuestion(meeting.id, question);
    const documentId = meeting.transcript?.documentId;
    if (!documentId || !transcripts) {
      return {
        passages: [],
        behind: isBehind(meeting),
        screen,
        unconfirmed: meeting.transcript?.partials ?? [],
      };
    }
    const staleHash = await transcripts.refresh(meeting.id);
    await extracted(documentId, LIVE_TRANSCRIPT_WAIT_MS, staleHash ?? undefined);
    const now = meetings.list().find((each) => each.id === meeting.id) ?? meeting;
    return assembleLiveTranscript({
      documentId,
      staleHash,
      document: liveDocument(documentId) ?? null,
      passages: () => documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER),
      pageTexts: (hash) => documents.pageTexts(documentId, hash, null, null),
      confirmedCues: () => transcripts.confirmedCues(meeting.id),
      behind: isBehind(now),
      screen,
      unconfirmed: now.transcript?.partials ?? [],
    });
  };

  // Outside agents (#351): the User's own agent, paired in Settings, reads its Folders over the
  // socket and gets Citations IncarnaMind minted and checked. Off until the User turns it on.
  const { home } = adapters.paths;
  const agentChanges = createOwnChanges(content, () => crypto.randomUUID());
  // Files outside agents hand over (#3412), each version checked as "Check someone else's file".
  const handOver = createHandOver({
    store: handedFiles,
    dataDir,
    now,
    newId: () => crypto.randomUUID(),
    addHanded: (id, name, file, kind) => {
      const added = documents.addHanded(id, name, file, kind);
      aiOutputs.notify();
      return added;
    },
    readAgain: (path) => documents.checkNow(path),
    placeOf: (path) => documents.placeOf(path),
    filedIn: (documentId) => library.folderOfDocument(documentId),
    filedOnArrival: (path) => boundFolderAt(path),
    document: (documentId) => documents.get(documentId),
    liveDocument: (documentId) => documents.getMany([documentId]).length > 0,
    // What reading the file sets is left out: the Tags automatic tagging gives, the reference fields
    // read from the file. Everything the User sets is in.
    shapeOf: (documentId) => {
      const document = documents.get(documentId);
      const { reference } = document;
      return {
        name: document.name,
        rest: JSON.stringify({
          folderId: library.folderOfDocument(documentId),
          tags: document.tags
            .filter((tag) => tag.source === "user")
            .map((tag) => tag.tagId)
            .sort(),
          notCited: document.notCited,
          readHiddenSheets: document.readHiddenSheets,
          reference: referenceFieldOrder
            .filter((field) => (reference?.sources[field] ?? "file") !== "file")
            .map((field) => [field, reference?.fields[field]]),
          lookedUpAt: reference?.lookedUpAt ?? null,
          // The User can change an annotation's colour and note, not where it is.
          annotations: [...annotations.list(documentId)]
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((each) => [each.id, each.colour, each.note]),
        }),
      };
    },
    contentHashInUse: (hash, except, withExports) =>
      withExports
        ? documents.contentHashInUse(hash, except)
        : documents
            .list()
            .some(
              (document) =>
                document.contentHash === hash &&
                document.id !== except &&
                document.ownFile?.kind !== "export",
            ),
    dropPurged: () => documents.dropPurged(),
    discard: async ({ documentIds, mindIds, copies }) => {
      const at = now();
      // One the User sent to Recently deleted meanwhile is there already, and goes for good too.
      const liveDocuments = documentIds.filter((id) => liveDocument(id) !== undefined);
      if (liveDocuments.length > 0) documents.delete(liveDocuments, at);
      const liveMinds = new Set(minds.list().map((mind) => mind.id));
      const noteMindIds: string[] = [];
      for (const mindId of mindIds) {
        if (fileCheckIdOf(mindId) !== null) fileChecks.discard(mindId);
        else {
          noteMindIds.push(mindId);
          if (liveMinds.has(mindId)) removeMind(mindId, at, false);
        }
      }
      if (noteMindIds.length > 0) await clearMindsFiles?.(noteMindIds);
      const refs = [
        ...documentIds.map((id) => ({ kind: "document", id })),
        ...noteMindIds.map((id) => ({ kind: "mind", id })),
      ];
      if (refs.length > 0) recentlyDeleted.deletePermanently(refs);
      // A Word file's check Note keeps the package it was read from, as an imported Note does.
      await Promise.all([wordImports.dropPurged(), documents.dropPurged(copies)]);
    },
    readKept: async (path) => new Uint8Array(await readFile(path)),
    // In the hand-overs' turn: a freed version number's copy and file are written there again.
    startUp: async (keep) => {
      await Promise.all([
        documents.dropPurged().catch((error: unknown) => console.error(error)),
        dropTakenBackCopies({
          db,
          dataDir,
          keep,
          signal: lifetime.signal,
          reportError: (error) => console.error(error),
        }),
      ]);
    },
    signal: lifetime.signal,
    setNotCited: (documentId, notCited) => void documents.setNotCited(documentId, notCited),
    announceDocument: (documentId) => documents.announce(documentId),
    rename: (documentId, name) => void documents.rename(documentId, name),
    assign: (documentId, folderId) => void library.assign(documentId, folderId),
    makeCheck: (input) => inFlow("verify", () => checks.makeCheck(input)),
    checkUnasked: (mindId, options) => inFlow("verify", () => checks.checkUnasked(mindId, options)),
    mindTitle: (mindId) => (fileCheckIdOf(mindId) === null ? minds.get(mindId).title : ""),
    noteAt: (mindId) => {
      // A version's check kept with the file has no name, Folder or words of its own to change.
      if (fileCheckIdOf(mindId) !== null) {
        return fileChecks.ofTarget(mindId)
          ? { title: "", folderId: null, content: "", kept: false }
          : null;
      }
      const note = minds.list().find((each) => each.id === mindId);
      if (!note) return null;
      return {
        title: note.title,
        folderId: note.folderId,
        content: hashBytes(new TextEncoder().encode(content.peek(mindId, contentWithoutChecks))),
        kept: content.peek(mindId, keepsAView),
      };
    },
    nameMind: (mindId, title) => minds.rename(mindId, title),
    notesChanged: () => mindsChanged(),
    marks: (mindId, reach) => {
      const { needLook, ...marks } = handedMarks(mindId, reach);
      return { ...marks, needLook: needLook.map(({ checkId: _, ...claim }) => claim) };
    },
    say: (key, params) => translate(settings.get().language, key, params),
    language: () => settings.get().language,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    checksWritten: () => settings.get().user.checkAssistantWrites,
    log: adapters.log ?? silentLogger,
  });

  const keptDecks = createKeptDecks({ db, dataDir, now });
  const documentLive = (documentId: string) =>
    db.get("SELECT 1 AS one FROM documents WHERE id = ? AND purged_at IS NULL", [documentId]) !==
    undefined;
  keptDecks
    .dropGone(documentLive, Date.now())
    .catch((error: unknown) => console.error("The kept decks couldn't be tidied.", error));
  const deckFiles = {
    ...createNodeDeckFiles({
      detectDataless: adapters.linkedFolders?.detectDatalessFiles ?? platform === "darwin",
    }),
    ...adapters.deckFiles,
  };
  const appDeckWrites = new Map<string, Map<string, Set<string>>>();
  const recordAppDeckWrite = (documentId: string, fromHash: string, toHash: string) => {
    if (fromHash === toHash) return;
    let edges = appDeckWrites.get(documentId);
    if (!edges) {
      edges = new Map();
      appDeckWrites.set(documentId, edges);
    }
    let next = edges.get(fromHash);
    if (!next) {
      next = new Set();
      edges.set(fromHash, next);
    }
    next.add(toHash);
    if (edges.size > 64) {
      const oldest = edges.keys().next().value;
      if (oldest !== undefined) edges.delete(oldest);
    }
  };
  const isAppOwnDeckChange = (documentId: string, fromHash: string, toHash: string): boolean => {
    if (fromHash === toHash) return true;
    const edges = appDeckWrites.get(documentId);
    if (!edges) return false;
    const seen = new Set<string>([fromHash]);
    const queue = [fromHash];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      const targets = edges.get(current);
      if (!targets) continue;
      if (targets.has(toHash)) return true;
      for (const next of targets) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  };
  const deckPlaces: DeckPlaceDeps = {
    dataDir,
    document: (documentId) => documents.get(documentId),
    pathOf: (documentId) => documents.pathEvenDeleted(documentId),
    readAgain: (path) => documents.checkNow(path),
    documentAt: (path) => documents.placeOf(path).documentId,
    addFile: async (path, folderId) => {
      const added = await addDocuments([path], folderId === null ? {} : { groupId: folderId });
      const [document] = added.documents;
      if (!document) throw new Error(`The Library skipped it: ${added.skipped[0]?.reason}.`);
      return document.id;
    },
    folderOf: (documentId) => library.folderOfDocument(documentId),
    inLinkedFolder: (path) => documents.placeOf(path).linkedFolderId !== null,
    save: (file) => outputs.save(file),
    handed: handedFiles,
    kept: keptDecks,
    inHandOverTurn: (run) => handOver.inTurn(run),
    onWritten: recordAppDeckWrite,
    files: deckFiles,
    platform,
    now,
    newId: () => crypto.randomUUID(),
  };
  const readDeck = async (documentId: string, shown?: string, shownBytes?: Uint8Array) => {
    const path = documents.pathEvenDeleted(documentId);
    const info = await deckFiles.stat(path).catch(() => null);
    const cloud = await deckFiles.isCloudPlaceholder(path, info);
    if (!cloud && info !== null) {
      try {
        // Through `documents.filePath` so `library.check` records an external save even without a watcher.
        const currentPath = await documents.filePath(documentId);
        return await deckFiles.readFile(currentPath);
      } catch {
        // File vanished, became unavailable, or was exclusively locked between stat and read: fall back below.
      }
    }
    if (
      shownBytes &&
      shown &&
      hashBytes(shownBytes) === shown &&
      documents.get(documentId).contentHash === shown
    ) {
      return shownBytes;
    }
    if (cloud) {
      throw new TranslatableError({
        key: "error.deck.unwritable.cloud",
        values: { name: basename(path) },
      });
    }
    return await deckFiles.readFile(await documents.filePath(documentId));
  };
  const deckSittings = createDeckSittings({
    read: readDeck,
    placeFor: (documentId, bytes) => deckPlaceFor(deckPlaces, documentId, bytes),
    copyBeside: async (documentId, bytes, unasked) => {
      const copy = await copyBeside(deckPlaces, documentId, bytes, unasked);
      return {
        documentId: copy.documentId,
        saved: {
          kind: "copy",
          name: copy.file.name,
          path: copy.file.path,
          inDefaultFolder: copy.file.inDefaultFolder,
          beside: copy.beside,
        },
        place: copy.place,
      };
    },
    newId: () => crypto.randomUUID(),
    nameOf: (documentId) => basename(documents.pathEvenDeleted(documentId)),
    folderNameOf: (documentId) => basename(dirname(documents.pathEvenDeleted(documentId))),
  });

  const deckUndoDir = join(dataDir, "deck-proposal-undos");
  const deckUndoLog = adapters.log ?? silentLogger;
  const logDeckUndoError = (event: string, error: unknown) => {
    deckUndoLog.error(event, {
      folder: basename(deckUndoDir),
      error: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message : String(error),
    });
  };
  // Proposal Undo snapshots don't survive restart; clear any leftover directory from an earlier run.
  const deckUndoCleared = rm(deckUndoDir, { recursive: true, force: true }).catch(
    (error: unknown) => {
      logDeckUndoError("deck.proposalUndo.clearFailed", error);
    },
  );
  const deckUndoPath = (undoId: string): string => {
    if (!/^[0-9a-f-]+$/i.test(undoId)) {
      throw new InvalidInputError({ key: "error.deck.proposalUndoMissing" });
    }
    return join(deckUndoDir, `${undoId}.pptx`);
  };
  const writeDeckTarget = async (
    place: ReturnType<typeof deckPlaceFor>,
    documentId: string,
    nextBytes: Uint8Array,
  ) => {
    const written = await place.write(nextBytes);
    if (written.kind === "changed") {
      throw new TranslatableError({ key: "error.deck.changed" });
    }
    if (written.kind === "unwritable") {
      throw new TranslatableError({
        key: `error.deck.unwritable.${written.why}`,
        values: { name: written.name, folder: written.folder ?? "" },
      });
    }
    deckSittings.endOn(documentId);
    return { documentId: written.documentId, saved: written.saved };
  };

  const deckProposals = createDeckProposals({
    read: (documentId) => readDeck(documentId),
    inDocumentTurn: (documentId, run) => deckSittings.inDocumentTurn(documentId, run),
    isAppOwnChange: isAppOwnDeckChange,
    hasWaitingEdit: (documentId) => deckSittings.hasWaiting(documentId),
    writeDeck: (documentId, baseBytes, nextBytes, { keepOriginal }) =>
      writeDeckTarget(
        keepOriginal
          ? deckPlaceFor(deckPlaces, documentId, baseBytes)
          : isKeptDeck(deckPlaces, documentId)
            ? keptVersion(deckPlaces, documentId, baseBytes)
            : ownFile(deckPlaces, documentId, baseBytes, { kept: true, sitting: false }),
        documentId,
        nextBytes,
      ),
    undoStore: {
      put: async (undoId, bytes) => {
        await deckUndoCleared;
        mkdirSync(deckUndoDir, { recursive: true });
        await writeFile(deckUndoPath(undoId), bytes);
      },
      get: async (undoId) => {
        try {
          return new Uint8Array(await readFile(deckUndoPath(undoId)));
        } catch (error: unknown) {
          logDeckUndoError("deck.proposalUndo.readFailed", error);
          return null;
        }
      },
      del: async (undoId) => {
        await rm(deckUndoPath(undoId), { force: true }).catch((error: unknown) => {
          logDeckUndoError("deck.proposalUndo.deleteFailed", error);
        });
      },
    },
    onChanged: (documentId, proposals) => {
      events.emit("deck.proposals", { documentId, proposals });
    },
    newId: () => crypto.randomUUID(),
    now,
  });

  /** Hand edits of decks being written now: the host waits for them before it quits. */
  const decksBeingWritten = new Set<Promise<unknown>>();
  const writingDeck = <T>(writing: Promise<T>): Promise<T> => {
    decksBeingWritten.add(writing);
    const done = () => decksBeingWritten.delete(writing);
    writing.then(done, done);
    return writing;
  };
  const versions = wireCoreVersions({
    db,
    dataDir,
    now,
    writableMind,
    minds,
    documents,
    content,
    checkpoints,
    canvases,
    handedFiles,
    keptDecks,
    deckPlaces,
    deckSittings,
    handOver,
    readDeck,
    writingDeck,
    checkStates: (items) => checkItems.checkStates(items),
    emitChanged: (target) =>
      !lifetime.signal.aborted && events.emit("versions.changed", { target }),
  });

  /** The words of a Block, as its text reads without marks. */
  const textOfBlock = (element: Y.XmlElement): string =>
    element
      .toArray()
      .map((child) =>
        child instanceof Y.XmlText
          ? child
              .toDelta()
              .map((part: { insert: unknown }) =>
                typeof part.insert === "string" ? part.insert : "",
              )
              .join("")
          : child instanceof Y.XmlElement
            ? textOfBlock(child)
            : "",
      )
      .join("");

  fileHasUncheckedText = (mindId: string): boolean => {
    if (lifetime.signal.aborted) return false;
    try {
      return checkTargets.peek(mindId, fragmentHasUncheckedText);
    } catch {
      return false;
    }
  };

  /**
   * What a handed-over file's check Note shows whoever reaches `reach` (null: the User): its
   * claims that need a look, where each is, its formulas, and the results that no longer stand
   * for it, read as every stored result is (`readingOf`).
   */
  function handedMarks(
    mindId: string,
    reach: ReadonlySet<string> | null,
  ): Omit<HandedMarks, "needLook"> & { needLook: (FoundClaim & { checkId: string })[] } {
    const say = (key: MessageKey, params?: MessageParams) =>
      translate(settings.get().language, key, params);
    const kind = handedFiles.ofMind(mindId)?.file.kind;
    return checkTargets.peek(mindId, (fragment) => {
      const verification = fragment.doc ? verificationOf(fragment.doc) : null;
      const pages = verification?.pages ?? {};
      // A workbook's tables each come under their sheet's name.
      const sheets = new Map<string, string>();
      let heading = "";
      for (const block of fragment.toArray()) {
        if (!(block instanceof Y.XmlElement)) continue;
        if (block.nodeName === "heading") heading = textOfBlock(block);
        else if (block.nodeName === "table") {
          for (const each of block.createTreeWalker(() => true)) {
            const id = each instanceof Y.XmlElement ? each.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
            if (typeof id === "string") sheets.set(id, heading);
          }
        }
      }
      const reading = readingOf(fragment, {
        versions: reach === null ? versionsFor(mindId) : documentVersions(),
        folderId: folderOfNote(mindId),
        scope: fragment.doc ? mindScopeOf(fragment.doc) : null,
        reach,
        title: checkTargets.title(mindId),
      });
      const liveDocs = documents.names();
      let supported = 0;
      let checking = 0;
      let judged = 0;
      const stale: string[] = [];
      const needLook: (FoundClaim & { checkId: string })[] = [];
      for (const marked of checkedSentences(fragment)) {
        const { element, sentence } = marked;
        const check = withPageConfirmed(marked.check);
        const shown = reading.ofMarked(marked, check);
        if (shown.state === "checking") {
          checking++;
          continue;
        }
        judged++;
        // Not counted: a check makes it again, and told as not checked if none can.
        if (shown.state === "needs-recheck") stale.push(check.id);
        // The writer's own view, and what the User keeps as theirs: the check doesn't rule on it.
        if (shown.state === "own-view" || shown.state === "kept") continue;
        if (shown.state === "supported" || foundElsewhere({ shown, check })) {
          supported++;
          continue;
        }
        if (shown.state === "not-checked" && shown.reason === "assistant-conclusion") continue;
        const result =
          shown.state === "unsupported"
            ? (check.unsupported?.word ?? "unsupported")
            : shown.state === "needs-recheck"
              ? "not-checked"
              : shown.state;
        const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
        const page = typeof id === "string" ? pages[id] : undefined;
        const sheet = typeof id === "string" ? sheets.get(id) : undefined;
        const row = element.parent instanceof Y.XmlElement ? element.parent.parent : null;
        const fixedNoReading =
          shown.state === "not-checked" &&
          shown.reason !== null &&
          NO_READING_REASONS.has(shown.reason);
        const readSet = markReadSet(fragment.doc, check, liveDocs, fixedNoReading);
        const rawSays =
          shown.state === "needs-recheck"
            ? null
            : (check.says ?? check.unsupported?.reason ?? null);
        needLook.push({
          where:
            kind === "xlsx" && sheet
              ? say("agents.handOver.where.sheet", { sheet })
              : kind === "pptx" && page !== undefined
                ? say("agents.handOver.where.slide", { n: page })
                : kind === "pdf" && page !== undefined
                  ? say("agents.handOver.where.page", { n: page })
                  : null,
          text:
            row instanceof Y.XmlElement && row.nodeName === "tableRow"
              ? row
                  .toArray()
                  .map((cell) => (cell instanceof Y.XmlElement ? textOfBlock(cell) : ""))
                  .join(" | ")
              : sentence,
          result,
          // Unknown reads may include a Document since deleted that was out of reach (#4080).
          says: readSet.unknown && reach !== null ? null : rawSays,
          // Every Document the mark's reason rests on: what it says is told only to an agent that reaches them.
          documents: readSet.documentIds,
          ...(readSet.unknown && { readSetUnknown: true as const }),
          checkId: check.id,
        });
      }
      const workbook = verification?.workbook;
      return {
        supported,
        checking,
        stale,
        judged,
        needLook,
        formulas: workbook
          ? {
              workedOut: workbook.checked + (workbook.unsaved ?? 0),
              notWorkedOut: workbook.unchecked,
              differ: workbook.differs.map(({ cell, saved, worked }) => ({ cell, saved, worked })),
            }
          : null,
      };
    });
  }

  const skillFiles = createSkillFiles({
    home,
    files: adapters.agentSkillFiles ?? NO_SKILL_FILES,
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    reportError: (error) => console.error(error),
  });
  // A file an agent cites by its path, from outside the Library (#3509).
  const fileCiting = createFileCiting({
    ...(adapters.canvasFiles && { readNamed: adapters.canvasFiles.readNamed }),
    kindOf,
    placeOf: (path) => documents.placeOf(path),
    readAgain: (path) => documents.checkNow(path),
    add: async (path, citedBy) =>
      (await documents.add([path], (documentId) => documents.setCitedBy(documentId, citedBy)))
        .documents[0]?.id ?? null,
    document: (documentId) => documents.get(documentId),
    passages: (documentId) => documents.passagesCovering(documentId, null, null),
    citeQuote: (passageId, quote) => citing.citeQuote(passageId, quote),
    now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    say: (key, params) => translate(settings.get().language, key, params),
  });
  adapters.ownAi?.setCustomAcpCommand?.(readCustomAcpCommand(settings));
  const agents = createAgents({
    offered: adapters.agents?.offered ?? true,
    log: adapters.log ?? silentLogger,
    db,
    now,
    clock: () => performance.now(),
    secrets,
    consent,
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    localOnly: () => embedding.localOnly(),
    modelReady: async () => (await chat.readiness()).ready,
    socketPath:
      adapters.agents?.socketPath ??
      agentSocketPath(dataDir, process.platform, { runtimeDir: adapters.agents?.runtimeDir }),
    // Without a host's launcher there is no shim to start; tests and the evaluation give theirs.
    launcher: adapters.agents?.launcher ?? { command: process.execPath, args: [] },
    isHostedDescendant: adapters.agents?.isHostedDescendant,
    version: adapters.agents?.version ?? "0.0.0",
    ...(adapters.conversationFiles && { conversationFiles: true }),
    access: {
      sorting: createAgentSorting(
        db,
        () => settings.get().language,
        (run, rows) => organizeReview.propose(run, rows),
        (key, values) => translate(settings.get().language, key, values),
        {
          proposeTags: (run, rows) => organizeReview.proposeTags(run, rows),
          offeredFolders: () => organizeReview.offeredFolders(),
          embedding: embedding.model,
        },
      ),
      say: (key, params) => translate(settings.get().language, key, params),
      folders: () =>
        library.folders().map((folder) => ({
          id: folder.id,
          name: folder.name,
          parentId: folder.parentId,
          keepInside: folder.keepInside,
        })),
      wallOf: (folderId) => library.wallOf(folderId),
      foldersInScope: folderIdsInScope,
      // A grant behind a wall reaches what is behind that wall alone, never an inner wall's (#1934,
      // #246): the tree stops at the next wall.
      foldersInside: (folderId) => library.treeFolderIds(folderId),
      ...createAgentScopeCache({
        db,
        documentIdsIn: (folderIds) => library.documentIdsIn(folderIds),
        unfiledDocumentIds: () => library.unfiledDocumentIds(),
        walledFolderId,
        walledDocuments,
        exampleDocumentIds: () => examples.made().documentIds,
        exampleNoteIds: () => examples.made().mindIds,
        nonSourceIds: () => documents.nonSourceIds(),
        hasLiveMeetings: () => liveMeetings.size > 0,
        hasNoteTranscripts: () => noteTranscripts(db).length > 0,
        allOpenSearchableCount: () => documents.allOpenSearchableCount(),
      }),
      noteTranscripts: () => noteTranscripts(db),
      fileQuotesInParts: {
        readUnitsInPages: (documentId, pace) => documents.readUnitsInPages(documentId, pace),
        versionNow: (documentId) => documents.versionNow(documentId),
        keepMatching: (documentId, contentHash, lostLigatures) =>
          citing.keepMatching(documentId, contentHash, { lostLigatures }),
      },
      earlierMeetingNotes: (mindId) =>
        meetingFill.earlierNotes(mindId, (element) => classifyMeetingBlock(element) === null),
      transcriptKeyNow: (documentId) =>
        transcriptTextKey(
          documentTextOf(
            {
              readUnits: (id) => documents.readUnits(id).units,
              speakersOf: (id) => documents.speakersOf(id),
            },
            documentId,
          ),
        ),
      refreshLiveTranscripts: (documentIds) => {
        if (!transcripts) return;
        const live = [...liveMeetings].flatMap(([meetingId, documentId]) =>
          documentId && documentIds.includes(documentId) ? [{ meetingId, documentId }] : [],
        );
        if (live.length === 0) return;
        const ids = live.map((each) => each.documentId);
        const before = new Map(documents.getMany(ids).map((doc) => [doc.id, doc.contentHash]));
        return Promise.all(
          live.map(({ meetingId }) => transcripts.refresh(meetingId, { waitForPassages: true })),
        ).then(() =>
          documents
            .getMany(ids)
            .filter((doc) => before.get(doc.id) !== doc.contentHash)
            .map((doc) => doc.id),
        );
      },
      // Without the reranker: it costs about a second a search (ADR-0009), and an agent's
      // search must answer in well under 100 ms.
      search: (query, documentIds, parameters, signal) =>
        documents.searchCheckPassages(query, { documentIds, parameters, signal }),
      searchPage: (query, documentIds, options) =>
        documents.searchPage(query, documentIds, options),
      phraseDocuments: (phrases, documentIds) => documents.phraseDocuments(phrases, documentIds),
      passage: (passageId) => documents.passage(passageId),
      passagesBetween: (documentId, from, to) => documents.passagesBetween(documentId, from, to),
      citationSource: (passageId) => documents.citationSource(passageId),
      pageTexts: (documentId, contentHash, from, to) =>
        documents.pageTexts(documentId, contentHash, from, to),
      passagesCovering: (documentId, from, to, overlapping) =>
        documents.passagesCovering(documentId, from, to, overlapping),
      wholeFile: (source, signal) =>
        documents.readWholeTable(source.documentId, source.contentHash, signal),
      unreadParts: (documentId) => {
        const doc = documents.getMany([documentId])[0];
        return doc ? { parts: doc.unreadParts, unknown: doc.unreadPartsUnknown } : null;
      },
      ...(adapters.analysisRuntime && { analysisRuntime: adapters.analysisRuntime }),
      ...(adapters.canvasFiles && { readNamed: adapters.canvasFiles.readNamed }),
      ...(adapters.pictures && { pictures: adapters.pictures }),
      language: () => settings.get().language,
      libraryLists: agentLibraryLists,
      libraryVersion: userLibraryVersion,
      citing,
      citeFile: (path, quote, agent, reaches) => fileCiting.cite(path, quote, agent, reaches),
      citedOutside: (documentId) =>
        db.get(
          "SELECT 1 FROM documents WHERE id = ? AND deleted_at IS NULL AND cited_by IS NOT NULL",
          [documentId],
        ) !== undefined,
      citedFiles: () => documents.citedFiles(),
      notCited: (passageId) => documents.citationSource(passageId)?.notCited ?? false,
      recheck: (input) => recheckCitation(documents, input),
      keptCitationTexts: () => documents.keptCitationTexts(),
      citationsMade: (citations) => citedPages.citationsMade(citations),
      minds: () =>
        listedMinds()
          .filter((mind) => isKnownKind(mind.kind))
          .map((mind) =>
            mind.title === "" && mind.autoTitle !== ""
              ? { ...mind, autoTitle: gatedAutoTitle(mind) }
              : mind,
          ),
      fileCheckTarget: checkTargets.mind,
      exampleNotes: () => examples.made().mindIds,
      exampleDocuments: (mindId) => examples.documentsOf(mindId),
      duplicatedFrom: (mindId) => minds.duplicatedFrom(mindId),
      documentsNamed: (documentIds) => {
        const partial = new Map(
          documents.unreadPartial(documentIds).map((each) => [each.id, each.notRead]),
        );
        return documents.getMany(documentIds).map((document) => {
          const notRead = partial.get(document.id) ?? null;
          return {
            id: document.id,
            name: document.name,
            kind: document.kind,
            contentHash: document.contentHash,
            ...(notRead !== null && { notRead }),
          };
        });
      },
      documentFileNames: (documentIds) => {
        const files = new Map<string, string>();
        for (const document of documents.getMany(documentIds)) {
          if (document.web) continue;
          const file = fileNameOf(document.path);
          if (file.length > document.name.length + 1 && file.startsWith(`${document.name}.`)) {
            files.set(document.id, file);
          }
        }
        return files;
      },
      unreadPartial: (documentIds) => documents.unreadPartial(documentIds),
      withoutPassages: (documentIds) => documents.withoutPassages(documentIds),
      allWithoutPassages: () => documents.withoutPassages(),
      searchableLanguages: (documentIds) => documents.searchableLanguages(documentIds),
      liveDocuments: () => documents.names(),
      mindBlocks: checkTargets.peek,
      mindReadOnly: (mindId) =>
        replyTurnIdOf(mindId) === null &&
        fileCheckIdOf(mindId) === null &&
        content.contentVersion(mindId) > CONTENT_SCHEMA_VERSION,
      editMind: (mindId, change) => content.edit(mindId, change),
      editOwnMind: (mindId, change) => agentChanges.write(mindId, change),
      checkpoint: (mindId) => {
        checkpoints.save(mindId, "accept");
      },
      recordAiUse: (inputs) => recordAllAiUse(inputs),
      noteChanged: (change) => events.emit("agents.noteChanged", change),
      ...(adapters.agents?.openNoteEditor && { openNoteEditor: adapters.agents.openNoteEditor }),
      ...(adapters.agents?.beforeCall && { beforeCall: adapters.agents.beforeCall }),
      mindMarkdown: agentMarkdown,
      noteSearchScope: (mindId) =>
        noteDefaultSearchDocuments(
          db,
          mindId,
          content.readSettings(mindId, mindScopeIn),
          resolveScope,
        ),
      ...chosenScopeAccess(content, resolveScope, documents, wall),
      createMind: (title, folderId) => makeMind(parseCreateMindInput({ title, folderId })),
      answer: (question, documentIds, signal) =>
        answers.answerOutside(question, documentIds, signal),
      checkNote: (mindId, documentIds, outsideLists) =>
        inFlow("check-mind", () =>
          checks.checkMindOutside(mindId, new Set(documentIds), outsideLists),
        ),
      ...outsideCheckAccess(checks, adapters),
      ...checks.referenceQuestions,
      checkRecord: (mindId, reach, libVersion) =>
        checkRecord.build(mindId, reach, libVersion ?? null),
      allowFixQuote: (pairingId, mindId, sentence) => allowFixQuote(pairingId, mindId, sentence),
      show: (place) => events.emit("agents.citationShown", place),
      opened: (opened) => events.emit("agents.opened", opened),
      canvases,
      canvasChanged: (change) => events.emit("agents.canvasChanged", change),
      handedAt: (pairingId, path) => handedFiles.atPath(pairingId, path),
      handedNote: newestHandedNote,
      handedFileOfMind: (mindId) => handedFiles.ofMind(mindId)?.file.id ?? null,
      handedPairing: (targetId) =>
        fileCheckIdOf(targetId) === null
          ? null
          : (handedFiles.ofMind(targetId)?.file.pairingId ?? null),
      handOver: (input) => handOver.handOver(input),
      handedCheck: (mindId, waitMs, reach, signal) =>
        handOver.handedCheck(mindId, waitMs, reach, signal),
      wordFile: (source, at, reaches) => agentWordFiles.write(source, at, reaches),
      saveWordFile: async (source, fileName, data, asks) => {
        const saved = await agentWordFiles.save(
          fileName,
          data,
          source.kind === "note" ? folderOfNote(source.mindId) : source.folderId,
          asks,
        );
        if (saved.kind === "saved" && !saved.alreadySaved) {
          recordExport({ format: "docx", includeQuestions: false });
        }
        return saved;
      },
      deckDocument: (id) => {
        const handedById = handedFiles.get(id);
        const docId = handedById?.documentId ?? id;
        try {
          const doc = documents.get(docId);
          const handed = handedById ?? handedFiles.holding(doc.id)[0] ?? null;
          const folder = library.folderOfDocument(doc.id);
          return {
            id: doc.id,
            name: doc.name,
            kind: doc.kind,
            contentHash: doc.contentHash,
            currentFolderIds: folder ? [folder] : [],
            handed: handed ? { pairingId: handed.pairingId } : null,
          };
        } catch (error: unknown) {
          if (!(error instanceof NotFoundError)) {
            deckUndoLog.error("deck.agentLookup.failed", {
              documentId: docId,
              error: error instanceof Error ? error.name : "unknown",
              message: error instanceof Error ? error.message : String(error),
            });
          }
          return null;
        }
      },
      readDeckBytes: (documentId) => readDeck(documentId),
      proposeDeckChanges: (input) => deckProposals.propose(input),
      checksWritten: () => settings.get().user.checkAssistantWrites,
    },
    skillState: (client) => skillFiles.stateFor(client),
    changed: (value) => events.emit("agents.changed", value),
    called: (activity) => events.emit("agents.activity", activity),
    requested: (request) => events.emit("agents.request", request),
    askedCheckEnded: (end) => events.emit("agents.askedCheckEnded", end),
    outsideUsage,
    onHandedFile: (kind, from) =>
      usageData.record({ event: "file_handed_over", fields: { kind, from } }),
    onOutsideMindCheck: (fields) => usageData.record({ event: "check_run", fields }),
    onFixAskLanded: recordFixAskLanded,
    reportError: (error) => console.error(error),
  });
  agentsLocalModeChanged = async () => {
    agents.localModeChanged();
    if (embedding.localOnly()) {
      void ownAiConversations.closeWarm().catch((error: unknown) => console.error(error));
    }
  };
  agentsModelChanged = (ready) => agents.modelChanged(ready);
  agentsMindsChanged = () => agents.mindsChanged();
  agents.start().catch((error: unknown) => console.error(error));
  // Setting IncarnaMind up in the User's agent, from Settings → AI.
  const agentSetup = createAgentSetup({
    agents,
    skills: skillFiles,
    home,
    applications:
      adapters.agents?.applications ??
      (platform === "darwin" ? ["/Applications", join(home, "Applications")] : []),
    commandFolders: async () => (await adapters.agents?.commandFolders?.()) ?? [],
    platform,
    tempDir: adapters.paths.tempDir ?? tmpdir(),
    shimScript: adapters.agents?.shimScript ?? null,
    version: adapters.agents?.version ?? "0.0.0",
    openLink: adapters.agents?.openLink ?? null,
    openPath: adapters.shell ? (path) => adapters.shell?.openPath(path) ?? Promise.resolve() : null,
    say: (key, params) => translate(settings.get().language, key, params),
    reportError: (error) => console.error(error),
  });
  if (adapters.agents?.offered ?? true) {
    agentSetup.refreshSkills().catch((error: unknown) => console.error(error));
  }
  const summaryRoute = meetingSummaryRoute({
    settings: () => settings.get().device,
    model: (mindId) => ownModelIn(mindId) ?? settings.get().user.chatModel,
    chat,
    get: (id) => meetings.get(id),
    documentPresent: (id) => !!liveDocument(id),
    insideWall: (mindId, documentId) =>
      walledFolder(mindId) !== null || walledDocument(documentId) !== null,
    client: (mindId, documentId, route) =>
      agents.askable(mindId, documentId).find((pair) => pair.id === route)?.client ?? null,
    agent: adapters.summarizeWithMeetingAgent,
  });
  const liveSummaries = createLiveSummaries({
    ...summaryRoute,
    cues: (id) => transcripts?.confirmedCues(id) ?? [],
    saved: (id) => meetings.storedSummary(id),
    save: (id, value) => meetings.setSummary(id, value),
    failed(meetingId, error) {
      (adapters.log ?? silentLogger).warn("meeting.summaryFailed", {
        meetingId,
        kind: error instanceof Error ? error.name : "unknown",
      });
    },
  });
  function meetingSummaryDocument(meetingId: string, documentId: string) {
    const meeting = meetings.get(meetingId);
    const doc = liveDocument(documentId);
    if (
      meeting.kind !== "meeting" ||
      meeting.status !== "stopped" ||
      doc?.kind !== "transcript" ||
      meetings.transcriptOf(meetingId) !== documentId ||
      (doc.meetingMindId !== null && doc.meetingMindId !== meeting.mindId) ||
      walledDocument(documentId) !== walledFolder(meeting.mindId)
    )
      return null;
    return doc;
  }

  /** Each saved Transcript file's size, time and hash, as `savedTranscriptRead` last read it. */
  const savedTranscripts = new Map<string, { size: number; mtimeMs: number; hash: string }>();
  /**
   * Waits, until `deadline` (on `performance.now()`), for a stopped Meeting's Transcript Document to
   * read the file Stop saved. Its summary goes on from the saved lines before that reading (#1741),
   * and its items' sources are looked up in the Document: an earlier version lacks the last lines
   * they quote. Past the wait, or with the file unreadable, they come from the version last read.
   */
  async function savedTranscriptRead(meetingId: string, documentId: string, deadline: number) {
    const doc = meetingSummaryDocument(meetingId, documentId);
    if (!doc || meetings.get(meetingId).transcript?.state !== "saved") return;
    let hash: string;
    try {
      const file = await stat(doc.path);
      const seen = savedTranscripts.get(documentId);
      if (seen?.size === file.size && seen.mtimeMs === file.mtimeMs) hash = seen.hash;
      else {
        hash = hashBytes(await readFile(doc.path));
        savedTranscripts.set(documentId, { size: file.size, mtimeMs: file.mtimeMs, hash });
      }
    } catch (error) {
      if (!isGone(error)) unreadTranscript(meetingId, error);
      return;
    }
    if (hash === documents.currentVersion(documentId)) return;
    documents.checkNow(doc.path).catch((error: unknown) => unreadTranscript(meetingId, error));
    await settled(documentId, Math.max(0, deadline - performance.now()), hash);
  }
  const unreadTranscript = (meetingId: string, error: unknown) =>
    adapters.log?.warn("meetings.savedTranscript.unread", { meetingId, code: errorCodeOf(error) });

  /**
   * `waitForSaved`: within the same few seconds, first wait for the Library to read the file Stop
   * saved.
   */
  async function meetingItemSources(meetingId: string, itemId: number, waitForSaved: boolean) {
    const documentId = meetings.transcriptOf(meetingId);
    if (!documentId) return null;
    const deadline = performance.now() + LIVE_TRANSCRIPT_WAIT_MS;
    if (waitForSaved) await savedTranscriptRead(meetingId, documentId, deadline);
    const waitMs = Math.max(0, deadline - performance.now());
    const line = meetings.summaryItemEvidence(meetingId, itemId)?.line;
    if (line) {
      const sources = await candidateReviews.transcriptActionSources(
        meetingId,
        documentId,
        line,
        waitMs,
      );
      return meetings.summaryItemEvidence(meetingId, itemId)?.documentId === documentId
        ? { documentId, sources }
        : null;
    }
    await extracted(documentId, waitMs);
    if (!meetingSummaryDocument(meetingId, documentId)) return null;
    const evidence = meetings.summaryItemEvidence(meetingId, itemId);
    const version = documents.currentVersion(documentId);
    if (!evidence || evidence.documentId !== documentId || !version) return null;
    const units = documents.pageTexts(documentId, version, null, null);
    return {
      documentId,
      sources: meetingSummarySources(units, evidence.quotes),
    };
  }
  function upcomingBriefEvent(mindId: string) {
    const event = calendars.noteEvent(mindId, true);
    if (
      !event?.eventId ||
      event.endsAt <= now() ||
      !readableMindName(mindId) ||
      content.readSettings(mindId, (state) => state.get(BRIEF_DISMISSED) === true)
    )
      return null;
    const started = db.get(
      "SELECT 1 FROM meetings WHERE mind_id = ? AND deleted_at IS NULL AND status <> 'ready'",
      [mindId],
    );
    return started ? null : { ...event, eventId: event.eventId };
  }

  function earlierBriefMeetings(mindId: string) {
    const event = upcomingBriefEvent(mindId);
    if (!event) return [];
    const wall = walledFolder(mindId);
    return calendars.earlierMeetings(event, mindId).flatMap((id) => {
      const meeting = meetings.get(id);
      const title = readableMindName(meeting.mindId);
      const documentId = meetings.transcriptOf(id);
      if (!title || !documentId || walledFolder(meeting.mindId) !== wall) return [];
      const doc = meetingSummaryDocument(id, documentId);
      return doc && !doc.notCited && doc.fileStatus === "available"
        ? [{ ...meeting, title, documentId }]
        : [];
    });
  }
  function meetingBriefHistory(mindId: string) {
    return readMeetingBriefHistory({
      earlier: () => earlierBriefMeetings(mindId),
      currentVersion: (id) => documents.currentVersion(id),
      indexed: transcriptCues,
      // The brief and its Keep look each earlier Transcript up as the Library last read it, never
      // waiting for the file Stop saved (#1741).
      itemSources: (meetingId, itemId) => meetingItemSources(meetingId, itemId, false),
      log: adapters.log ?? silentLogger,
      cite: citing.citeUnit,
    });
  }

  const ownBriefAgentAllowed = briefPrep.briefAgentAllowed(consent, serviceOf);
  const briefPairing = (mindId: string, chosen: string | null, hasModel: boolean, id?: string) =>
    briefPrep.briefAgentPairing(agents.askable(mindId), chosen, hasModel, ownBriefAgentAllowed, id);

  const briefPreparation = briefPrep.createBriefPreparation({
    events,
    lifetime: lifetime.signal,
    questionsHidden: (mindId) =>
      content.readSettings(mindId, (state) => state.get(QUESTIONS_DISMISSED) === true),
    context(mindId) {
      const event = upcomingBriefEvent(mindId);
      if (!event) return null;
      const side = walledFolder(mindId);
      const chosen = settings.get().device.meetingNotesAgentId;
      const choice = ownModelIn(mindId) ?? settings.get().user.chatModel;
      const model =
        !chosen && choice && chat.canPrepareMeetingSummary(choice, side !== null)
          ? chat.describeModel(choice)
          : null;
      const pairing =
        !side && !embedding.localOnly() && adapters.summarizeWithMeetingAgent
          ? briefPairing(mindId, chosen, choice !== null)
          : null;
      const route = pairing
        ? { id: pairing.id, label: pairing.name, external: true, client: true as const }
        : model
          ? {
              id: meetingSummaryModelRoute(model.choice, model.service?.id),
              label: model.service ? `${model.name} · ${model.service.name}` : model.name,
              external: !!model.service,
            }
          : null;
      const mayRead = (id: string, noteId = mindId) =>
        !pairing || agents.askable(noteId, id).some((p) => p.id === pairing.id);
      const attached = content.read(mindId, (blocks) => {
        const cited: CitedVersions = new Map();
        addCitedVersions(blocks, cited);
        return [...cited.keys()];
      });
      const folder = minds.get(mindId).folderId;
      const selected = content.readSettings(mindId, mindScopeIn);
      const direct = [
        ...new Set([
          ...attached,
          ...(folder ? library.treeDocumentIds(folder) : []),
          ...(selected && hasSearchScope(selected) ? (resolveScope(selected, mindId) ?? []) : []),
        ]),
      ];
      const permitted = evidence.scope(mindId, direct).documentIds ?? direct;
      const current = briefDocuments(
        documents.getMany(permitted.filter((id) => walledDocument(id) === side && mayRead(id))),
        event.title,
      );
      const prior = earlierBriefMeetings(mindId)
        .filter((call) => mayRead(call.documentId, call.mindId))
        .map((call) => ({
          id: call.id,
          documentId: call.documentId,
          title: call.title,
          contentHash: documents.currentVersion(call.documentId) ?? "",
          items: call.summary?.items ?? [],
        }));
      return {
        event,
        route,
        documents: current
          .map(({ doc, invited }) => ({
            id: doc.id,
            title: doc.name,
            contentHash: doc.contentHash,
            invited,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
        prior,
        language: settings.get().language,
      };
    },
    history: meetingBriefHistory,
    search: (query, ids) => windowedPassagesBySeq(db, keywordSearch(db, query, 12, ids)),
    first: (id) => documents.passagesBetween(id, 0, 0),
    passage: (id) => documents.passage(id),
    cite: (id, quote) => {
      const current = documents.passage(id);
      return current && completeBriefAnswer(current.text, quote)
        ? citing.citeQuote(id, quote)
        : null;
    },
    async generate(mindId, route, packet, check, signal) {
      const chosen = settings.get().device.meetingNotesAgentId;
      const choice = ownModelIn(mindId) ?? settings.get().user.chatModel;
      if (chosen || (!choice && route.client)) {
        const agent = briefPairing(mindId, chosen, choice !== null, route.id);
        if (!adapters.summarizeWithMeetingAgent || !agent)
          throw new InvalidInputError({ key: "error.meeting.briefChanged" });
        check();
        return adapters.summarizeWithMeetingAgent({
          client: agent.client,
          purpose: "meeting-brief",
          ...packet,
          signal,
        });
      }
      if (!choice) throw new InvalidInputError({ key: "error.meeting.briefChanged" });
      const prepared = await chat.prepareModel(choice, "chat", "off", { background: true });
      check();
      if (
        meetingSummaryModelRoute(
          { providerId: prepared.provider.id, modelId: prepared.modelId },
          prepared.provider.service?.id,
        ) !== route.id
      )
        throw new InvalidInputError({ key: "error.meeting.briefChanged" });
      return generateBriefQuestions(prepared, packet, signal);
    },
  });

  const candidateReviews = createMeetingCandidateReview({
    transcriptIsFinishing: (meetingId) => transcripts?.isFinishing(meetingId) ?? false,
    pendingSpeakers: (meetingId) => transcripts?.pendingSpeakers(meetingId) ?? null,
    meetings,
    documents,
    summaryRoute,
    meetingSummaryDocument,
    walledFolder,
    language: () => settings.get().language,
    extract: (documentId, ms = LIVE_TRANSCRIPT_WAIT_MS) => extracted(documentId, ms),
    readTranscript: async (documentId) => readFile(await documents.filePath(documentId)),
    closed: () => lifetime.signal.aborted,
    failed(meetingId, error) {
      (adapters.log ?? silentLogger).warn("meeting.candidateReviewFailed", {
        meetingId,
        kind: error instanceof Error ? error.name : "unknown",
      });
    },
  });

  events.on("meetings.changed", (list) => {
    liveSummaries.changed(list);
    candidateReviews.changed();
  });
  events.on("document.status", (document) => {
    candidateReviews.changed();
    if (document.kind === "transcript") meetings.candidateReviewTranscriptChanged(document.id);
  });
  const summaryAccessChanged = () => {
    liveSummaries.changed(meetings.list(), true);
    candidateReviews.changed();
  };
  for (const event of [
    "settings.changed",
    "privacy.changed",
    "dataFlows.changed",
    "agents.changed",
    "minds.changed",
    "library.assignments",
    "library.changed",
    "documents.removed",
  ] as const)
    events.on(event, summaryAccessChanged);
  liveSummaries.changed(meetings.list());
  /** Whether the User's consent lets IncarnaMind start this agent to send `sends`, asking once if not. */
  const hostedConsent = async (pairing: AgentPairing, sends: readonly DataKind[]) => {
    const service = agentServiceOf(pairing);
    // Taken back in Settings › Privacy: the job goes by the link until the User allows it again.
    if (consent.takenBack("hosted-agents", service)) return false;
    try {
      await consent.ensure("hosted-agents", service, sends);
      return true;
    } catch (error) {
      if (error instanceof ConsentDeclinedError) return false;
      throw error;
    }
  };
  const hostedHeldBack = (pairing: AgentPairing, mindId: string) => {
    // Local mode pauses every pairing, so it comes before the reach it takes away.
    if (embedding.localOnly()) return "local-mode" as const;
    if (!agents.askable(mindId, undefined, { hosted: true }).some((each) => each.id === pairing.id))
      return "access" as const;
    // An acceptance from before the flow grew still counts for what was allowed then.
    return consent.allows("hosted-agents", serviceOf(pairing)) ? null : ("taken-back" as const);
  };
  const onHostedReachChange = (listener: () => void) => {
    const off = (
      [
        "agents.changed",
        "privacy.changed",
        "settings.changed",
        "dataFlows.changed",
        "minds.changed",
        "library.changed",
        "library.assignments",
      ] as const
    ).map((event) => events.on(event, listener));
    return () => {
      for (const each of off) each();
    };
  };
  const hostedTitleOf = (mindId: string) => {
    if (fileCheckIdOf(mindId) !== null) return checkTargets.title(mindId);
    const mind = minds.list().find((each) => each.id === mindId);
    return (mind && mindName(mind)) || translate(settings.get().language, "mind.untitled");
  };
  const hostedOwnTitleOf = (mindId: string) => {
    const mind = minds.list().find((each) => each.id === mindId);
    return mind ? mindName(mind) : "";
  };
  const hostedNoteStatus = () => {
    const untitled = translate(settings.get().language, "mind.untitled");
    const byId = new Map(minds.list().map((each) => [each.id, mindName(each) || untitled]));
    return (mindId: string, fallback: string) => {
      const live = byId.get(mindId);
      return live !== undefined
        ? { title: live, deleted: false }
        : { title: fallback || untitled, deleted: true };
    };
  };
  let activeBuiltInChecks = 0;
  const activeOwnChecks = new Set<string>();
  const releaseWholeTablesIfIdle = () => {
    if (activeBuiltInChecks === 0 && activeOwnChecks.size === 0) documents.clearWholeTables();
  };
  const withWholeTableRelease = async <T>(run: () => Promise<T>): Promise<T> => {
    activeBuiltInChecks += 1;
    try {
      return await run();
    } finally {
      activeBuiltInChecks -= 1;
      releaseWholeTablesIfIdle();
    }
  };
  const noteCheckShares = createNoteCheckShares();
  const everInstalledOwnAi = new Set<OwnAiClient>();
  const isTickedOnlyOwnAi = (pairing: AgentPairing) =>
    agents.settings().tickedOnly?.includes(pairing.id) === true;
  const ownAiChecks = createOwnAiChecks({
    runner: adapters.ownAi,
    ...(adapters.requestTraces && { requestTraces: adapters.requestTraces }),
    askable: (mindId) => agents.askable(mindId, undefined, { hosted: true }),
    checkGrant: agents.checkGrant,
    acquireShare: (mindId) => noteCheckShares.acquire(mindId),
    replyCheckGrant: agents.replyCheckGrant,
    ensureReachable: () => agents.ensureReachable(),
    consented: (pairing) => hostedConsent(pairing, HOSTED_CHECK_SENDS),
    heldBack: hostedHeldBack,
    mindReadOnly: (mindId) =>
      replyTurnIdOf(mindId) === null &&
      fileCheckIdOf(mindId) === null &&
      content.contentVersion(mindId) > CONTENT_SCHEMA_VERSION,
    ...ownCheckCoreFeedback(events, checks),
    ...(adapters.ownAiCheckMs !== undefined && { checkMs: adapters.ownAiCheckMs }),
    onReachChange: onHostedReachChange,
    started: (event) => {
      activeOwnChecks.add(event.mindId);
      events.emit("agents.ownCheckStarted", event);
    },
    ended: (end) => {
      activeOwnChecks.delete(end.mindId);
      releaseWholeTablesIfIdle();
      events.emit("agents.ownCheck", end);
    },
    replyEnded: (end) => {
      releaseWholeTablesIfIdle();
      events.emit("agents.replyCheck", end);
    },
    titleOf: hostedTitleOf,
    clock: () => (adapters.now?.() ?? new Date()).getTime(),
    usageEnabled: () => usageData.isSending(),
    onCheckRun: (fields) => usageData.record({ event: "check_run", fields }),
    onPreflightInvalidated: (client) => ownAiConversations.invalidatePreflight(client),
    isTickedOnly: isTickedOnlyOwnAi,
    everInstalled: everInstalledOwnAi,
    lifetime: lifetime.signal,
    log: adapters.log ?? silentLogger,
  });
  let acpNarrowChecks: ReturnType<typeof createAcpNarrowChecks> | undefined;
  onUsageDisabled.push(() => checks.clearUsage());
  onUsageDisabled.push(() => ownAiChecks.clearUsage());
  const checkItems = createCheckItems({
    fileChecks,
    document: (documentId) => documents.get(documentId),
    makeCheck: (input) => checks.makeCheck(input),
    canvas: (canvasId) => canvases.get(canvasId),
    checkTarget: (request, signal) =>
      withWholeTableRelease(() => checks.checkTarget(request, { signal })),
    noModelSetUp: async () => {
      const readiness = await chat.readiness(undefined, "checks");
      return !readiness.ready && readiness.reason === "no-provider";
    },
    cancel: (requestId) => checks.cancel(requestId),
    runningBuiltIn: () => checks.runningChecks(),
    ownAi: {
      check: (targetId, pairingId, again) => ownAiChecks.check(targetId, pairingId, again),
      checkReply: async (turnId, pairingId) =>
        ownAiChecks.checkReply(replyToCheck(turnId), pairingId),
      stop: (targetId) => ownAiChecks.stop(targetId),
      stopReply: (turnId) => ownAiChecks.stopReply(turnId),
      running: () => ownAiChecks.runningChecks(),
    },
    inConversation: () => acpNarrowChecks,
    marksOf: (targetId) => {
      try {
        const marks = handedMarks(targetId, null);
        const at = checkTargets.peek(targetId, (fragment) =>
          checkedSentences(fragment).reduce<string | null>(
            (newest, { check }) =>
              check.state !== "checking" && (newest === null || check.checkedAt > newest)
                ? check.checkedAt
                : newest,
            null,
          ),
        );
        return { checking: marks.checking, judged: marks.judged, look: marks.needLook.length, at };
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
    },
    noteOfVersion: (documentId, contentHash) => {
      const mindId = checkNoteOfVersion(db, documentId, contentHash);
      return mindId !== null && mindExists(mindId) ? mindId : null;
    },
    noteState: (mindId) => content.state(mindId),
    checksFile: (mindId) =>
      mindExists(mindId) &&
      content.peek(
        mindId,
        (fragment) => fragment.doc !== null && verificationOf(fragment.doc) !== null,
      ),
  });
  const { allowDocumentQuote, allowFixQuote, fixQuoteVerifiable } = createNoteQuoteGate({
    liveDocuments: () => documents.names(),
    readableDocumentIds: (pairingId, mindId, documentIds) =>
      agents.reads(pairingId, { folderIds: [], documentIds }, mindId).documentIds,
    mayRecheckIn,
    walledFolderName,
    hasWallOutside,
    peekMind: checkTargets.peek,
  });
  const resolveAskScope = createResolveAskScope({
    db,
    readMindScope: (mindId) => content.readSettings(mindId, mindScopeIn),
    resolveScope,
    exampleDocumentsOf: (mindId) => examples.documentsOf(mindId),
    folderOfMind: (mindId) => minds.list().find((each) => each.id === mindId)?.folderId ?? null,
    folderDocuments: (pairingId, folderIds, mindId) =>
      agents.folderDocuments(pairingId, folderIds, mindId, { hosted: true }),
  });
  const { conversationFiles, conversationFilesClear, reportClearLeftBehind, nowMs } =
    createCoreConversationFiles({
      adapters,
      db,
      agents,
      mindScope: (mindId) => content.readSettings(mindId, mindScopeIn),
      resolveScope,
      documentWalls: () => wall.walledByDocument(),
      askScope: resolveAskScope,
      library,
      documents,
      liveTranscripts: () =>
        snapshotLiveMeetingTranscripts({
          meetings: meetings.list(),
          minds: minds.list(),
          docById: new Map(documents.rows().map((row) => [row.id, row])),
          transcriptName: (meetingId) => transcriptName(meetingRecord(db, meetingId)),
          confirmedCues: (meetingId) => transcripts?.confirmedCues(meetingId) ?? [],
          linesEndAt: (meetingId) => transcripts?.linesEndAt(meetingId) ?? 0,
          speakersOf: (documentId) => documents.speakersOf(documentId),
          formatUnits: formatDocumentUnitsText,
        }),
      minds,
      mindMarkdown: agentMarkdown,
      activeConversationIds: () => ownAiConversations.activeConversationIds(),
      mayHoldFiles: (pairingId) =>
        !embedding.localOnly() &&
        agents
          .settings()
          .pairings.some(
            (p) => p.id === pairingId && consent.allows("hosted-agents", serviceOf(p)),
          ),
      onClearLeftBehind: (path) => events.emit("agents.filesClearLeftBehind", { path }),
      lifetime: lifetime.signal,
      filesClosing: filesClosing.signal,
      filesWork: filesClosing.flows,
      events,
    });
  const ownAiConversations = createOwnAiConversations({
    runner: adapters.ownAi,
    ...(conversationFiles && { conversationFiles }),
    ...(conversationFilesClear && { conversationFilesClear }),
    ...(adapters.requestTraces && { requestTraces: adapters.requestTraces }),
    ...(adapters.traceAllOwnAiPrograms && { traceAllPrograms: true }),
    db,
    recordAiUse: (inputs) => aiUse.recordAll(inputs),
    askable: (mindId) => agents.askable(mindId, undefined, { hosted: true }),
    allowFixQuote,
    fixQuoteVerifiable,
    allowDocumentQuote,
    isHostedEnabled: (pairing) =>
      consent.status("hosted-agents", serviceOf(pairing)) === "accepted",
    isHostedTakenBack: (pairing) => consent.takenBack("hosted-agents", serviceOf(pairing)),
    isTickedOnly: isTickedOnlyOwnAi,
    everInstalled: everInstalledOwnAi,
    conversationGrant: agents.conversationGrant,
    conversationLease: (pairingId, scope) => agents.conversationLease(pairingId, scope),
    ensureReachable: () => agents.ensureReachable(),
    citationsOf: (pairingId, tokens, stored, mindId) =>
      agents.citationsOf(pairingId, tokens, stored, mindId),
    persistReplyCitations: (pairingId, reply, mindId) =>
      agents.persistReplyCitations(pairingId, reply, mindId),
    previewReplyCitations: (pairingId, reply, mindId, cache) =>
      agents.previewReplyCitations(pairingId, reply, mindId, cache),
    stopReplyChecks: (turnIds) => {
      for (const turnId of turnIds) ownAiChecks.stopReply(turnId);
    },
    releaseReplyRetention: (turnIds) => {
      for (const turnId of turnIds) retention.release("check-result", replyTargetId(turnId));
    },
    readNamed: (pairingId, ref) => agents.readNamed(pairingId, ref),
    askScope: resolveAskScope,
    folderDocumentIds: (pairingId, mindId, folderIds) => {
      const transcriptIds = new Set(noteTranscripts(db).map((each) => each.documentId));
      return agents
        .folderDocuments(pairingId, folderIds, mindId, { hosted: true })
        .filter((id) => !transcriptIds.has(id));
    },
    ...createNoteScopeCallbacks({
      db,
      readMindScope: (mindId) => content.readSettings(mindId, mindScopeIn),
      agents,
      library,
      tags: () => tags.list(),
      documents: (ids) => documents.getMany(ids),
    }),
    noteFolderParts: (pairingId, mindId, startedVersion, deliveryVerified) =>
      agents.noteFolderParts(pairingId, mindId, startedVersion, deliveryVerified),
    examplesNotShared: (pairingId, mindId) => agents.examplesNotShared(pairingId, mindId),
    draftTarget: (pairingId, mindId, front, version) =>
      agents.draftTarget(pairingId, mindId, front, version),
    consented: (pairing) => hostedConsent(pairing, HOSTED_FLOW_SENDS),
    heldBack: hostedHeldBack,
    linkable: (mindId) => agents.askable(mindId).length > 0,
    onReachChange: onHostedReachChange,
    turned(turn) {
      events.emit("agents.noteTurn", turn);
      notesReady.turned(turn);
    },
    drafted: (draft) => events.emit("agents.noteDraft", draft),
    moded: (conversationId, mindId) => events.emit("agents.noteMode", { conversationId, mindId }),
    modeled: (conversationId, mindId) =>
      events.emit("agents.noteModel", { conversationId, mindId }),
    changed: (conversationId) =>
      events.emit(
        "agents.noteConversationsChanged",
        conversationId === undefined ? {} : { conversationId },
      ),
    titleOf: hostedOwnTitleOf,
    noteEmpty: (mindId) =>
      minds.list().some((each) => each.id === mindId) &&
      content.peek(mindId, isEmptyNoteForFirstWrite),
    noteStatus: hostedNoteStatus,
    mindBlocks: (mindId, look) => content.peek(mindId, look),
    agentName: (pairingId) =>
      agents.settings().pairings.find((each) => each.id === pairingId)?.name ?? "Claude Code",
    agentClient: (pairingId) => {
      const client = agents.settings().pairings.find((each) => each.id === pairingId)?.client;
      return typeof client === "string" && (AGENT_CLIENT_IDS as readonly string[]).includes(client)
        ? (client as AgentClientId)
        : null;
    },
    liveMeeting: meetingNotesContext.liveMeeting,
    meetingTemplate: meetingNotesContext.meetingTemplate,
    language: () => LANGUAGE_NAMES[settings.get().language],
    checksWritten: () => settings.get().user.checkAssistantWrites,
    checkThisNote: ownAiChecks.checkFromConversation,
    checkInProgress: ownAiChecks.checkInProgress,
    acquireShare: noteCheckShares.acquire,
    peekShare: noteCheckShares.peek,
    checkProgress: checks.progressOutside,
    finalizeUnkept: checks.finalizeUnkeptOutside,
    newId: () => crypto.randomUUID(),
    now,
    usageEnabled: () => usageData.isSending(),
    onTurnEnded: (fields) => usageData.record({ event: "ai_request_ended", fields }),
    onCheckRun: (fields) => usageData.record({ event: "check_run", fields }),
    onMeetingNotesTurnEnd: (info) => meetingFill.recordOwnAiTurn(info),
    outputs: withNoteCheckpoints(aiOutputs, versions.saveAiCheckpoint),
    noteSnapshot: (mindId) => {
      try {
        const raw = content.storedState(mindId);
        const copy = new Y.Doc();
        try {
          Y.applyUpdate(copy, raw);
          const blocks = copy.getXmlFragment(MIND_CONTENT_FIELD);
          const isStaged = (ref: { request: string }) => {
            const made = proposalRequestOf(copy, ref.request);
            return made?.source === "outside-agent" && made.staging === true;
          };
          if (pendingProposals(blocks).some(isStaged)) {
            resolveProposals(blocks, isStaged, "accept");
            return Y.encodeStateAsUpdate(copy);
          }
          return raw;
        } finally {
          copy.destroy();
        }
      } catch {
        return null;
      }
    },
    lifetime: lifetime.signal,
    log: adapters.log ?? silentLogger,
    ...(adapters.ownAiQuietMs !== undefined && { quietMs: adapters.ownAiQuietMs }),
    ...(adapters.ownAiTellMs !== undefined && { tellMs: adapters.ownAiTellMs }),
  });
  onUsageDisabled.push(() => ownAiConversations.clearUsage());
  replyTurns = ownAiConversations;
  const replyToCheck = (turnId: string) => {
    const turn = ownAiConversations.turnForCheck(turnId);
    // No reply carries a Citation where the Library comes as files: its sentences are checked as a
    // Note's are (#4392).
    if (!turn || (turn.citations.length === 0 && !conversationFiles)) {
      throw new InvalidInputError({ key: "error.agent.askRequest" });
    }
    return turn;
  };
  ownAiRunsOn = (mindId) => ownAiConversations.runsOn(mindId);
  acpNarrowChecks = createAcpNarrowChecks({
    runner: adapters.ownAi,
    db,
    askable: (mindId) => agents.askable(mindId, undefined, { hosted: true }),
    consent,
    localOnly: () => embedding.localOnly(),
    isBusy: (mindId) =>
      ownAiChecks.isRunning(mindId) ||
      ownAiConversations.runningTurns().some((turn) => turn.mindId === mindId),
    conversations: ownAiConversations,
    events,
    language: () => settings.get().language,
    everInstalled: everInstalledOwnAi,
  });
  const invalidateClientPreflight = (client?: string | null) => {
    if (client === undefined || client === null) {
      ownAiConversations.invalidatePreflight();
      return;
    }
    if (isNoteConversationClient(client)) {
      ownAiConversations.invalidatePreflight(client);
    }
  };
  const claudeCodeInstall = createClaudeCodeInstallController({
    installer: adapters.claudeCodeInstaller,
    consent,
    localOnly: () => embedding.localOnly(),
    clients: () => agentSetup.clients(),
    onChanged: (next) => events.emit("claudeCodeInstall.changed", next),
    onClientsChanged: () => {
      ownAiConversations.invalidatePreflight("claude-code");
      events.emit("agents.changed", agents.settings());
    },
    lifetime: lifetime.signal,
    log: adapters.log ?? silentLogger,
  });
  claudeCodeInstallLocalModeChanged = () => {
    void claudeCodeInstall.onLocalOnlyChanged();
  };
  // A connection's conversations go with the connection (ADR-0034); its consent taken back only
  // stops their requests, below (#4088).
  agents.watch({
    connected: () => undefined,
    disconnected: async (pairingId, disconnectOptions) => {
      ownAiConversations.invalidatePreflight();
      await Promise.all([
        disconnectOptions?.keepConversations
          ? ownAiConversations.stopPairing(pairingId)
          : ownAiConversations.forgetPairing(pairingId),
        adapters.requestTraces?.removePairing(pairingId),
      ]);
    },
  });
  events.on("dataFlows.changed", () => {
    for (const pairing of agents.settings().pairings) {
      if (!consent.allows("hosted-agents", serviceOf(pairing))) {
        invalidateClientPreflight(pairing.client);
      }
    }
    convFilesLifecycle.onDataFlowsChanged();
    void agents.syncListening();
    events.emit("agents.changed", agents.settings());
  });
  const convFilesLifecycle = wireCoreConversationFilesLifecycle({
    enabled: conversationFilesClear !== undefined,
    clearOnDataFlows: conversationFiles !== undefined,
    ownAiConversations,
    agents,
    consent,
    serviceOf,
    store: adapters.conversationFilesStore,
    nowMs,
    conversationFiles,
    onClearLeftBehind: reportClearLeftBehind,
    lifetime: lifetime.signal,
    log: adapters.log,
    work: filesClosing.flows,
  });
  clearMindsFiles = convFilesLifecycle.clearMinds;
  clearFilesOnLocalMode = convFilesLifecycle.onLocalMode;
  convFilesLifecycle.resumeLocalMode(embedding.localOnly());
  ownAiConversations
    .dropPurged()
    .catch((error: unknown) => console.error("A Note's conversation couldn't be deleted:", error));
  const agentAsk = createAgentAsk({
    meetingTranscript(meetingId, mindId) {
      try {
        const meeting = meetings.get(meetingId);
        return meeting.mindId === mindId && meeting.transcript?.state === "saved"
          ? meeting.transcript.documentId
          : null;
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
    },
    async meetingWriteup(meetingId, mindId, explicitTemplateId) {
      const meeting = meetings.get(meetingId);
      const skillId =
        explicitTemplateId !== undefined ? explicitTemplateId : (meeting.writeupTemplateId ?? null);
      if (meeting.mindId !== mindId || !skillId) return null;
      const template = await meetingWriteupTemplate(skillId);
      if (!template) return { fallback: true };
      if (
        explicitTemplateId === undefined &&
        meetings.get(meetingId).writeupTemplateId !== skillId
      ) {
        return null;
      }
      const language = settings.get().language;
      const english = writeupPlan(template, "en");
      const chinese = writeupPlan(template, "zh-CN");
      const outline = JSON.stringify(
        english.sections.join("\n") === chinese.sections.join("\n")
          ? english.sections
          : { en: english.sections, "zh-CN": chinese.sections },
      );
      return {
        text: translate(language, "agents.ask.meeting.template", {
          outline,
          fill: translate(
            language,
            template.fillUncovered
              ? "agents.ask.meeting.template.uncovered"
              : "agents.ask.meeting.template.onlyNotes",
          ),
          guidance: JSON.stringify(template.steps),
        }),
      };
    },
    askable: (mindId, documentId) => agents.askable(mindId, documentId),
    reads: (pairingId, ids, mindId) => agents.reads(pairingId, ids, mindId),
    nameOf: (kind, id) => scopeItemName(kind, id),
    handedFile(mindId) {
      const found = handedFiles.ofMind(mindId);
      if (!found) return null;
      const wheres = new Map(
        handedMarks(mindId, null).needLook.map((claim) => [claim.checkId, claim.where]),
      );
      return {
        title: found.file.title,
        version: found.version.number,
        from: wordFileFrom(found.file),
        whereOf: (checkId) => (checkId === null ? null : (wheres.get(checkId) ?? null)),
      };
    },
    allowFixQuote,
    mind: (mindId) => minds.list().find((each) => each.id === mindId) ?? checkTargets.mind(mindId),
    keepRequest: (request) => agents.keepRequest(request),
    askedToCheck: (pairingId, mindId) => agents.askedToCheck(pairingId, mindId),
    openLink: adapters.agents?.openLink ?? null,
    say: (key, params) => translate(settings.get().language, key, params),
    log: adapters.log ?? silentLogger,
  });

  /** The files the last add skipped: only those can be shown in the file manager (#762). */
  const skippedForShowing = new Set<string>();

  const addDocuments = async (
    paths: string[],
    options?: Parameters<CoreApi["addDocuments"]>[1],
    onNew?: (documentId: string) => void,
  ): ReturnType<CoreApi["addDocuments"]> => {
    const batchId = batches.begin(library.target(options));
    const since = now();
    const result = await documents
      .add(paths, (documentId) => {
        batches.added(batchId, documentId);
        onNew?.(documentId);
      })
      .finally(() => batches.done(batchId));
    // A file an agent cited by its path that the User adds themselves is one of their own (#3509).
    const added = result.documents.map((document) => {
      if (document.citedBy === null) return document;
      documents.setCitedBy(document.id, null);
      return documents.get(document.id);
    });
    skippedForShowing.clear();
    for (const skipped of result.skipped) skippedForShowing.add(skipped.path);
    usageData.record({ event: "documents_added", fields: addedCounts(result, since) });
    return { ...result, documents: added, batchId };
  };

  /** The temporary .docx copies the Word import screen has, each with the folder to remove (#104). */
  const wordConversions = new Map<string, string>();

  /** Removes a converted Word copy's temporary folder, once nothing needs it. */
  const discardWordCopy = async (path: string): Promise<void> => {
    const folder = wordConversions.get(path);
    if (folder === undefined) return;
    wordConversions.delete(path);
    await rm(folder, { recursive: true, force: true }).catch((error: unknown) => {
      (adapters.log ?? silentLogger).warn("word.convert.cleanupFailed", {
        code: (error as NodeJS.ErrnoException).code ?? "unknown",
      });
    });
  };

  /** The kind an old Office or WPS file is converted to, by its extension; null for any other file. */
  const CONVERTIBLE: Readonly<Record<string, "docx" | "xlsx" | "pptx">> = {
    ".doc": "docx",
    ".dot": "docx",
    ".docm": "docx",
    ".wps": "docx",
    ".odt": "docx",
    ".wpd": "docx",
    ".xls": "xlsx",
    ".xlt": "xlsx",
    ".xlsm": "xlsx",
    ".xlsb": "xlsx",
    ".et": "xlsx",
    ".ods": "xlsx",
    ".ppt": "pptx",
    ".pot": "pptx",
    ".pps": "pptx",
    ".pptm": "pptx",
    ".dps": "pptx",
    ".odp": "pptx",
  };

  /**
   * The newer format a Word, Excel or PowerPoint 97–2003 file under a newer one's name converts
   * to (#4032), told from its bytes; null for any other file, or one that can't be read.
   */
  const olderOfficeTarget = async (path: string): Promise<"docx" | "xlsx" | "pptx" | null> => {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(path));
    } catch (error) {
      (adapters.log ?? silentLogger).warn("documents.convert.unreadable", {
        code: (error as NodeJS.ErrnoException).code ?? "unknown",
      });
      return null;
    }
    const kind = contentKindOf(bytes);
    return kind && isOlderOffice(kind) ? newerFormatOf(kind) : null;
  };

  /** A file path a call gave: an absolute path, as `addDocuments` takes. */
  const filePathOf = (path: unknown): string => {
    if (typeof path !== "string" || !isAbsolute(path)) {
      throw new InvalidInputError({ key: "error.files.pathRequired" });
    }
    return path;
  };

  /**
   * Converts `path` with the LibreOffice on this computer (#762), if it is a
   * file IncarnaMind converts and one is found; `problem` says why not.
   */
  const convertedCopy = async (
    path: string,
    target: "docx" | "xlsx" | "pptx",
  ): Promise<{ converted: Uint8Array; name: string } | { problem: "unavailable" | "failed" }> => {
    const converter = adapters.officeConverter;
    if (!converter || !(await converter.available())) return { problem: "unavailable" };
    const converted = await converter.convert(path, target);
    if (converted.outcome === "failed") {
      // Never the file's name or LibreOffice's own words, which carry its path.
      (adapters.log ?? silentLogger).warn("documents.convert.failed", { target });
      return { problem: "failed" };
    }
    return { converted: converted.bytes, name: converted.name };
  };
  keepLastPickInNotes({
    db,
    settings,
    content,
    saved: (providerId) => chat.exists(providerId),
    log: adapters.log ?? silentLogger,
  });
  mindIndex.start();
  leftEmptyNotes.purge();

  // Everything a Task needs is up: those a quit or a crash left go on, or wait for the User.
  tasks.settleOrphans();

  const routeOf = (classifier: TaggingClassifier): TaggingRoute => {
    const service = tagging.service(classifier);
    if (service) return { where: "cloud", service };
    // A host without its account yet sends nowhere; it isn't on this computer.
    return classifier.kind === "decision" ? { where: "none" } : { where: "local" };
  };
  const taggingModels = async (): Promise<TaggingModels> => {
    const hadModel = tagsWith() !== null;
    const models = await tagging.models();
    if (!hadModel && tagsWith() !== null && !lifetime.signal.aborted) {
      tagger.resume();
      library.resume();
    }
    return models;
  };

  // Async on purpose: the renderer reaches these over IPC, and a future hosted core may be remote.
  api = {
    createMind: async (input) =>
      leftEmptyNotes.made(input, () =>
        makeMind(parseCreateMindInput(input), {
          headed: isRecord(input) && input.headed === true,
          model: isRecord(input) ? parseMindModel(input.model) : null,
          scope: isRecord(input) && input.scope != null ? parseSearchScope(input.scope) : null,
        }),
      ),
    duplicateMind: async (mindId) => {
      const source = minds.get(mindId);
      const name = mindName(source) || translate(settings.get().language, "mind.untitled");
      const settingsOfSource = content.readSettings(source.id, (mindSettings) => [
        ...mindSettings.entries(),
      ]);
      const copy = makeMind({
        title: translate(settings.get().language, "mind.copyName", { name }),
        kind: parseKind(source.kind) ?? DEFAULT_MIND_KIND,
        folderId: source.folderId,
      });
      content.apply(copy.id, content.state(source.id));
      // The copy is the source's, choices included: the new-Mind defaults makeMind wrote would
      // otherwise race the source's in the merge, and one of the two would win by client id.
      content.editSettings(copy.id, (mindSettings) => {
        for (const key of [...mindSettings.keys()]) mindSettings.delete(key);
        for (const [key, value] of settingsOfSource) {
          if (key !== APPLIED_CHANGE_KEY) mindSettings.set(key, value);
        }
      });
      wordImports.copyPackage(source.id, copy.id);
      minds.setDuplicatedFrom(copy.id, source.id);
      return minds.get(copy.id);
    },
    saveMindAsSource: async (mindId) => mindSources.use(writableMind(mindId).id),
    updateMindSourceSnapshot: async (mindId) => mindSources.update(writableMind(mindId).id),
    restoreMindSourceSnapshot: async (documentId, input) => {
      if (
        !isRecord(input) ||
        typeof input.text !== "string" ||
        typeof input.snapshotAt !== "string" ||
        Number.isNaN(new Date(input.snapshotAt).getTime())
      )
        throw new InvalidInputError({ key: "error.mindSource.restore" });
      return mindSources.restore(documentId, {
        text: input.text,
        snapshotAt: input.snapshotAt,
      });
    },
    removeMindSource: async (mindId) => mindSources.remove(writableMind(mindId).id),
    checkWordFile: async (path, folderId) => wordImports.check(path, folderId),
    importWordFile: async (input) => {
      const path = isRecord(input) && typeof input.path === "string" ? input.path : null;
      // A .doc's converted copy is not the User's original: it is never added as one, and its
      // temporary folder goes once the import is done.
      const converted = path !== null && wordConversions.has(path);
      try {
        return await wordImports.import(
          converted && isRecord(input) ? { ...input, addOriginal: false } : input,
        );
      } finally {
        if (path !== null) await discardWordCopy(path);
      }
    },
    discardWordFile: async (pathInput) => {
      await discardWordCopy(filePathOf(pathInput));
    },
    addWordOriginal: async (mindId, path) => {
      const mind = writableMind(mindId);
      return wordImports.addOriginal(mind.id, path);
    },
    convertWordFile: async (pathInput) => {
      const path = filePathOf(pathInput);
      if (![".doc", ".dot"].includes(extname(path).toLowerCase())) {
        return { outcome: "problem", problem: "unsupported" };
      }
      const copy = await convertedCopy(path, "docx");
      if ("problem" in copy) return { outcome: "problem", problem: copy.problem };
      const folder = await mkdtemp(join(adapters.paths.tempDir ?? tmpdir(), "incarnamind-word-"));
      const converted = join(folder, copy.name);
      try {
        await writeFile(converted, copy.converted, { mode: 0o600 });
      } catch (error) {
        await rm(folder, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
      wordConversions.set(converted, folder);
      return { outcome: "converted", path: converted, name: copy.name };
    },
    officeConverter: async () => ({
      available: adapters.officeConverter ? await adapters.officeConverter.available() : false,
    }),
    convertWithOffice: async (pathInput) => {
      const path = filePathOf(pathInput);
      const target = CONVERTIBLE[extname(path).toLowerCase()] ?? (await olderOfficeTarget(path));
      if (!target) return { outcome: "problem", problem: "unsupported" };
      const copy = await convertedCopy(path, target);
      if ("problem" in copy) return { outcome: "problem", problem: copy.problem };
      const document = await documents.addConverted({
        from: basename(path),
        name: copy.name,
        kind: target,
        bytes: copy.converted,
      });
      return { outcome: "added", document };
    },
    showSkippedFile: async (pathInput) => {
      const path = filePathOf(pathInput);
      if (!skippedForShowing.has(path)) {
        throw new InvalidInputError({ key: "error.files.notSkipped.show" });
      }
      if (!adapters.shell) throw new Error("This copy of IncarnaMind can't show files.");
      adapters.shell.showItemInFolder(path);
    },
    wordFonts: async (mindId) => {
      const mind = minds.get(mindId);
      return content.peek(mind.id, (fragment) => {
        const look = fragment.doc && wordLookOf(fragment.doc);
        return look ? wordFontsOf(look) : [];
      });
    },
    listMinds: async () => listedMinds(),
    renameMind: async (mindId, title) => {
      const mind = minds.rename(mindId, title);
      mindsChanged();
      // A joined Transcript's name follows its Note (#2579): every view reads the Document's name.
      renameJoinedTranscripts(mind);
      // A Meeting being recorded takes its words from the title too (#1031).
      noteReadAgain?.(mind.id);
      return mind;
    },
    deleteMind: async (mindId) => {
      await removeMind(mindId);
    },
    openMind: async (mindId) => {
      const mind = minds.get(mindId);
      // A Mind this version may only read is shown from what is stored: nothing is
      // settled, compacted or written, so its Yjs state stays exactly as it was.
      if (!isKnownKind(mind.kind)) {
        return { mind, access: "update-required", state: Y.encodeStateAsUpdate(new Y.Doc()) };
      }
      const prepared = content.prepareOpen(mind.id, (version) => accessFor(mind.kind, version));
      if (prepared.access === "read-only") {
        return {
          mind,
          access: prepared.access,
          state: prepared.state ?? content.storedState(mind.id),
        };
      }
      await wordImports.convertParts(mind.id);
      rebuildFigureRetention(mind.id);
      settleUnfinished(mind.id);
      return { mind, access: prepared.access, state: content.state(mind.id) };
    },
    applyMindUpdate: async (mindId, update) => {
      const id = writableMind(leftEmptyNotes.written(mindId)).id;
      const apply = () => content.apply(id, update);
      const applied = () =>
        ownAiConversations.noteChanged(
          id,
          touchedBy(
            content.read(id, (b) => b.doc),
            apply,
          ),
        );
      if (!usageData.isSending()) return applied();
      const before = content.read(id, (blocks) =>
        blocks.doc ? acceptedFixAskRequests(blocks.doc) : new Set<string>(),
      );
      applied();
      const after = content.read(id, (blocks) =>
        blocks.doc ? acceptedFixAskRequests(blocks.doc) : new Set<string>(),
      );
      for (const requestId of after) {
        if (!before.has(requestId)) recordFixAskLanded(requestId);
      }
    },
    unsavedChanges: async () => unsaved.summary(),
    saveChangesAgain: async () => {
      content.storeWaiting();
      return unsaved.summary();
    },
    takeLostChanges: async () => unsaved.takeLost(),
    closeMind: async (mindId) => {
      content.close(parseMindId(mindId));
    },
    settleUnfinished: async (mindId) => {
      const mind = minds.get(mindId);
      if (!isKnownKind(mind.kind)) return;
      if (accessFor(mind.kind, content.contentVersion(mind.id)) === "read-only") return;
      settleUnfinished(mind.id);
    },
    saveCheckpoint: async (mindId, reason) => checkpoints.save(mindId, reason),
    listCheckpoints: async (mindId) => checkpoints.list(mindId),
    compareCheckpoints: async (input) => checkpoints.compare(input),
    restoreCheckpoint: async (mindId, checkpointId) => checkpoints.restore(mindId, checkpointId),
    renameCheckpoint: async (mindId, checkpointId, name) =>
      checkpoints.rename(mindId, checkpointId, name),
    askInConversation: async (input) =>
      answers.askInConversation(conversations.parseQuestion(input)),
    regenerateConversationAnswer: async (input) => {
      if (conversations.answer(conversations.questionOf(input).answerId)?.steps?.meetingHelpAgent)
        throw new InvalidInputError({ key: "error.meeting.callHelpAgentRetry" });
      return answers.regenerateInConversation(input);
    },
    countScopeDocuments: async (scope) => {
      const wanted = parseSearchScope(scope);
      return documents.searchableCount(scopeDocuments(wanted) ?? undefined);
    },
    stopConversationAnswer: async (input) => answers.stopInConversation(input),
    checkAnswerAgain: (input) => answers.checkAnswerAgain(input),
    estimateAnswerCheck: (input) => answers.estimateAnswerCheck(input),
    usualAnswerWait: async (answerId) => conversations.usualWait(answerId),
    listConversations: async (options) => conversations.list(options),
    getConversation: async (conversationId) => conversations.content(conversationId),
    searchConversations: async (query) => conversations.search(query),
    searchMinds: async (query) => {
      const unlisted = new Set(
        listedMinds()
          .filter((mind) => !isListedMind(mind))
          .map((mind) => mind.id),
      );
      return mindIndex.search(query).filter((match) => !unlisted.has(match.mindId));
    },
    listMindSnippets: async () => {
      const leading = mindIndex.leadingLines();
      return minds.list().flatMap((mind) => {
        const text = lineUnderName(leading.get(mind.id) ?? [], mindName(mind));
        return text ? [{ mindId: mind.id, text }] : [];
      });
    },
    readMindContents: async (mindIds) => {
      if (!Array.isArray(mindIds)) {
        throw new InvalidInputError("A list of Note ids must be an array.");
      }
      const found: MindContentSnapshot[] = [];
      for (const mindId of mindIds) {
        if (typeof mindId !== "string") {
          throw new InvalidInputError("A Note id must be text.");
        }
        let mind: Mind;
        try {
          mind = minds.get(mindId);
        } catch (error) {
          // A Mind deleted since Home listed it has no state to show; anything else is real.
          if (error instanceof NotFoundError) {
            mindSnapshots.forget(mindId);
            continue;
          }
          throw error;
        }
        const snapshot = await mindSnapshots.read(mindId, () => ({
          versions: versionsFor(mind.id),
          folderId: mind.folderId,
        }));
        found.push({ ...snapshot, judged: reframed.of(mindId) });
      }
      return found;
    },
    upgradeKeywordIndex: () => documents.upgradeKeywordIndex(),
    fillTextFingerprints: () => documents.fillTextFingerprints(),
    // The Library lists the examples until the User has a Document of their own (#1942), so a first
    // search looks in them; from the first Document of the User's own on, they are left out before
    // the search's limit, so they never take one of its places.
    searchDocumentText: async (query, options) => {
      const example = examples.made().documentIds;
      const own = documents.hasDocumentOutside(example);
      return documents.searchText(query, {
        ...options,
        ...(own ? { excludeDocumentIds: example } : {}),
      });
    },
    renameConversation: async (conversationId, title) => {
      const conversation = conversations.rename(conversationId, title);
      conversationsChanged();
      return conversation;
    },
    deleteConversation: async (conversationId) => removeConversation(conversationId),
    resolveReference: async (input) => {
      const reference = parseReference(input);
      if (!reference) throw new InvalidInputError("That isn't a reference IncarnaMind can follow.");
      const found =
        reference.artifactKind === "mind"
          ? minds.locate(reference.artifactId)
          : conversations.locate(reference.artifactId, reference.anchor.messageId);
      if (!found) return { status: "gone", reference };
      return found.deletedAt === null
        ? { status: "available", reference, name: found.name }
        : { status: "deleted", reference, name: found.name, deletedAt: found.deletedAt };
    },
    applyAskedChanges: async (input) => askedChanges.apply(input),
    undoAskedChanges: async (undoId) => askedChanges.undo(undoId),
    redoAskedChanges: async (undoId) => askedChanges.redo(undoId),
    undoAgentChange: async (step) => agentChanges.undo(step),
    redoAgentChange: async (step) => agentChanges.redo(step),
    claimAgentChange: async (step) => agentChanges.claim(step),
    releaseAskedChanges: async (undoId) => askedChanges.release(undoId),
    addToNote: (input) => noteAdding.add(input),
    undoAddToNote: async (input) => noteAdding.undo(input),
    listNoteConversations: async () => noteConversations.list(),
    getSettings: async () => settings.get(),
    getLayout: async (windowId) => layouts.get(windowId),
    changeLayout: async (windowId, change) =>
      layouts.change(windowId, checkTargets.tabOf(parseLayoutChange(change))),
    setNotesInUse: async (windowId, mindIds) => leftEmptyNotes.setInUse(windowId, mindIds),
    updateSettings: async (patch) => {
      // Each chat model chosen (default, quick tasks, images) must be on a saved provider.
      const user = isRecord(patch) && isRecord(patch.user) ? patch.user : {};
      const chatModel = user.chatModel;
      for (const choice of [chatModel, user.quickTasksModel, user.imageModel]) {
        if (isChatModelChoice(choice) && !chat.exists(choice.providerId)) {
          throw new InvalidInputError("That chat provider doesn't exist.");
        }
      }
      const scriptsWere = settings.get().device.skillScriptsEnabled;
      let change = patch;
      // Suggestions turned on: the User allows what they send first. Declined, they stay as they were.
      if (isRecord(patch) && isRecord(patch.user) && patch.user.suggestWhileWriting === true) {
        if (!(await suggestions.allow())) {
          const { suggestWhileWriting: _declined, ...user } = patch.user;
          change = { ...patch, user };
        }
      }
      const device = isRecord(patch) && isRecord(patch.device) ? patch.device : {};
      const route = device.transcriptionRoute;
      if (route !== undefined) await cloudTranscription.check(route);
      const choosesDecision = device.checkDecisionModel !== undefined;
      if (choosesDecision) await decisionChoice.check(device.checkDecisionModel);
      const languageWas = settings.get().language;
      let updated = settings.update(change);
      // Choosing a decision model for checks where its line says what goes to its host is the consent.
      if (choosesDecision) {
        // An Undo of an earlier turn-off in Privacy never brings back a choice changed since.
        checkDecisionTakenBack = null;
        await decisionChoice.chose(updated.device.checkDecisionModel);
        await dataFlowsChanged();
        // Another change may have been saved while this waited: what is told is what is kept now.
        updated = settings.get();
      }
      // Choosing a cloud service where its line says meeting audio goes to it is the consent (ADR-0022).
      let dropped = Promise.resolve();
      if (route !== undefined) {
        cloudTranscription.chose(updated.device.transcriptionRoute);
        dropped = transcriptionGateChanged();
      }
      if (!updated.user.suggestWhileWriting) suggestions.stop();
      events.emit("settings.changed", updated);
      // Skill scripts turned off: none runs any more, and none waits to.
      if (scriptsWere && !updated.device.skillScriptsEnabled) {
        approvals.denyScripts();
        scriptRunner.stopAll();
      }
      const flowChanged = syncChatFlow();
      if (chatModel !== undefined || flowChanged) await readinessChanged();
      // Automatic may tag with another model now.
      else if (user.quickTasksModel !== undefined || user.imageModel !== undefined)
        await taggingChanged();
      // The examples follow the new language before this returns, so whoever awaits it can rely on it.
      if (updated.language !== languageWas) {
        // Each kind's Tag is named in the interface's language: switching it renames them (#2339).
        events.emit("tags.changed", tags.list());
        events.emit("organizeReview.changed", { count: organizeReview.count() });
        await examples
          .followLanguage()
          .catch((error) => console.error("The example Minds didn't follow the language:", error));
      }
      await dropped;
      return updated;
    },
    addDocuments,
    saveWebPage: async (input) => {
      const folderId = isRecord(input) ? input.folderId : undefined;
      if (
        folderId !== undefined &&
        folderId !== null &&
        !library.snapshot().groups.some((group) => group.id === folderId)
      ) {
        throw new NotFoundError({ key: "error.folder.notFound" });
      }
      const since = now();
      // A save under way for the other side of a wall is never joined: the User's Folder would
      // take a turn's page across it, or never get its own (#2243).
      const into = typeof folderId === "string" ? walledFolderId(folderId) : null;
      let made = false;
      const result = await webPages.save(
        input,
        () => {
          made = true;
        },
        undefined,
        "user",
        { key: wallKey(into) },
      );
      let filed = false;
      if (result.outcome === "saved" && !result.existing && typeof folderId === "string") {
        // Judged at the filing (#2250): a page this save only joined another's goes nowhere its
        // Folder moved to a wall meanwhile, and the User's own page goes where that wall now is.
        const now = walledFolderId(folderId);
        if (made || now === into) filed = fileWithin(result.document.id, now, folderId) !== null;
      }
      const notFiled =
        result.outcome === "saved" && !result.existing && typeof folderId === "string" && !filed;
      const added: Pick<AddDocumentsResult, "documents" | "skipped"> =
        result.outcome === "saved"
          ? { documents: [result.document], skipped: [] }
          : { documents: [], skipped: [{ path: result.address, reason: "unreadable" }] };
      usageData.record({ event: "documents_added", fields: addedCounts(added, since) });
      return result.outcome === "saved"
        ? {
            ...result,
            document: documents.get(result.document.id),
            ...(notFiled ? { notFiled: true as const } : {}),
          }
        : result;
    },
    keepWebPageLook: async (documentId) => webPages.keepLook(documentId),
    fetchWebPageAgain: async (documentId, options) => webPages.fetchAgain(documentId, options),
    wallOfTurn: async (input) => turnWall(parseTurnPlace(input)),
    saveTextAsDocument: async (input) => {
      if (!isRecord(input) || typeof input.text !== "string" || input.text.trim() === "") {
        throw new InvalidInputError("There is no text to save.");
      }
      const place = parseTurnPlace(input);
      let wall: string | null;
      try {
        wall = turnWall(place);
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
        const key = place.mindId !== null ? "error.paste.noteGone" : "error.paste.conversationGone";
        throw new NotFoundError({ key });
      }
      if (filedWithin(wall, null) === null) {
        throw new InvalidInputError({ key: "error.folder.notFiled" });
      }
      const title = typeof input.name === "string" ? input.name : "";
      const folder = join(dataDir, "Saved text");
      mkdirSync(folder, { recursive: true });
      const text = input.text.endsWith("\n") ? input.text : `${input.text}\n`;
      const name = await writeNewFile(
        folder,
        `${safeFileName(title, "Pasted text")}.md`,
        new TextEncoder().encode(text),
      );
      const { documents: added } = await documents.add([join(folder, name)]);
      const saved = added[0];
      if (!saved) throw new InvalidInputError("The text couldn't be saved.");
      // Judged again at the filing (#2250): a Folder that gained a wall between the paste and the
      // Save, or while it was written, takes the paste by the wall it has now.
      let atFiling: string | null = null;
      try {
        atFiling = turnWall(place);
      } catch (error) {
        // Deleted while it was written: nothing more is filed, and the text stays saved.
        if (!(error instanceof NotFoundError)) throw error;
      }
      fileWithin(saved.id, atFiling, null);
      return saved;
    },
    listDocuments: async (options) => {
      const { folderId, includeSubfolders, tagId, linkedFolderId } = parseListOptions(options);
      const folder = folderId === undefined ? undefined : folders.get(folderId);
      return documents.list({
        folderIds: folder && (includeSubfolders ? folders.subtree(folder.id) : [folder.id]),
        tagId: tagId === undefined ? undefined : tags.get(tagId).id,
        linkedFolderId,
      });
    },
    renameDocument: async (id, name) => {
      const renamed = documents.rename(id, name);
      events.emit("documents.renamed", [renamed]);
      return renamed;
    },
    setTranscriptSpeakers: async (input) => {
      if (!isRecord(input)) throw new InvalidInputError({ key: "error.transcript.speakersUnheld" });
      if (Object.hasOwn(input, "expectedSpeakers") || Object.hasOwn(input, "expectedContentHash")) {
        assertReviewUnchanged(input, documents.get(input.documentId));
      }
      const updated = documents.setSpeakers(input.documentId, input.speakers);
      events.emit("documents.speakersChanged", [updated]);
      return updated;
    },
    deleteDocument: async (id) => removeDocuments(deletable([id])),
    deleteDocuments: async (ids) => removeDocuments(deletable(ids)),
    retryDocument: async (id) => documents.retry(id),
    readHiddenSheets: async (id, readHidden) => documents.readHiddenSheets(id, readHidden),
    unlockDocument: async (input) => {
      const { documentId, password } = parseUnlock(input);
      const document = documents.getMany([documentId])[0];
      if (!document) throw new NotFoundError({ key: "error.document.notFound" });
      if (document.kind !== "pdf") throw new InvalidInputError({ key: "error.document.notPdf" });
      const bytes = await readFile(await documents.filePath(documentId));
      if (!(await pdfIsLocked(bytes))) {
        throw new InvalidInputError({ key: "error.document.notLocked" });
      }
      if (!(await pdfOpensWith(bytes, password))) return { kind: "wrong-password" };
      await pdfPasswords.keep(documentId, password);
      events.emit("documentPasswords.changed", pdfPasswords.kept());
      const failed = document.status === "failed";
      return { kind: "unlocked", document: failed ? documents.retry(documentId) : document };
    },
    forgetDocumentPassword: async (id) => forgetPasswords([parseDocumentId(id)]),
    documentPasswordFor: async (id) => {
      const document = documents.getMany([parseDocumentId(id)])[0];
      if (document?.kind !== "pdf" || !viewing.isShown(document.id)) return null;
      return (await pdfPasswords.of(document.id)) ?? null;
    },
    listDocumentPasswords: async () => {
      const kept = pdfPasswords.kept();
      return documents.getMany(kept).map((each) => each.id);
    },
    readDocumentText: async (id) => documents.readText(id),
    readVersionText: async (input) => documents.readVersionText(input),
    readCitedPage: async (input) => {
      const id = isRecord(input) ? input.documentId : undefined;
      if (typeof id === "string" && documents.getMany([id]).length === 0) {
        throw new NotFoundError({ key: "error.document.notFound" });
      }
      return citedPages.image(input);
    },
    readScannedText: async (id) => documents.readScannedText(id),
    readScannedQuote: async (input) => documents.readScannedQuote(parseQuoted(input)),
    readableQuote: async (input) => documents.readableQuote(parseQuoted(input), true),
    previewLinkedFolder: (path) => documents.linkedFolders.preview(path),
    addLinkedFolder: async (path, options) => {
      const dropped = library.target(options);
      const rebind =
        isRecord(options) && typeof options.rebind === "string" ? options.rebind : null;
      const before = documents.linkedFolders.list();
      const bindings = new Map(
        before.map((each) => [each.id, library.boundToLinkedFolder(each.id, each.folderId)]),
      );
      const linked = await documents.linkedFolders.add(path);
      const known = before.some((each) => each.id === linked.id);
      // Linking makes its Folder at once, inside the one it was dropped on (#3613).
      const { bound, merged } = known
        ? { bound: null, merged: [] }
        : db.transaction(() => {
            const regrouped = rebindMerged(before, bindings, linked);
            // Undo of an unlink links it again into the Folder it had, as it was.
            const kept =
              rebind !== null &&
              (library.folders().some((each) => each.id === rebind) || restoreRemoved(rebind));
            const made = kept
              ? {
                  folder: library.bind(rebind, linked.folderId),
                  filed: fileUnder([linked.folderId]),
                }
              : bindFolderOnDisk(
                  linked.folderId,
                  // The Folder it was dropped on, deleted while the folder was linked: at the top level.
                  dropped !== null && library.folders().some((each) => each.id === dropped)
                    ? dropped
                    : null,
                );
            nestMerged(regrouped, made.folder.id);
            return { bound: made, merged: regrouped };
          });
      // Its first scan only starts adding Documents once this has returned. They are filed as they
      // are found, in the Folder bound to them then (ADR-0030), never by the batch (#3613).
      const batchId = batches.begin(known ? dropped : null);
      // A folder inside one already linked adds nothing: its scans aren't this batch.
      if (known) batches.done(batchId);
      else batches.linking(batchId, linked);
      usageData.record({ event: "folder_linked", fields: {} });
      return { ...linked, batchId, bound, merged };
    },
    listLinkedFolders: async () => documents.linkedFolders.list(),
    listUnreadFiles: async (scope) => unreadIn(parseSearchScope(scope)),
    locateLinkedFolder: (linkedFolderId, path) =>
      documents.linkedFolders.locate(linkedFolderId, path),
    removeLinkedFolder: async (linkedFolderId, options) =>
      unlinkFolder(linkedFolderId, options?.keep),
    listKeptCitationTexts: async () => documents.keptCitationTexts(),
    updateReference: async (documentId, patch) => references.update(documentId, patch),
    restoreReference: async (documentId, before, fields) =>
      references.restore(documentId, before, fields),
    confirmReference: async (documentId) => references.confirm(documentId),
    lookUpReference: (documentId) => references.lookUp(documentId),
    checkReferences: (mindId, options) =>
      referenceChecks.check(mindId, isRecord(options) && options.again === true),
    stopReferenceCheck: async (mindId) => referenceChecks.stop(mindId),
    listSourceProviders: () => sources.list(),
    setSourceProviderKey: (providerId, key) => sources.setKey(providerId, key),
    findSources: (input) => sources.search(input),
    addFoundSource: (input) => sources.add(input),
    importReferences: (path) => referenceImport.run(path),
    undoReferenceImport: async (importId) => {
      referenceImport.undo(importId);
    },
    addImportedReferenceFiles: (importId) => referenceImport.addFiles(importId),
    listUnmatchedReferences: async () => referenceImport.unmatched(),
    addReferenceFile: (recordId, path) => referenceImport.addFile(recordId, path),
    getExamples: async (group) => examples.status(group),
    isExampleDocument: async (documentId) => isExampleDocument(documentId),
    offerExamples: async () => examples.offer(minds.list().length > 0),
    firstRunSetup: async () => firstRun.status(),
    saveFirstRunProgress: async (progress) => firstRun.saveProgress(progress),
    finishFirstRunSetup: (work) => firstRun.finish(work),
    sendWorkPicked: async (work) => firstRun.sendPicks(work),
    createExamples: async (group) => examples.create(group),
    removeExamples: async (group) => examples.remove(group),
    restoreExamples: async (group) => examples.restore(group),
    setLinkedFolderLayout: async (linkedFolderId, layout) =>
      documents.linkedFolders.setLayout(linkedFolderId, layout),
    setLinkedFolderPaused: async (linkedFolderId, paused) =>
      documents.linkedFolders.setPaused(linkedFolderId, paused),
    downloadOnlineOnlyFiles: async (linkedFolderId) =>
      documents.linkedFolders.downloadOnlineOnly(linkedFolderId),
    recheckCitation: async (input) => {
      if (!isRecord(input) || typeof input.documentId !== "string" || input.documentId === "") {
        throw new InvalidInputError("recheckCitation needs the Citation's Document id.");
      }
      const page = (value: unknown) =>
        typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
      // Left out, the Note can't be judged, so it is never taken as one outside a wall.
      if (input.mindId !== null && typeof input.mindId !== "string") {
        throw new InvalidInputError({ key: "error.citation.recheckNote" });
      }
      // A conversation named must be one that can be judged; left out, the Citation is browsing.
      if (
        input.conversationId !== undefined &&
        input.conversationId !== null &&
        (typeof input.conversationId !== "string" || input.conversationId === "")
      ) {
        throw new InvalidInputError({ key: "error.citation.recheckPlace" });
      }
      const asked = {
        documentId: input.documentId,
        quote: typeof input.quote === "string" ? input.quote : "",
        pageFrom: page(input.pageFrom),
        pageTo: page(input.pageTo) ?? page(input.pageFrom),
        contentHash: typeof input.contentHash === "string" ? input.contentHash : null,
        quotedWords: parseQuotedWords(input.quotedWords),
        ...(input.location !== undefined && { location: parseLocation(input.location) }),
        mindId: input.mindId,
        conversationId: input.conversationId ?? null,
      };
      const checked = recheckIn(asked);
      if (input.lookElsewhere !== true || !quoteNotAtItsPlace(checked)) return checked;
      return { ...checked, elsewhere: await lookElsewhere(asked, checked.contentHash) };
    },
    citeSelection: async (input) => {
      if (!isRecord(input) || !Array.isArray(input.parts)) {
        throw new InvalidInputError({ key: "error.selection.none" });
      }
      const area = input.area === undefined ? undefined : selectionArea(input.area);
      const parts = input.parts.map(parseSelectedPart);
      if (parts.every((part) => part.text.trim() === "") && area === undefined) {
        throw new InvalidInputError({ key: "error.selection.none" });
      }
      const unit =
        typeof input.unit === "number" && Number.isInteger(input.unit) && input.unit >= 1
          ? input.unit
          : null;
      const around = parseAround(input.around);
      const documentId = parseDocumentId(input.documentId);
      if (input.mindId !== undefined) {
        // One in Recently deleted is behind no wall `walledDocument` sees, so none may be cited.
        if (documents.getMany([documentId]).length === 0) {
          throw new NotFoundError({ key: "error.document.gone" });
        }
        if (walledDocument(documentId) !== walledFolder(parseMindId(input.mindId))) {
          throw new InvalidInputError({ key: "error.folder.wall" });
        }
      }
      return citeSelection(documents, {
        documentId,
        parts,
        ...(area !== undefined && { area }),
        unit,
        ...(around && { around }),
      });
    },
    createAnnotation: async (input) => {
      if (!isRecord(input) || !Array.isArray(input.parts)) {
        throw new InvalidInputError({ key: "error.selection.none" });
      }
      const parts = input.parts.map(parseSelectedPart);
      const area = input.area === undefined ? undefined : selectionArea(input.area);
      if (parts.every((part) => part.text.trim() === "") && area === undefined) {
        throw new InvalidInputError({ key: "error.selection.none" });
      }
      const unit =
        typeof input.unit === "number" && Number.isInteger(input.unit) && input.unit >= 1
          ? input.unit
          : null;
      const around = parseAround(input.around);
      const documentId = parseDocumentId(input.documentId);
      const cited = citeSelection(documents, {
        documentId,
        parts,
        ...(area && { area }),
        unit,
        ...(around && { around }),
      });
      const unsure = cited.check === "cant-check" && cited.checkReason === "unsure-word";
      // A region of a picture is cited as a picture: there is nothing in it to check.
      const pictured = area !== undefined && cited.checkReason === "picture";
      // A picture's place is its page: a region on a Unit the Document doesn't have is refused.
      if (pictured && cited.location === null) {
        throw new InvalidInputError({ key: "error.annotation.refused" });
      }
      if (cited.check !== "found" && !unsure && !pictured) {
        throw new InvalidInputError({
          key:
            cited.checkReason === "too-many-pages"
              ? "error.annotation.refused.pages"
              : cited.checkReason === "in-several-places"
                ? "error.annotation.refused.places"
                : cited.checkReason === "no-text"
                  ? "error.annotation.refused.noText"
                  : "error.annotation.refused",
        });
      }
      const saved = annotations.create({
        documentId,
        parts,
        colour: input.colour,
        note: typeof input.note === "string" ? input.note : null,
        ...(area && { area }),
        unit,
        ...(around && { around }),
        ...cited,
      });
      annotationsChanged(documentId);
      return saved;
    },
    listAnnotations: async (documentId) => annotations.list(parseDocumentId(documentId)),
    annotationsIn: async (input) => {
      if (!isRecord(input)) throw new InvalidInputError({ key: "error.annotation.collect" });
      const colour = typeof input.colour === "string" ? input.colour : undefined;
      return annotations.in({
        ...(typeof input.documentId === "string" && { documentId: input.documentId }),
        ...(typeof input.folderId === "string" && { folderId: input.folderId }),
        ...(colour !== undefined && { colour: colour as AnnotationColour }),
      });
    },
    annotationCounts: async () => annotations.counts(),
    updateAnnotation: async (id, edit) => {
      if (typeof id !== "string" || id === "")
        throw new InvalidInputError({ key: "error.annotation.needed" });
      if (!isRecord(edit)) throw new InvalidInputError({ key: "error.annotation.edit" });
      const changed = annotations.update(id, {
        ...(edit.note !== undefined && { note: edit.note as string | null }),
        ...(edit.colour !== undefined && { colour: edit.colour as AnnotationColour }),
      });
      annotationsChanged(changed.documentId);
      return changed;
    },
    deleteAnnotation: async (id) => {
      if (typeof id !== "string" || id === "")
        throw new InvalidInputError({ key: "error.annotation.needed" });
      const removed = annotations.remove(id);
      annotationsChanged(removed.documentId);
      return removed;
    },
    restoreAnnotation: async (id) => {
      if (typeof id !== "string" || id === "")
        throw new InvalidInputError({ key: "error.annotation.needed" });
      const restored = annotations.restore(id);
      annotationsChanged(restored.documentId);
      return restored;
    },
    searchAnnotations: async (query, options) => {
      if (typeof query !== "string")
        throw new InvalidInputError({ key: "error.annotation.search" });
      const limit =
        isRecord(options) && typeof options.limit === "number" && options.limit > 0
          ? Math.min(Math.floor(options.limit), 200)
          : 50;
      return annotations.search(query, limit);
    },
    saveAnnotationsExport: async (documentId) => {
      const id = parseDocumentId(documentId);
      if (annotations.list(id).length === 0) return { status: "empty" };
      const { name, text } = annotations.markdown(id, settings.get().language);
      return saveExport(name, new TextEncoder().encode(text), null);
    },
    searchPassages: (query, options) => {
      const place = parsePassagePlace(isRecord(options) ? options.place : undefined);
      if (place === null) return documents.search(query, options);
      if (options?.documentIds !== undefined) {
        throw new InvalidInputError({ key: "error.search.place" });
      }
      const documentIds = documentsToSearch(parseSearchScope(options?.scope), place);
      return documents.search(query, {
        mode: options?.mode,
        limit: options?.limit,
        ...(documentIds !== null && { documentIds }),
      });
    },
    findPassages: async (input) => {
      if (!isRecord(input) || typeof input.text !== "string") {
        throw new InvalidInputError({ key: "error.cite.words" });
      }
      const scope = parseSearchScope(input.scope);
      const mindId = typeof input.mindId === "string" && input.mindId !== "" ? input.mindId : null;
      const found = await citing.findPassages(input.text, scopeDocuments(scope, mindId));
      // The User's own workings are never offered to cite: no row of theirs, no Citation.
      return found.filter((passage) => !passage.notCited);
    },
    citePassage: async (input) => {
      if (!isRecord(input) || typeof input.passageId !== "string" || input.passageId === "") {
        throw new InvalidInputError({ key: "error.cite.passage" });
      }
      const text = typeof input.text === "string" ? input.text : "";
      const quote = citing.quoteFor(input.passageId, text);
      return quote === null ? null : citing.citeQuote(input.passageId, quote);
    },
    searchEvidence: async (query, options) => {
      if (typeof query !== "string") throw new InvalidInputError("A search query must be text.");
      if (options !== undefined && !isRecord(options)) {
        throw new InvalidInputError("searchEvidence's options must be an object.");
      }
      const scope = parseSearchScope(options?.scope);
      const mindId = typeof options?.mindId === "string" ? options.mindId : null;
      const checked = parseCheckedDocument(options?.checked);
      await evidence.ready(undefined, () => checked);
      const found = await evidence.search(
        query,
        evidence.scope(mindId, scopeDocuments(scope, mindId), checked),
      );
      return { passages: found.passages.map(passageResult), excluded: found.excluded };
    },
    setCountedAsEvidence: async (documentId, counted) =>
      documents.setCountedAsEvidence(documentId, counted),
    setNotCited: async (documentId, notCited) => documents.setNotCited(documentId, notCited),
    getEmbeddingModel: async () => embeddingModel.status(),
    downloadEmbeddingModel: async () => embeddingModel.retry(),
    getTextRecognitionModel: async () =>
      textRecognitionModel?.status() ?? textRecognitionUnavailable,
    getPythonRuntime: async () => pythonRuntime?.status() ?? null,
    downloadTextRecognitionModel: async () =>
      textRecognitionModel?.retry() ?? textRecognitionUnavailable,

    getEmbeddingSettings: () => embeddingSettings(),
    saveEmbeddingProvider: async (input) => {
      await embedding.save(input);
      return embeddingSettings();
    },
    testEmbeddingConnection: (input) => loggingTest("embedding")(embedding.test(input)),
    retryEmbedding: async () => {
      embedding.retry();
      return embeddingSettings();
    },
    setLocalOnly: (enabled) => filesClosing.localMode(setLocalOnly(enabled), enabled),

    getRerankSettings: () => rerank.status(),
    downloadRerankingModel: async () => {
      await rerank.download();
      return rerankChanged();
    },
    saveRerankSettings: async (input) => {
      await rerank.save(input);
      return rerankChanged();
    },
    removeRerankSettings: async () => {
      await rerank.remove();
      return rerankChanged();
    },
    getOlderKeys: async () => {
      const jobs: OlderKeyJob[] = [];
      if ((await embedding.olderKey()) === "other") jobs.push("embeddings");
      if ((await rerank.olderKey()) === "other") jobs.push("rerank");
      return jobs;
    },
    switchToAccountKey: async (job) => {
      if (job === "embeddings") await embedding.forgetOlderKey();
      else if (job === "rerank") {
        await rerank.forgetOlderKey();
        await rerankChanged();
      } else throw new InvalidInputError({ key: "error.olderKey.job" });
    },
    testRerankConnection: (input) => loggingTest("rerank")(rerank.test(input)),

    listChatProviders: () => chat.list(),
    saveChatProvider: async (input) => {
      const provider = await chat.save(input);
      // A new key or plan may reach the quick model it refused before.
      for (const key of refusedHelp) {
        if (key.startsWith(`${provider.id}\n`)) refusedHelp.delete(key);
      }
      await cloudTranscription.refreshKeys(provider.catalogId);
      transcriptionGateChanged();
      settingsChanged();
      await dataFlowsChanged();
      return provider;
    },
    deleteChatProvider: async (id) => {
      const riding = await hostsOnKeyOf(id);
      checkDecisionKeyGone(riding);
      const forgot = await stopSortingWith(
        (classifier) =>
          (classifier.kind === "decision" && riding.includes(classifier.host)) ||
          (classifier.kind === "chat" && classifier.choice.providerId === id),
      );
      const gone = (await chat.list()).find((each) => each.id === id);
      await chat.delete(id);
      // As sorting does: search and reranking on that company's account go back to built-in.
      const company = gone ? (gone.catalogId ?? gone.kind) : null;
      if (company) {
        if (await embedding.accountGone(company)) await dataFlowsChanged();
        if (await rerank.accountGone(company)) {
          await rerankChanged();
          await dataFlowsChanged();
        }
      }
      if (riding.length > 0) await decisionsChanged(await decisionHosts.list());
      else if (forgot) await taggingChanged();
      // A transcription route that used this provider's key has none now.
      await cloudTranscription.refreshKeys();
      const dropped = transcriptionGateChanged();
      settingsChanged();
      await readinessChanged();
      await dropped;
    },
    testChatConnection: (input) => loggingTest("chat")(chat.test(input)),
    testChatProvider: (providerId) => loggingTest("chat")(chat.testProvider(providerId)),
    getModelRoles: async () => ({
      quickTasks: chat.quickTasksModel(),
      images: chat.imageModel(),
      callHelp: offeredHelp(chat.modelInUse(null)),
    }),
    getChatReadiness: () => chat.readiness(),
    listChatModels: () => chat.listModels(),
    setChatModelInMenu: async (input) => chat.setInMenu(input),
    getCostSummary: async () => meter.summary(),
    estimateRun: async (input) => {
      if (!isRecord(input)) throw new InvalidInputError("estimateRun expects an object.");
      const { items, model, searches = 0, each = "answer" } = input;
      if (each !== "answer" && each !== "check" && each !== "edit") {
        throw new InvalidInputError({ key: "error.estimate.each" });
      }
      if (typeof items !== "number" || !Number.isInteger(items) || items < 0 || items > 100_000) {
        throw new InvalidInputError("items must be a whole number from 0 to 100,000.");
      }
      if (model !== undefined && !isChatModelChoice(model)) {
        throw new InvalidInputError("model must be a provider and a model.");
      }
      if (
        typeof searches !== "number" ||
        !Number.isInteger(searches) ||
        searches < 0 ||
        searches > 1_000
      ) {
        throw new InvalidInputError({ key: "error.estimate.searches", values: { max: 1_000 } });
      }
      const metered = chat.metered(model);
      if (!metered) throw new InvalidInputError("There is no model to estimate for.");
      return meter.estimate(metered, items, searches, each);
    },
    compareDocuments: (input) => inFlow("comparison", () => comparisons.compareDocuments(input)),
    fillComparisonTable: (input) =>
      inFlow("comparison", () => comparisons.fillComparisonTable(input)),
    moveComparisonColumn: (input) =>
      inFlow("comparison", async () => comparisons.moveColumn(input)),
    editComparisonColumn: (input) =>
      inFlow("comparison", async () => comparisons.editColumn(input)),
    insertComparisonColumn: (input) =>
      inFlow("comparison", async () => comparisons.insertColumn(input)),
    duplicateComparisonColumn: (input) =>
      inFlow("comparison", async () => comparisons.duplicateColumn(input)),
    removeComparisonColumn: (input) =>
      inFlow("comparison", async () => comparisons.removeColumn(input)),
    resizeComparisonColumn: (input) =>
      inFlow("comparison", async () => comparisons.resizeColumn(input)),
    setComparisonColumnHidden: (input) =>
      inFlow("comparison", async () => comparisons.hideColumn(input)),
    addComparisonRows: (input) => inFlow("comparison", async () => comparisons.addRows(input)),
    removeComparisonRow: (input) => inFlow("comparison", async () => comparisons.removeRow(input)),
    moveComparisonRow: (input) => inFlow("comparison", async () => comparisons.moveRow(input)),
    undoComparisonStructure: (input) =>
      inFlow("comparison", () => comparisons.undoStructure(input)),
    redoComparisonStructure: (input) =>
      inFlow("comparison", () => comparisons.redoStructure(input)),
    watchComparisonMind: (input) => comparisons.watchMind(input),
    unwatchComparisonMind: (input) => comparisons.unwatchMind(input),
    acknowledgeComparisonStructure: (input) => comparisons.acknowledge(input),
    stopComparisonTable: (input) => comparisons.stop(input),
    listFillingComparisons: async () => comparisons.filling(),
    listTasks: async () => tasks.list(),
    pauseTask: (taskId) => tasks.pause(taskId),
    resumeTask: (taskId) => tasks.resume(taskId),
    stopTask: (taskId) => tasks.stop(taskId),
    answerTaskAsk: (taskId, answer) => tasks.answer(taskId, answer),
    listTaskSteps: async (taskId) => tasks.listSteps(taskId),
    tellTask: async (taskId, text) => tasks.tell(taskId, text),
    untellTask: async (taskId, messageId) => tasks.untell(taskId, messageId),
    getResearchPlan: async (taskId) => research.planView(taskId),
    planResearch: (input) => inFlow("research", () => research.plan(input)),
    startResearch: (input) => inFlow("research", () => research.start(input)),

    askQuestion: async (input) => answers.ask(input),
    regenerateAnswer: async (input) =>
      answers.regenerate(input, (mindId) => checkpoints.save(mindId, "regenerate")),
    stopAnswer: async (input) => answers.stop(input),
    suggestNext: (request) => inFlow("suggestion", () => suggestions.suggest(request)),
    cancelSuggestion: async (requestId) => suggestions.cancel(requestId),
    acceptSuggestion: async (input) => suggestions.accept(input),
    getSuggestionStatus: () => suggestions.status(),
    editWithAi: (input) => edits.editWithAi(input),
    regenerateProposal: (input) => edits.regenerateProposal(input),
    cancelEdit: async (requestId) => edits.cancel(requestId),
    respondToEditAsk: async (input) => {
      if (!isRecord(input) || typeof input.requestId !== "string") {
        throw new InvalidInputError({ key: "error.edit.ask" });
      }
      editAsks.get(input.requestId)?.(input.accept === true);
    },
    checkSentences: (input) => inFlow(input.action, () => checks.checkSentences(input)),
    cancelCheck: async (requestId) => {
      checkItems.cancel(requestId);
      checks.cancel(requestId);
    },
    checkClaim: (input) => inFlow("check-claim", () => checks.checkClaim(input)),
    chooseRecordCiteSource: (input) =>
      inFlow("check-claim", () => checks.chooseRecordCiteSource(input)),
    checkItem: (input) => inFlow("verify", () => checkItems.checkItem(input)),
    stopItemCheck: async (item) => checkItems.stopItemCheck(item),
    checkStates: async (items) => checkItems.checkStates(items),
    readCheckDoc: async (item) => checkItems.readCheckDoc(item),
    planContradictionCheck: (mindId) => checks.planContradictionCheck(mindId),
    checkContradictions: (input) =>
      inFlow("contradictions", () =>
        withWholeTableRelease(() => checks.checkContradictions(input)),
      ),
    planMindCheck: (mindId, mode, allDocuments, figureIds, blockIds) =>
      checks.planMindCheck(mindId, mode, allDocuments, figureIds, blockIds),
    holdMindCheck: async (input) => checks.holdMindCheck(input),
    waitForCheckDocuments: (input) => checks.waitForCheckDocuments(input),
    findMindClaims: (input) => inFlow("check-mind", () => checks.findMindClaims(input)),
    checkMind: async (input) => {
      const result = await inFlow("check-mind", () =>
        withWholeTableRelease(() => checks.checkMind(input)),
      );
      if (
        !lifetime.signal.aborted &&
        typeof input?.mindId === "string" &&
        handedFiles.ofMind(input.mindId)
      ) {
        aiOutputs.notify();
      }
      return result;
    },
    libraryListsVersion: async (mindId) => userLibraryVersion(mindId),
    getFigureSchedule: async (mindId) => readFigureSchedule(mindId),
    getFigureScheduleChange: async (mindId, since) => figureScheduleChangeFor(mindId, since),
    judgedWithNow: async (mindId) => {
      const title = checkTargets.title(mindId);
      return checkTargets.peek(mindId, (fragment) => ({
        mindId,
        basis: fingerprintOfBlocks(fragment),
        lines: Object.fromEntries(judgedNow(fragment, title)),
      }));
    },
    documentsAddedSinceChecks: async (mindId) => checks.documentsAddedSinceChecks(mindId),
    takeLinked: async () => {
      windowTookLinked = true;
      const item = heldLinked;
      heldLinked = null;
      return item;
    },

    getSecretStorage: async () => secrets.status(),
    acceptPlainTextSecretStorage: async () => secrets.acceptPlainText(),

    detectOllama: (input) => detectOllama(ollamaUrl(input), ollamaInstalled),
    detectLocalServer: async (input) => {
      if (!isRecord(input) || typeof input.catalogId !== "string") {
        throw new InvalidInputError({
          key: "error.provider.unknown",
          values: { provider: String(isRecord(input) ? input.catalogId : input) },
        });
      }
      const apiKey = (typeof input.apiKey === "string" && cleanApiKey(input.apiKey)) || null;
      return localServers.detect(
        input.catalogId,
        apiKey,
        typeof input.address === "string" ? input.address : null,
      );
    },
    openOllama: async (input) => {
      const baseUrl = ollamaUrl(input);
      if (!(await ollamaInstalled())) {
        throw new InvalidInputError({ key: "error.provider.ollamaCantOpen" });
      }
      await adapters.ollamaApp?.open();
      return waitForOllama(baseUrl, ollamaInstalled, {
        timeoutMs: adapters.ollamaStartTimeoutMs ?? OLLAMA_START_TIMEOUT_MS,
      });
    },
    selectOllama: async (input) => {
      const baseUrl = ollamaUrl(input);
      const model = input?.model ?? RECOMMENDED_OLLAMA_MODEL;
      if (typeof model !== "string" || model.trim() === "") {
        throw new InvalidInputError({ key: "error.provider.modelMissing" });
      }
      const status = await detectOllama(baseUrl);
      if (!status.running) throw new Error(`Ollama isn't running at ${baseUrl}.`);
      // One click means a model on this computer; a cloud model is chosen from the model menu.
      if (isCloudModelName(model) || hasOllamaModel(status.cloudModels, model)) {
        throw new InvalidInputError({ key: "error.provider.ollamaCloud", values: { model } });
      }
      if (!hasOllamaModel(status.models, model)) {
        await pullOllamaModel(
          baseUrl,
          model,
          (progress) => events.emit("ollama.pullProgress", progress),
          lifetime.signal,
        );
      }
      const provider = await chat.save({
        kind: "ollama",
        baseUrl,
        modelId: model,
        // Local mode leaves only a model on this computer to answer.
        keepDefault: input?.keepDefault === true && input.localOnly !== true,
      });
      settingsChanged();
      await readinessChanged();
      // Local mode is the User's choice here (#545), made in the box under the button.
      if (typeof input?.localOnly === "boolean") await setLocalOnly(input.localOnly);
      return provider;
    },

    getChatGptPlan: () => chatGpt.status(),
    answerWithPlanModel: async (input) => {
      const models = await chatGpt.models();
      if (
        !isRecord(input) ||
        typeof input.insteadOf !== "string" ||
        !models.some((model) => model.id === input.modelId)
      ) {
        throw new InvalidInputError({ key: "error.chatgpt.notPlanModel" });
      }
      chatGpt.limits.answerWith(input.insteadOf, input.modelId);
      return chatGpt.status();
    },
    endPlanStandIn: async () => {
      chatGpt.limits.endStandIn();
      return chatGpt.status();
    },
    signInToChatGpt: (input) =>
      chatGpt.signIn({
        anotherAccount: isRecord(input) && input.anotherAccount === true,
        replaceUnreadable: isRecord(input) && input.replaceUnreadable === true,
      }),
    cancelChatGptSignIn: () => chatGpt.cancelSignIn(),
    reopenChatGptSignIn: () => chatGpt.reopenSignInPage(),
    signOutOfChatGpt: () => chatGpt.signOut(),
    pasteChatGptSignInAddress: async (address) =>
      chatGpt.pasteSignInAddress(typeof address === "string" ? address : ""),
    getClaudeAccount: () => claudeAccount.status(),
    signInToClaude: () => claudeAccount.signIn(),
    cancelClaudeSignIn: () => claudeAccount.cancelSignIn(),
    reopenClaudeSignIn: () => claudeAccount.reopenSignInPage(),
    signOutOfClaude: () => claudeAccount.signOut(),
    pasteClaudeSignInAddress: async (address) =>
      claudeAccount.pasteSignInAddress(typeof address === "string" ? address : ""),
    getCopilot: () => copilot.status(),
    signInToCopilot: (input) =>
      copilot.signIn(
        isRecord(input) && (input.profile === "own" || input.profile === "editor")
          ? { profile: input.profile }
          : {},
      ),
    cancelCopilotSignIn: () => copilot.cancelSignIn(),
    signOutOfCopilot: () => copilot.signOut(),

    listDataFlows: () => consent.list(),
    listConsentRequests: async () => consent.requests(),
    respondToConsent: async (requestId, accept) => {
      const answered = consent.respond(requestId, accept);
      // Accepting the embeddings dialog is the User allowing it: Documents waiting carry on.
      if (accept === true && answered?.flow.id === "embeddings") embedding.retry();
      await readinessChanged();
    },
    revokeConsent: async (flowId, serviceId) => {
      let revokedAt = consent.revoke(flowId, serviceId);
      // Taken back here, the decision model for checks is off: where it reads by default, a
      // later check would otherwise put it back. One that hadn't read yet has no decision to
      // forget, and Undo still turns it on again.
      const was = settings.get().device.checkDecisionModel;
      if (flowId === "decision-checks" && was !== "off") {
        settings.update({ device: { checkDecisionModel: "off" } });
        revokedAt ??= now();
        checkDecisionTakenBack = { at: revokedAt, was };
      }
      connectors.consentChanged();
      if (typeof flowId === "string" && typeof serviceId === "string") {
        cloudTranscription.revoked(flowId, serviceId);
      }
      const dropped = transcriptionGateChanged();
      settingsChanged();
      await convFilesLifecycle.withRevokePairing(flowId, serviceId, dataFlowsChanged);
      await dropped;
      return revokedAt;
    },
    restoreConsent: async (flowId, serviceId, revokedAt) => {
      consent.restore(flowId, serviceId, revokedAt);
      if (
        flowId === "decision-checks" &&
        checkDecisionTakenBack?.at === revokedAt &&
        settings.get().device.checkDecisionModel === "off"
      )
        settings.update({ device: { checkDecisionModel: checkDecisionTakenBack.was } });
      // Undo may bring back the choice that let embeddings run: Documents waiting carry on.
      if (flowId === "embeddings") embedding.retry();
      connectors.consentChanged();
      transcriptionGateChanged();
      settingsChanged();
      await dataFlowsChanged();
    },
    listRegisteredDataFlows: () => consent.listRegistered(),
    allowDataFlow: async (flowId, serviceId) => {
      await consent.allow(flowId, serviceId);
      // Documents waiting for embeddings carry on now that the User allowed it.
      if (flowId === "embeddings") embedding.retry();
      connectors.consentChanged();
      await dataFlowsChanged();
    },

    listNetworkTraffic: () => privacy.listTraffic(),
    getPrivacySettings: async () => privacy.status(),
    getModelRuntimeFolder: () => modelRuntimeFolder.present(),
    showModelRuntimeFolder: () => modelRuntimeFolder.show(),
    updatePrivacySettings: async (patch) => {
      const before = privacy.status();
      const { changed, settings: updated } = privacy.update(patch);
      if (changed) privacyChanged();
      // Turning usage data on never sends a completed week from before the User agreed, and
      // the week it happens in counts only from then.
      if (!before.usageData.enabled && updated.usageData.enabled) modelSpend.consentStarted();
      return updated;
    },
    recordUsage: async (event) => usageData.recordFromUi(event),
    resetUsageInstallId: async () => usageData.resetInstallId(),
    recordAiUse: async (inputs) => aiUse.record(inputs),
    listAiUse: async (mindId) => aiUse.list(mindId),
    getAiUseStatus: async () => aiUse.status(),
    clearAiUse: async () => aiUse.clear(),
    restoreAiUse: async (clearedAt) => aiUse.restore(clearedAt),
    createAiUseStatement: async (mindId) => aiUseStatement.create(mindId),

    listFolders: async () => folders.list(),

    getLibrary: async () => library.snapshot(),
    createLibraryGroup: async (input) => library.create(input),
    createBoundFolder: async (folderId) => bindFolderOnDisk(folderId, null),
    unbindFolder: async (groupId, filed) => unbindFolder(groupId, filed),
    rebindFolder: async (unbound) => rebindFolder(unbound),
    updateLibraryGroup: async (id, input) => library.update(id, input),
    moveLibraryGroups: async (moves) => library.moveGroups(moves),
    deleteLibraryGroup: async (id) => removeFolder(id),
    addLibraryStarterGroups: async (keys) => library.addStarters(keys),
    saveLibrarySettings: async (input) => {
      const before = library.chosenSettings();
      const named = new Set(library.saveSettings(input).map((service) => service.id));
      const after = library.chosenSettings();
      // Turning tagging on where its line says what goes is the consent for where it sends now,
      // the services the turn-on named and no others (ADR-0022, #1617, #2982). Nothing else is: a
      // save sends the switch as shown (#2308).
      const turnedOn = isRecord(input) && input.turnOn === true;
      const tagsAnew = JSON.stringify(after.classifier) !== JSON.stringify(before.classifier);
      const organizesAnew =
        JSON.stringify(organizeModelOf(after)) !== JSON.stringify(organizeModelOf(before));
      if (named.size > 0) {
        for (const service of await taggingServices()) {
          if (named.has(service.id)) consent.choose(["tagging"], service);
        }
      }
      // A model chosen in Local mode, whose line names no service, names none either: its first
      // use after Local mode asks (#2982).
      const chosen = organizesAnew && !embedding.localOnly();
      if (named.size > 0 || chosen) {
        for (const service of await classificationServices()) {
          if (chosen || named.has(service.id)) consent.choose(["classification"], service);
        }
      }
      if (tagsAnew || organizesAnew || turnedOn) await dataFlowsChanged();
      await taggingChanged();
    },
    getTaggingModels: taggingModels,
    getTaggingRoute: async (flow = "tagging"): Promise<TaggingRoute> => {
      if (flow !== "tagging" && flow !== "classification" && flow !== "scan-images")
        throw new InvalidInputError({ key: "error.library.flow" });
      const classifier =
        flow === "tagging" ? await tagging.resolve() : organizeModelOf(library.settings());
      if (!classifier) return { where: "none" };
      if (flow === "scan-images") {
        if (decisionModelElsewhere(classifier)) return { where: "none" };
        if (classifier.kind !== "chat")
          return classifier.kind === "auto" ||
            (classifier.kind === "ollama" && classifier.usePageImages)
            ? { where: "local" }
            : { where: "none" };
        const reader = chat.imageModel(classifier.choice);
        const model = reader && chat.describeModel(reader);
        if (!model) return { where: "none" };
        return model.service ? { where: "cloud", service: model.service } : { where: "local" };
      }
      return routeOf(classifier);
    },
    classifyDocuments: async (ids, options) => {
      const run: OrganizeReviewRun = options?.folderId
        ? { origin: "folder", folderId: library.folder(options.folderId).id }
        : { origin: "library" };
      const once = await allowedOnce(options);
      if (once) {
        // Sorted before it returns: the model it is lent is given back then.
        try {
          const { failed } = await library.organizeAtOnce(
            ids ?? documents.ids(),
            lifetime.signal,
            undefined,
            once.permit,
            run,
          );
          if (failed !== null) throw failed;
        } finally {
          once.giveBack();
        }
      } else {
        library.classify(ids, options?.forService, run);
      }
      const classifier = organizeModelOf(library.settings());
      if (classifier) {
        usageData.record({
          event: "organize_run",
          fields: {
            documents: Array.isArray(ids) ? new Set(ids).size : documents.ids().length,
            all: ids === undefined,
            model: classifier.kind,
          },
        });
      }
    },
    assignDocumentGroup: async (id, groupId) => {
      const change = library.assign(id, groupId);
      organizeReview.filedByHand([change.documentId], groupId);
      return change;
    },
    restoreAssignment: async (id, before, after) => {
      const change = library.restoreAssignment(id, before, after);
      const groupId = change?.after.assignment?.groupId ?? null;
      if (change && (change.before.assignment?.groupId ?? null) !== groupId)
        organizeReview.filedByHand([change.documentId], groupId);
      // A Document whose tagging goes back to pending has its turn again: the one it had was
      // dropped while Organize held it (#1928).
      if (change?.after.tagging?.status === "pending") tagger.resume();
      return change;
    },
    restore: async (refs, options) => recentlyDeleted.restore(refs, options),
    deleteAgain: async (refs) => {
      const items = parseDeletedAgain(refs);
      const current = now();
      const nowMs = Date.parse(current);
      const earliest = nowMs - RECENTLY_DELETED_DAYS * 24 * 60 * 60 * 1000;
      // A time outside Recently deleted's 30 days, or with less than a day of them left, would
      // list it expired or purge it at once: deleting it again at `current` keeps it restorable
      // and its Redo possible (#2238, #2274).
      const atOf = (item: DeletedAgainRef) => {
        const time = Date.parse(item.deletedAt);
        return time >= earliest + DELETE_AGAIN_MARGIN_MS && time <= nowMs
          ? item.deletedAt
          : current;
      };
      // Documents go back together, as their deletion did (#1349), before what came after them.
      const byTime = new Map<string, string[]>();
      for (const item of items) {
        if (item.kind !== "document") continue;
        const at = atOf(item);
        byTime.set(at, [...(byTime.get(at) ?? []), item.id]);
      }
      for (const [at, ids] of byTime) removeDocuments(ids, at);
      const deletedMindIds: string[] = [];
      for (const item of items) {
        const at = atOf(item);
        if (item.kind === "mind") {
          removeMind(item.id, at, false);
          deletedMindIds.push(item.id);
        } else if (item.kind === "conversation") removeConversation(item.id, at);
        else if (item.kind === "folder") removeFolder(item.id, at);
        else if (item.kind === "tag") removeTag(item.id, at);
        else if (item.kind === "canvas") removeCanvas(item.id, at);
      }
      if (deletedMindIds.length > 0) await clearMindsFiles?.(deletedMindIds);
    },
    undoCommands: async (run) => commandSteps.undo(run),
    redoCommands: async (run) => commandSteps.redo(run),
    listDeleted: async () => recentlyDeleted.list(),
    deletePermanently: async (refs) => {
      const purged = recentlyDeleted.deletePermanently(refs);
      const notRemoved = meetings.dropPurged();
      await Promise.all([
        webPages.dropPurged(),
        sources.dropPurged(),
        wordImports.dropPurged(),
        documents.dropPurged(),
        canvases.dropPurged(),
        ownAiConversations.dropPurged(),
        ...purged.map((mindId) => adapters.requestTraces?.remove(mindId)),
      ]);
      await keptDecks.dropGone(documentLive);
      transcripts?.dropPurged();
      // Said for these Notes only: one left from an earlier delete is retried, quietly, as at start.
      if (notRemoved.some((mindId) => purged.includes(mindId))) {
        throw new TranslatableError({ key: "error.meeting.purgeFailed" });
      }
    },
    getOrganizeReview: async () => organizeReview.get(),
    editOrganizeReview: async (edit) => organizeReview.edit(edit),
    restoreOrganizeReview: async (before, after) => organizeReview.restore(before, after),
    confirmOrganizeReview: async (itemIds) => organizeReview.confirm(itemIds),
    undoOrganizeReviewConfirmation: async (id) => organizeReview.undoConfirmation(id),
    redoOrganizeReviewConfirmation: async (id) => organizeReview.redoConfirmation(id),
    discardOrganizeReview: async (itemIds) => organizeReview.discard(itemIds),
    restoreDiscardedOrganizeReview: async (id) => organizeReview.restoreDiscarded(id),
    organizeLibrary: async (input) => {
      const once = await allowedOnce(input);
      try {
        return await libraryOrganizer.organize(input, once ? { permit: once.permit } : undefined);
      } finally {
        once?.giveBack();
      }
    },
    startOrganize: async () => {
      const { start, offered } = await organizeNeeds();
      // A model that may run without asking is kept, as the card's Allow keeps the one it names.
      if (start.ready && offered) await keepOrganizeModel(offered);
      return start;
    },
    allowOrganize: async (serviceId) => {
      if (typeof serviceId !== "string" || serviceId === "")
        throw new InvalidInputError({ key: "error.organize.invalid" });
      const { start, offered } = await organizeNeeds();
      if (start.ready || start.needs !== "consent" || start.declined) return start;
      if (start.service.id !== serviceId) return start;
      if (offered) await keepOrganizeModel(offered);
      await allowOrganizeRead(start.service);
      return (await organizeNeeds()).start;
    },
    tagDocuments: async (input) => {
      rateLimit.resumeNow();
      return libraryOrganizer.tag(input);
    },
    stopOrganizeLibrary: async () => libraryOrganizer.stop(),
    moveToFolder: async (input) => {
      if (!isRecord(input)) throw new InvalidInputError("moveToFolder expects an object.");
      const folderId = parseFolderChoice(input.folderId);
      const mindIds = parseIds(input.mindIds, "The Notes to move");
      const documentIds = parseIds(input.documentIds, "The Documents to move");
      const conversationIds = parseIds(input.conversationIds, "The conversations to move");
      const wall = input.wall;
      if (wall !== undefined && wall !== null && typeof wall !== "string") {
        throw new InvalidInputError({ key: "error.folder.wall" });
      }
      // All or none: every one is checked before anything moves.
      if (folderId !== null) library.folder(folderId);
      for (const id of mindIds) minds.get(id);
      for (const id of conversationIds) conversations.get(id);
      // The assistant's move judges the walls again here, when it moves (#2250): the one door.
      if (wall !== undefined) {
        const side = typeof wall === "string" ? wall : null;
        const crossing =
          documentIds.some((id) => !mayFileWithin(side, folderId, walledDocument(id))) ||
          mindIds.some((id) => !mayFileWithin(side, folderId, walledFolder(id)));
        if (crossing) throw new InvalidInputError({ key: "error.folder.wallMove" });
      }
      const move = db.transaction(() => ({
        folderId,
        minds: minds.move(mindIds, folderId),
        documents: library.move(documentIds, folderId),
        conversations: conversations.move(conversationIds, folderId),
      }));
      organizeReview.filedByHand(documentIds, folderId);
      // Said once it is saved, so a move that rolled back says nothing.
      const joined = move.minds.filter((item) => item.from !== folderId);
      if (joined.length > 0) {
        mindsChanged();
        const movedMindIds = new Set(joined.map((item) => item.id));
        if (documents.rows().some((each) => movedMindIds.has(each.meetingMindId ?? ""))) {
          events.emit("library.changed", null);
        }
      }
      if (folderId !== null) {
        // A Note or a Document that joined a Folder changes what its other Notes are checked
        // against; a Document leaving one cannot add a contradiction, so it starts nothing.
        for (const item of joined) checks.mindJoinedFolder(item.id);
        if (move.documents.some((item) => item.from !== folderId)) {
          checks.folderContentsChanged(folderId);
        }
      }
      if (move.conversations.some((item) => item.from !== folderId)) conversationsChanged();
      library.moved(move.documents.map((item) => item.id));
      return move;
    },

    listTags: async () => tags.list(),
    createTag: async (input) => {
      const tag = tags.create(input);
      tagsChanged();
      return tag;
    },
    updateTag: async (tagId, patch, source) => {
      const tag = tags.update(tagId, patch, source);
      tagsChanged();
      return tag;
    },
    deleteTag: async (tagId) => removeTag(tagId),
    addDocumentTag: async (documentId, tagId) => {
      const { document, changed } = db.transaction(() => {
        const document = taggable(documentId);
        return { document, changed: tags.addToDocument(document.id, tagId) };
      });
      if (!changed) return document;
      const updated = documents.get(document.id);
      events.emit("documents.tagged", [updated]);
      return updated;
    },
    removeDocumentTag: async (documentId, tagId) => {
      const { document, changed } = db.transaction(() => {
        const document = documents.get(documentId);
        return { document, changed: tags.removeFromDocument(document.id, tagId) };
      });
      if (!changed) return document;
      const updated = documents.get(document.id);
      events.emit("documents.tagged", [updated]);
      return updated;
    },
    addTagToDocuments: async (documentIds, tagId) =>
      tagMany(documentIds, (id) => tags.addToDocument(taggable(id).id, tagId)),
    removeTagFromDocuments: async (documentIds, tagId) =>
      tagMany(documentIds, (id) => tags.removeFromDocument(id, tagId)),
    listDocumentTagDecisions: async (documentIds) =>
      [...new Set(parseIds(documentIds, "The Documents whose Tags are asked"))].map(
        (documentId) => ({ documentId, tagIds: tags.owned(documentId) }),
      ),
    revertDocumentTags: async (links) => {
      const changed = recentlyDeleted.revertTags(links);
      if (changed.length > 0) announceTagged(changed);
      return documents.getMany([...new Set(links.map((link) => link.documentId))]);
    },
    mergeTags: async (tagId, intoTagId) => {
      const keptMadeByUserBefore = tags.get(intoTagId).madeByUser;
      const { documentIds, links } = tags.merge(tagId, intoTagId, now());
      // Tags first, so a listener filtering by the merged Tag hears it's gone before it refreshes.
      tagsChanged();
      announceTagged(documentIds);
      return {
        tag: tags.get(intoTagId),
        merged: { kind: "tag", id: tagId, links },
        keptMadeByUserBefore,
      };
    },
    retagDocuments: async (documentIds) => {
      rateLimit.resumeNow();
      const byTagger = async (ids: unknown) => {
        await lookForTaggingModel();
        tagger.retag(ids);
      };
      if (!organizesNewDocuments()) return byTagger(documentIds);
      // Organize re-tags the Documents it holds, and the tagger the rest.
      if (!Array.isArray(documentIds)) return library.classify(documentIds);
      const held = documentIds.filter((id) => typeof id === "string" && library.isOrganizing(id));
      const rest = documentIds.filter((id) => !held.includes(id));
      if (rest.length > 0) await byTagger(rest);
      if (held.length > 0 || rest.length === 0) library.classify(held);
    },
    // Both mark them pending before anything is awaited, so saying it again finds none.
    backOnline: async () => {
      if (!library.backgroundTagging()) return;
      const ids = tagger.unreached();
      const held = organizesNewDocuments() ? ids.filter((id) => library.isOrganizing(id)) : [];
      if (held.length > 0) library.classify(held);
      const rest = ids.filter((id) => !held.includes(id));
      if (rest.length > 0) tagger.retag(rest);
    },
    stopTagging: async () => {
      const places = library.taggingPlaces();
      library.setTaggingStopped(places, true);
      tagger.resume();
      return places;
    },
    setTaggingWithAi: async (folderId, on) => {
      if ((folderId !== null && typeof folderId !== "string") || typeof on !== "boolean") {
        throw new InvalidInputError({ key: "error.tagging.place" });
      }
      library.setTaggingStopped([folderId], !on);
      tagger.resume();
    },
    reviewMovedSeen: async () => library.reviewMovedSeen(),

    getJevSettings: () => jev.status(),
    saveJevSettings: async (input) => {
      await jev.save(input);
      await dataFlowsChanged();
      return jevChanged();
    },
    removeJevSettings: async () => {
      await stopSortingWith((classifier) => classifier.kind === "jev");
      await jev.remove();
      return jevChanged();
    },
    testJevConnection: (input) => loggingTest("jev")(jev.test(input)),
    listDecisionHosts: () => decisionHosts.list(),
    setDecisionKey: async (input) => decisionsChanged(await decisionHosts.setKey(input)),
    removeDecisionKey: async (host) => {
      await stopSortingWith(
        (classifier) => classifier.kind === "decision" && classifier.host === host,
      );
      checkDecisionKeyGone([host]);
      return decisionsChanged(await decisionHosts.removeKey(host));
    },
    getCheckDecision: () => decisionChoice.status(),

    listConnectors: async () => connectors.list(),
    addConnector: async (input) => {
      const connector = await connectors.add(input);
      await dataFlowsChanged();
      return connector;
    },
    editConnector: (connectorId, input) => connectors.edit(connectorId, input),
    setConnectorEnabled: async (connectorId, enabled) =>
      connectors.setEnabled(connectorId, enabled),
    restartConnector: (connectorId) => connectors.restart(connectorId),
    deleteConnector: async (connectorId) => {
      await connectors.delete(connectorId);
      // Its "always allow" and "ask" go with it: added again, it is a new Connector.
      approvals.forgetConnector(connectorId);
    },
    signInToConnector: (connectorId) => connectors.signIn(connectorId),
    cancelConnectorSignIn: (connectorId) => connectors.cancelSignIn(connectorId),
    signOutOfConnector: (connectorId) => connectors.signOut(connectorId),
    setConnectorClient: (connectorId, client) => connectors.setClient(connectorId, client),
    setConnectorHeaders: (connectorId, headers) => connectors.setHeaders(connectorId, headers),
    listConnectorDirectory: async () => directory,
    addConnectorFromDirectory: async (entryId, client) => {
      const entry = directory.find((each) => each.id === entryId);
      if (!entry) throw new NotFoundError({ key: "error.connector.notInDirectory" });
      const connector = await connectors.addFromDirectory(entry, client);
      await dataFlowsChanged();
      return connector;
    },
    searchConnectorRegistry: (query) => registry.search(query),
    previewConnectorImport: async (json) => connectors.previewImport(json),
    importConnectors: async (json) => {
      const imported = await connectors.import(json);
      await dataFlowsChanged();
      return imported;
    },

    listApprovalPolicies: async () => approvals.list(),
    setApprovalPolicy: async (input) => approvals.set(input),
    revokeApprovalPolicy: async (policyId) => approvals.revoke(policyId),
    listApprovalRequests: async () => approvals.requests(),
    listUserQuestions: async () => questions.list(),
    answerUserQuestion: async (requestId, answer) => questions.answer(requestId, answer),
    answerWindowCommand: async (requestId, result) => windowCommands.answer(requestId, result),
    respondToApproval: async (requestId, decision, options) =>
      approvals.respond(requestId, decision, options),

    listSkills: async () => skills.list(),
    previewSkillImport: (path) => skills.preview(path),
    importSkill: async (importId) => {
      const skill = await skills.import(importId);
      skillsChanged();
      return skill;
    },
    cancelSkillImport: async (importId) => skills.cancel(importId),
    setSkillEnabled: async (skillId, enabled) => {
      const skill = skills.setEnabled(skillId, enabled);
      skillsChanged();
      return skill;
    },
    removeSkill: async (skillId) => {
      await skills.remove(skillId);
      skillsChanged();
      approvals.forgetSkill(skillId);
    },
    duplicateSkill: async (skillId) => {
      const skill = await skills.duplicate(skillId);
      skillsChanged();
      return skill;
    },
    setMeetingTemplateFillUncovered: async (skillId, fill) => {
      const skill = skills.setMeetingFillUncovered(skillId, fill);
      skillsChanged();
      return skill;
    },
    getSkillDraft: async (skillId) => skills.draftOf(skillId),
    createSkill: async (draft) => {
      const result = await skills.create(draft);
      if (result.ok) skillsChanged();
      return result;
    },
    updateSkill: async (skillId, draft) => {
      const result = await skills.update(skillId, draft);
      if (result.ok) skillsChanged();
      return result;
    },
    draftSkillFromMind: (input) => inFlow("skill-draft", () => skillDrafts.draft(input)),
    cancelSkillDraft: async (requestId) => skillDrafts.cancel(requestId),
    listRemovedBuiltInSkills: async () => skills.removedBuiltIns(),
    restoreBuiltInSkills: async () => {
      const restored = await skills.restoreBuiltIns();
      if (restored.length > 0) skillsChanged();
      return restored;
    },

    previewMindExport: async (mindId, options, folder) => {
      // The same saved choices the export itself uses: a plan the card shows must be the plan it writes.
      const effective = {
        ...optionsFor(options.format, settings.get().user.exportOptions),
        ...options,
      };
      const preview = mindExports.preview(mindId, effective);
      if (!folder) return preview;
      // The ask names the files as this folder will take them: the next free name where one is taken.
      const taken = new Set<string>();
      const free = async (name: string) => {
        const chosen = await freeFileName(folder, name, taken);
        taken.add(chosen);
        return chosen;
      };
      const fileName = await free(preview.fileName);
      const pictures: string[] = [];
      for (const name of preview.pictures) {
        // A picture the folder already holds is linked, not written (#1937).
        if (await outputs.holdsMatching(folder, name, (bytes) => isPictureFile(name, bytes)))
          continue;
        pictures.push(await free(name));
      }
      return { ...preview, fileName, pictures };
    },
    previewSharePage: (mindId, options) => mindExports.previewSharePage(mindId, options),
    setSharePageTextOnly: async (mindId, documentIds) => {
      if (!Array.isArray(documentIds) || documentIds.some((each) => typeof each !== "string")) {
        throw new InvalidInputError({ key: "error.export.textOnly" });
      }
      const mind = writableMind(mindId);
      content.editSettings(mind.id, (mindSettings) =>
        setTextOnlyDocuments(mindSettings, documentIds),
      );
    },
    printMind: async (mindId) =>
      mindExports.print(mindId, optionsFor("pdf", settings.get().user.exportOptions)),
    exportMind: async (mindId, options) => {
      const exported = await mindExports.export(mindId, options, exportCheckCommentsOf(options));
      // The host saves these bytes as a file: IncarnaMind's, wherever it goes. Noting so is
      // never needed for the file itself: a copy saved while storage refuses every write (#1119)
      // still goes out.
      try {
        recordOwnFile(exported.data, ownFileOf(options), folderOfNote(mindId));
        recordExport(options);
      } catch (error) {
        console.error("export: the file couldn't be noted as IncarnaMind's", error);
      }
      return exported;
    },
    rewriteMindExport: (mindId, options, path, checkComments) =>
      exportLedger.inTurn(path, async () => {
        const known = exportLedger.known(path, mindId, options?.format);
        if (checkComments !== undefined && typeof checkComments !== "boolean") {
          throw new InvalidInputError({ key: "error.export.checkComments" });
        }
        const verification = verificationOfNote(known.mindId);
        if (checkComments !== undefined && verification === null) {
          throw new InvalidInputError({ key: "error.verify.notVerifying" });
        }
        const choiceBefore = checkComments === undefined ? null : verification?.comments === true;
        const read = content.storedState(known.mindId);
        const {
          fileName: _name,
          fromWord: _,
          theirChanges: _waiting,
          data,
          word,
          files,
          ...counts
        } = await mindExports.export(known.mindId, options, checkComments);
        // The pictures first: a rewrite replaces the file in place, so one that fails leaves the
        // file as it was, with the pictures it links, rather than a new file whose links go nowhere.
        await saveExportFiles(files, dirname(known.path), known.mindId);
        const { file, step, changedFile } = await exportLedger.rewrite(known, data, choiceBefore);
        // Only once the file holds them, so the choice never says what the file doesn't.
        if (checkComments !== undefined) setNoteComments(known.mindId, checkComments);
        const sentKept = read === null || keepSent(known.mindId, options, file.name, read);
        return {
          status: "saved",
          file,
          step,
          ...counts,
          word,
          sentKept,
          ...(changedFile !== undefined && { changedFile }),
        };
      }),
    restoreMindExport: (path, step) =>
      exportLedger.inTurn(path, async () => {
        const { mindId, comments } = await exportLedger.restore(path, step);
        if (comments !== null) setNoteComments(mindId, comments);
      }),
    setCheckComments: async (mindId, on) => {
      const mind = writableMind(mindId);
      if (typeof on !== "boolean")
        throw new InvalidInputError({ key: "error.export.checkComments" });
      setNoteComments(mind.id, on);
    },
    saveMindExport: async (mindId, options) => {
      // The export reads the Note before its first await, so this is the text the file holds,
      // whatever the User writes while it is made.
      const read = checkTargets.noteStateOf(mindId, content.storedState);
      const {
        fileName,
        fromWord: _,
        theirChanges: _waiting,
        data,
        word,
        files,
        ...counts
      } = await mindExports.export(mindId, options, exportCheckCommentsOf(options));
      const saved = await saveExport(
        fileName,
        data,
        typeof mindId === "string" ? mindId : null,
        () => recordExport(options),
        ownFileOf(options),
      );
      if (saved.status !== "saved") return saved;
      try {
        await saveExportFiles(files, saved.file.folder, typeof mindId === "string" ? mindId : null);
      } catch (error) {
        // A file that would link pictures none can see is taken back: the export didn't happen.
        await outputs.remove(saved.file.path, fingerprintOf(data)).catch(() => undefined);
        throw error;
      }
      exportLedger.saved({ mindId, path: saved.file.path, format: options.format }, data);
      const sentKept = read === null || keepSent(mindId, options, saved.file.name, read);
      await rememberExportChoices(
        counts,
        null,
        options.format === "docx" ? options.markAiText === true : null,
      );
      return { ...saved, ...counts, word, sentKept };
    },
    saveCheckRecord: async (mindId) => {
      const saved: { format: CheckRecordFormat; file: SavedFile }[] = [];
      const failures: CheckRecordFailure[] = [];
      let firstError: unknown;
      for (const { format, make } of await checkRecord.files(mindId)) {
        try {
          const { fileName, data } = await make();
          const result = await saveExport(fileName, data, mindId);
          if (result.status !== "saved") return result;
          saved.push({ format, file: result.file });
        } catch (error) {
          firstError ??= error;
          failures.push({
            format,
            message: error instanceof Error ? error.message : String(error),
            wording: error instanceof TranslatableError ? error.wording : null,
          });
        }
      }
      const [first] = saved;
      if (!first) throw firstError;
      return {
        status: "saved",
        file: first.file,
        withCsv: first.format === "pdf" && saved.some((each) => each.format === "csv"),
        failures,
      };
    },
    saveFigureScheduleExport: async (mindId) => {
      const schedule = readFigureSchedule(mindId);
      if (schedule.progress) throw new InvalidInputError({ key: "error.figure.checking" });
      const providers = await chat.list();
      const liveDocs = documents.names();
      const book = figureScheduleBook(schedule, {
        language: settings.get().language,
        documents: liveDocs,
        modelName: (model) => formatScheduleModel(providers, model, settings.get().language),
        gate: createWallGate({
          documents: liveDocs,
          keptInside: (documentId) =>
            mayRecheckIn(mindId, documentId) ? null : (walledFolderName(documentId) ?? ""),
          hasWall: hasWallOutside(mindId),
        }),
      });
      const bytes = writeXlsx(book, deflateRawSync, { author: "IncarnaMind", created: now() });
      const name = translate(settings.get().language, "figures.exportName", {
        name: schedule.name,
      });
      return saveExport(`${safeFileName(name, "Note")}.xlsx`, bytes, mindId);
    },
    saveComparisonExport: async (input) => {
      const ref: Record<string, unknown> = isRecord(input) ? input : {};
      const { fileName, data, unverifiedCitations, hiddenColumns } = comparisonExport.workbook(
        ref.mindId,
        ref.tableId,
      );
      const saved = await saveExport(
        fileName,
        data,
        typeof ref.mindId === "string" ? ref.mindId : null,
      );
      return saved.status === "saved" ? { ...saved, unverifiedCitations, hiddenColumns } : saved;
    },
    saveComparisonCsvExport: async (input) => {
      const ref: Record<string, unknown> = isRecord(input) ? input : {};
      const { fileName, data, unverifiedCitations, hiddenColumns } = comparisonExport.csv(
        ref.mindId,
        ref.tableId,
        ref.documentIds,
      );
      const saved = await saveExport(
        fileName,
        data,
        typeof ref.mindId === "string" ? ref.mindId : null,
      );
      return saved.status === "saved" ? { ...saved, unverifiedCitations, hiddenColumns } : saved;
    },
    saveSkillExport: async (skillId) => {
      const { fileName, data } = await skills.exportZip(skillId);
      return saveExport(fileName, data, null);
    },
    formatCitations: (request) => citationStyles.format(request),
    getMindCitationStyle: async (mindId) => mindCitationStyle(minds.get(mindId).id),
    setMindCitationStyle: async (mindId, style, options) => {
      const notAStyle = (value: unknown) =>
        value !== null && value !== undefined && !isCitationStyleId(value);
      if (style === undefined || notAStyle(style)) {
        throw new InvalidInputError(`"${String(style)}" isn't a citation style.`);
      }
      const folderDefault = options?.folderDefault;
      if (notAStyle(folderDefault)) {
        throw new InvalidInputError(`"${String(folderDefault)}" isn't a citation style.`);
      }
      const mind = writableMind(mindId);
      content.editSettings(mind.id, (mindSettings) => setCitationStyle(mindSettings, style));
      // Undo passes the Folder's style back; what it puts back isn't a style the User chose.
      if (style !== null && folderDefault === undefined) {
        const recent = withRecentStyle(settings.get().user.recentCitationStyles, style);
        settings.update({ user: { recentCitationStyles: recent } });
        settingsChanged();
      }
      // The style chosen is the one new Minds in its Folder start in, as a document app keeps
      // the last template used; Undo puts back the one before.
      const { folderId } = minds.get(mind.id);
      if (folderId !== null) {
        if (folderDefault !== undefined) library.setCitationStyle(folderId, folderDefault);
        else if (style !== null) library.setCitationStyle(folderId, style);
      }
      return mindCitationStyle(mind.id);
    },
    listCitationStyles: async () => citationStyles.list(),
    openCitationStyleLicences: async () => {
      if (!adapters.shell)
        throw new Error("This copy of IncarnaMind can't open files in other apps.");
      // The notice is compressed in the pack, so it is written out, into a folder of its own.
      const folder = await mkdtemp(join(adapters.paths.tempDir ?? tmpdir(), "incarnamind-"));
      const path = join(folder, "IncarnaMind citation styles.txt");
      await writeFile(path, citationStyles.notice());
      await adapters.shell.openPath(path);
    },
    getMindStyle: async (mindId) => content.readSettings(minds.get(mindId).id, mindStyleOf),
    getExportMarks: async (mindId, format) => {
      if (!isMarkedFormat(format)) throw new InvalidInputError({ key: "error.exportMarks.format" });
      return content.readSettings(minds.get(mindId).id, (settings) =>
        exportMarksOf(settings, format),
      );
    },
    setExportMarks: async (mindId, marks) => {
      if (!isExportMarksChoice(marks)) {
        throw new InvalidInputError({ key: "error.exportMarks.invalid" });
      }
      const mind = writableMind(mindId);
      content.editSettings(mind.id, (mindSettings) => writeExportMarks(mindSettings, marks));
      return content.readSettings(
        mind.id,
        (settings) => chosenExportMarks(settings) ?? { watermark: "none" },
      );
    },
    getPageSetup: async (mindId) => {
      const mind = minds.get(mindId);
      const region = systemRegion(adapters.systemRegion?.(), adapters.systemLanguages());
      const readPackage =
        wordImports.originalOf(mind.id) === null ? null : () => wordImports.packageOf(mind.id);
      return readMindPageSetup(region, readPackage);
    },
    setMindStyle: async (mindId, style) => {
      if (!isMindStyle(style)) throw new InvalidInputError({ key: "error.mindStyle.invalid" });
      const mind = writableMind(mindId);
      content.editSettings(mind.id, (mindSettings) => writeMindStyle(mindSettings, style));
      return content.readSettings(mind.id, mindStyleOf);
    },
    getOutputSettings: async () => outputs.settings(),
    setOutputLocation: (path) => outputs.setLocation(path),
    setLinkedFolderWriting: async (linkedFolderId, allowed) =>
      outputs.setLinkedFolderWriting(linkedFolderId, allowed),
    listFileWriteRequests: async () => outputs.requests(),
    respondToFileWrite: (requestId, accept) => outputs.respond(requestId, accept),

    getCalendars: async () => calendars.state(),
    connectCalendar: (service) => calendars.connect(service),
    cancelCalendarSignIn: () => calendars.cancelSignIn(),
    disconnectCalendar: (accountId) => calendars.disconnect(accountId),
    setCalendarCounted: (input) => calendars.setCounted(input),
    syncCalendars: () => calendars.syncNow(),
    listCalendarEvents: async (input) => calendars.list(input),
    takeEventNotes: async (eventId) => calendars.takeNotes(eventId),
    getNoteEvent: async (mindId) => calendars.noteEvent(mindId),
    getMeetingBriefPreparation: async (mindId) => briefPreparation.read(mindId),
    prepareMeetingBrief: (mindId, route) => briefPreparation.prepare(mindId, route),
    getMeetingBriefHistory: meetingBriefHistory,
    keepMeetingBrief: async (mindId, section) => {
      if (section !== undefined && section !== "questions")
        throw new InvalidInputError({ key: "error.meeting.briefChanged" });
      const items = section ? [] : await meetingBriefHistory(mindId);
      const prepared = briefPreparation.read(mindId);
      const prep = section && prepared ? { ...prepared, invitation: [] } : prepared;
      const dismissed = section ? QUESTIONS_DISMISSED : BRIEF_DISMISSED;
      const lang = settings.get().language;
      const blocks = meetingBriefBlocks(
        {
          history: translate(lang, "meetings.brief.lastTime"),
          invite: translate(lang, "meetings.brief.inInvite"),
          questions: translate(lang, "meetings.brief.questions"),
          missing: translate(lang, "meetings.brief.noAnswer"),
        },
        items,
        prep,
      );
      if (!blocks.length) return false;
      const kept = content.edit(writableMind(mindId).id, (note) => {
        const flags = note.doc?.getMap(MIND_SETTINGS_FIELD);
        if (!flags || flags.get(dismissed) === true) return false;
        insertBlocks(note, blocks);
        flags.set(dismissed, true);
        return true;
      });
      if (kept) {
        if (!section) briefPreparation.clear(mindId);
        mindsChanged();
      }
      return kept;
    },
    dismissMeetingBrief: async (mindId, section) => {
      if (section !== undefined && section !== "questions")
        throw new InvalidInputError({ key: "error.meeting.briefChanged" });
      if (!calendars.noteEvent(mindId, true)) return;
      content.editSettings(writableMind(mindId).id, (state) =>
        state.set(section ? QUESTIONS_DISMISSED : BRIEF_DISMISSED, true),
      );
      if (!section) briefPreparation.clear(mindId);
      mindsChanged();
    },
    openCalendarSettings: () => calendars.openSettings(),
    listMeetings: async () => meetings.list(),
    listJoinedMeetings: async () => joinedMeetings(db),
    joinedMeetingsSaid: async (ids) => joinedMeetingsSaid(db, ids, now()),
    undoMeetingJoin: async (id) => {
      const { undone, moved } = db.transaction(() => {
        const undone = undoMeetingJoin(db, id, now());
        const moved =
          undone.noteBackTo === undefined ? [] : minds.move([undone.mindId], undone.noteBackTo);
        return { undone, moved };
      });
      if (moved.some((item) => item.from !== undone.noteBackTo)) {
        mindsChanged();
        if (undone.noteBackTo) checks.mindJoinedFolder(undone.mindId);
      }
      for (const document of documents.getMany(undone.documentIds)) {
        events.emit("document.status", document);
      }
      library.moved(undone.documentIds);
      const filedIn = db.all<{ group_id: string }>(
        `SELECT DISTINCT group_id FROM document_groups
         WHERE deleted_at IS NULL AND document_id IN (SELECT value FROM json_each(?))`,
        [JSON.stringify(undone.documentIds)],
      );
      for (const row of filedIn) checks.folderContentsChanged(row.group_id);
    },
    listMeetingsLeftApart: async () => meetingsLeftApart(db),
    meetingsLeftApartSaid: async (ids) => meetingsLeftApartSaid(db, ids, now()),
    createMeeting: async (input) => meetings.create(input),
    discardMeeting: async (meetingId) => meetings.discard(meetingId),
    startMeeting: async (input) => meetings.start(input),
    recordMemo: async (input) => meetings.recordMemo(input),
    pauseMeeting: async (meetingId) => meetings.pause(meetingId),
    resumeMeeting: async (meetingId) => resumeMeeting(meetingId),
    stopMeeting: async (meetingId) => stopMeeting(meetingId),
    getMeetingSummaryItemSources: (meetingId, itemId) =>
      meetingItemSources(meetingId, itemId, true),
    canReviewMeetingSummaryCandidates: async (meetingId) => candidateReviews.canReview(meetingId),
    getMeetingSummaryCandidates: candidateReviews.get,
    reviewMeetingSummaryCandidates: candidateReviews.review,
    addMeetingTranscriptAction: candidateReviews.addTranscriptAction,
    undoAddMeetingTranscriptAction: async (meetingId, itemId) =>
      meetings.undoAddTranscriptAction(meetingId, itemId),
    addMeetingSummaryCandidate: candidateReviews.add,
    undoAddMeetingSummaryCandidate: candidateReviews.undo,
    updateMeetingSummaryContent: async (meetingId, expected, content) =>
      meetings.updateSummaryContent(meetingId, expected, content),
    correctMeetingSummaryItem: async (meetingId, expected, replacement) =>
      meetings.correctSummaryItem(meetingId, expected, replacement),
    retryMeetingSummary: async (meetingId) => {
      const meeting = meetings.get(meetingId);
      liveSummaries.retry(meeting);
      return meetings.get(meeting.id);
    },
    stopMeetingNotes: async (meetingId) => meetingFill.stop(meetings.get(meetingId).id),
    fillMeetingNotes: async (meetingId) => meetingFill.retry(meetings.get(meetingId).id),
    undoMeetingFill: async (meetingId) => meetingFill.undo(meetings.get(meetingId).id),
    followMeetingFillUndo: async (input) => {
      const invalid = () => new InvalidInputError({ key: "error.meeting.fillUndo" });
      if (!isRecord(input)) throw invalid();
      const { id } = meetings.get(input.meetingId);
      if (typeof input.undone !== "boolean") throw invalid();
      return meetingFill.followUndo(id, input.undone);
    },
    deleteMeetingAudio: async (meetingId) => meetings.deleteAudio(meetingId),
    keepMeetingAudio: async (input) => meetings.keepAudio(input),
    writeMeetingRecording: (meetingId, path) => meetings.writeRecording(meetingId, path),
    readMeetingAudio: async (input) => meetings.readAudio(input),
    retryTranscript: async (meetingId) => meetings.retryTranscript(meetingId),
    listShareableWindows: async (meetingId) => {
      if (!screens) throw new InvalidInputError({ key: "error.meeting.noSharedScreen" });
      if (typeof meetingId !== "string") throw new NotFoundError({ key: "error.meeting.notFound" });
      if (meetingOf(meetingId).status !== "recording")
        throw new InvalidInputError({ key: "error.meeting.notRecording" });
      return screens.windows(meetingId);
    },
    readSharedScreen: async (input) => {
      if (!screens) throw new InvalidInputError({ key: "error.meeting.noSharedScreen" });
      if (!isRecord(input) || typeof input.meetingId !== "string") {
        throw new InvalidInputError({ key: "error.meeting.noWindow" });
      }
      if (meetingOf(input.meetingId).status !== "recording") {
        throw new InvalidInputError({ key: "error.meeting.notRecording" });
      }
      await screens.read(input.meetingId, input.windowId);
      return meetingOf(input.meetingId);
    },
    declineSharedScreen: async (meetingId) => {
      screens?.decline(meetingId);
      return meetingOf(meetingId);
    },
    stopSharedScreen: async (meetingId) => {
      screens?.stop(meetingId);
      return meetingOf(meetingId);
    },
    getSharedScreen: async (input) => {
      if (!isRecord(input) || typeof input.screen !== "string") {
        throw new InvalidInputError({ key: "error.meeting.screenNotKept" });
      }
      const from = typeof input.from === "number" ? input.from : 0;
      const to = typeof input.to === "number" ? input.to : 0;
      return screens?.frame(input.screen, from, to) ?? null;
    },
    getMeetingSpeakerReview: (id) => speakerReview.quote(id),
    reviewMeetingSpeakers: (input) => speakerReview.review(input),
    cancelMeetingSpeakerReview: async (id) => speakerReview.cancel(id),
    listTranscriptionServices: () => cloudTranscription.list(),
    setTranscriptionKey: async (input) => {
      const listed = await cloudTranscription.setKey(input);
      // A new key for the service a Meeting is sending to takes over from its next audio.
      transcriptionGateChanged();
      return listed;
    },
    getTranscriptionModel: async () => transcriptionModel?.status() ?? null,
    downloadTranscriptionModel: async () => transcriptionModel?.retry(),
    getTranscriptionSpeed: async () => {
      const ratio = transcriptionModel && speeds.read()[transcriptionModel.definition.id];
      return { keepsUp: typeof ratio === "number" ? ratio <= KEEPS_UP : null };
    },
    removeTranscriptionKey: async (route) => {
      const listed = await cloudTranscription.removeKey(route);
      const dropped = transcriptionGateChanged();
      settingsChanged();
      await dropped;
      return listed;
    },
    allowTranscriptionWords: () => cloudTranscription.allowWords(),
    openAudioSettings: (source) => meetings.openSettings(source),
    askMeetingHelp,
    askMeetingQuestion,
    setMeetingWriteupTemplate: async (meetingId, templateId) => {
      if (
        templateId !== null &&
        !skills
          .list()
          .some((skill) => skill.id === templateId && skill.meetingTemplate && skill.enabled)
      ) {
        throw new InvalidInputError({ key: "error.meeting.template" });
      }
      const meeting = meetings.get(meetingId);
      if (
        meeting.kind === "meeting" &&
        meeting.status === "stopped" &&
        meeting.transcript?.state === "saved"
      ) {
        return meetingFill.refill(meetingId, templateId);
      }
      return meetings.setWriteupTemplate(meetingId, templateId);
    },
    setMeetingTemplate: async (input) => {
      const { meetingId, template } = isRecord(input) ? input : {};
      if (template !== null && !isMeetingTemplate(template)) {
        throw new InvalidInputError({ key: "error.meeting.template" });
      }
      const writeup =
        template === null
          ? null
          : skills
              .list()
              .find(
                (skill) =>
                  skill.builtIn &&
                  skill.meetingTemplate &&
                  skill.enabled &&
                  helpTemplateForWriteup(skill.name) === template,
              )?.id;
      return meetings.setTemplate(meetingId, template, writeup);
    },
    setMeetingMicrophone: async (input) => meetings.setMicrophonePaused(input),
    addQuickNote: async (input) => {
      const { meetingId, text, atMs } = isRecord(input) ? input : {};
      const lines = linesOf(text);
      if (lines.length === 0) throw new InvalidInputError({ key: "error.meeting.quickNoteEmpty" });
      const time = noteTimeOf(atMs);
      const meeting = meetings.get(meetingId);
      if (!recordsOrPaused(meeting)) {
        throw new InvalidInputError({ key: "error.meeting.notBeingRecorded" });
      }
      return writeQuickNote(meeting, lines, time);
    },
    setQuickNoteDraft: async (input) => {
      const { meetingId, text, atMs } = isRecord(input) ? input : {};
      const time = noteTimeOf(atMs);
      const meeting = meetings.get(meetingId);
      // A "/" search is not a line.
      const line = typeof text === "string" && !text.startsWith("/") && linesOf(text).length > 0;
      if (line && recordsOrPaused(meeting)) quickNoteDrafts.set(meeting.id, { text, atMs: time });
      else quickNoteDrafts.delete(meeting.id);
    },
    addQuickNoteDraft: async (meetingId) => addQuickNoteDraft(meetings.get(meetingId).id),
    getQuickNoteDraft: async (meetingId) => {
      const meeting = meetings.get(meetingId);
      const draft = quickNoteDrafts.get(meeting.id);
      return draft && recordsOrPaused(meeting) ? { ...draft } : null;
    },
    getMeetingOffers: async () => meetingOffers.get(),
    takeMeetingOffer: async (offerId) => {
      const { meetingId, joinUrl } = meetingOffers.take(String(offerId));
      const meeting = meetings.get(meetingId);
      if (joinUrl) {
        try {
          await adapters.browser.open(joinUrl);
        } catch (error) {
          throw new TranslatableError({ key: "error.meetingOffer.link" }, { cause: error });
        }
      }
      return meeting;
    },
    declineMeetingOffer: async (input) => {
      const offerId = isRecord(input) ? String(input.offerId) : "";
      const always = isRecord(input) && input.always === true;
      const offer = meetingOffers.decline(offerId, always);
      const app = offer?.kind === "call" ? offer.app : null;
      const off = settings.get().device.callOffersOff;
      if (!always || !app || off.includes(app)) return;
      events.emit(
        "settings.changed",
        settings.update({ device: { callOffersOff: [...off, app] } }),
      );
    },
    keepRecordingAfterCall: async (meetingId) =>
      meetingOffers.keepRecording(meetings.get(meetingId).id),
    getOpenAtLogin: async () => loginItemState(),
    setOpenAtLogin: async (on) => {
      const loginItem = adapters.loginItem;
      if (!loginItem) throw new InvalidInputError({ key: "error.openAtLogin.unsupported" });
      return loginItem.set(on === true);
    },
    openLoginItemSettings: async () => {
      await adapters.loginItem?.openSettings();
    },

    openDocumentFile: async (documentId) => {
      const file = await documents.openFile(documentId);
      return { ...file, stream: viewing.watch(file.document.id, file.stream) };
    },
    openDocumentImage: (documentId, path) => documents.openImage(documentId, path),
    readCellNumber: (documentId, sheet, ref) => documents.cellNumber(documentId, sheet, ref),
    showLinked: (link) => {
      const item = linkedItem(link);
      if (item && windowTookLinked) events.emit("agents.opened", { item, front: true });
      else if (item) heldLinked = item;
      return item !== null;
    },
    openDocumentInApp: async (documentId) => {
      const address = documents.get(documentId).web?.address;
      if (address) return adapters.browser.open(address);
      const path = await documents.filePath(documentId);
      if (!adapters.shell)
        throw new Error("This copy of IncarnaMind can't open files in other apps.");
      await adapters.shell.openPath(path);
    },
    showDocumentInFolder: async (documentId) => {
      const path = await documents.filePath(documentId);
      if (!adapters.shell) throw new Error("This copy of IncarnaMind can't show files.");
      adapters.shell.showItemInFolder(path);
    },
    showSavedFile: async (path) => {
      if (!outputs.saved(path)) throw new NotFoundError({ key: "error.files.notSaved.show" });
      if (!adapters.shell) throw new Error("This copy of IncarnaMind can't show files.");
      // The system shows nothing for a file that is gone, and says so in its own words when opening one.
      await stillSaved(path);
      adapters.shell.showItemInFolder(path);
    },
    openSavedFile: async (path) => {
      if (!outputs.saved(path)) throw new NotFoundError({ key: "error.files.notSaved.open" });
      if (!adapters.shell)
        throw new Error("This copy of IncarnaMind can't open files in other apps.");
      await stillSaved(path);
      await adapters.shell.openPath(path);
    },
    getAgents: async () => agents.settings(),
    setAgentsEnabled: (enabled) => agents.setEnabled(enabled),
    ...createOwnProgramHandlers({
      runner: adapters.ownAi,
      settings,
      agents,
      ownAiConversations,
      invalidateClientPreflight,
      recordAiConnected,
      dataFlowsChanged,
    }),
    connectAgent: async (input) => {
      const connected = await agents.connect(input);
      invalidateClientPreflight(connected.pairing.client);
      recordAiConnected(connected.pairing.client);
      return connected;
    },
    updateAgent: async (pairingId, input) => {
      const updated = await agents.update(pairingId, input);
      invalidateClientPreflight(updated.client);
      return updated;
    },
    disconnectAgent: (pairingId) => agentSetup.disconnect(pairingId),
    replaceAgentSkill: (pairingId) => agentSetup.replaceSkill(pairingId),
    agentNeedsRepair: (pairingId) => agentSetup.needsRepair(pairingId),
    repairAgent: (pairingId) => agentSetup.repair(pairingId),
    listAgentClients: async () => {
      const listed = await agentSetup.clients();
      const hasBinary =
        adapters.claudeCodeInstaller !== undefined &&
        (await adapters.claudeCodeInstaller.findBinary()) !== null;
      const checkBlocked = adapters.ownAi?.sealedCheckBlocked;
      const qwenBlocked = checkBlocked ? await checkBlocked("qwen-code") : null;
      const marked = listed.map((client) => {
        if (client.id === "claude-code" && hasBinary) {
          return { ...client, installed: true, noteConversationReady: true };
        }
        if (client.id === "qwen-code" && qwenBlocked !== null) {
          return { ...client, sealedCheckBlocked: qwenBlocked };
        }
        return client;
      });
      return [
        ...marked.filter((each) => each.installed),
        ...marked.filter((each) => !each.installed),
      ];
    },
    getClaudeCodeInstallAvailability: () => claudeCodeInstall.availability(),
    getClaudeCodeInstallState: async () => claudeCodeInstall.state(),
    installClaudeCode: () => claudeCodeInstall.install(),
    openClaudeCodeSignIn: () => {
      ownAiConversations.invalidatePreflight("claude-code");
      return claudeCodeInstall.openSignIn();
    },
    checkClaudeCodeAuth: () => {
      ownAiConversations.invalidatePreflight("claude-code");
      return claudeCodeInstall.checkAuth();
    },
    cancelClaudeCodeInstall: () => claudeCodeInstall.cancel(),
    resetClaudeCodeInstall: () => claudeCodeInstall.reset(),
    previewAgentSetup: async (client) => agentSetup.preview(client),
    setUpAgent: async (input) => {
      const before = new Set(agents.settings().pairings.map((each) => each.id));
      const out = await agentSetup.setUp(input);
      invalidateClientPreflight(out.pairing.client);
      if (!before.has(out.pairing.id)) recordAiConnected(out.pairing.client);
      return out;
    },
    undoAgentSetup: (pairingId) => agentSetup.undo(pairingId),
    copyAgentSetup: (pairingId) => agentSetup.settingsFor(pairingId),
    openAgentInstallAgain: (pairingId) => agentSetup.openInstallAgain(pairingId),
    agentsForOrganize: async (target) => {
      if (organizeModelOf(library.settings())) return { eligible: [], connected: false };
      const available = agentAsk.forOrganize(target);
      return available.connected && (await tagging.resolve())
        ? { eligible: [], connected: false }
        : available;
    },
    listAgentsToAsk: async (mindId, documentId) =>
      agents.askable(typeof mindId === "string" && mindId !== "" ? mindId : null, documentId),
    listNoteAgents: async (mindId) =>
      ownAiConversations.hostedCandidates(
        typeof mindId === "string" && mindId !== "" ? mindId : null,
      ),
    askAgent: (input) => agentAsk.ask(input),
    checkWithOwnAi(mindId, pairingId) {
      if (
        typeof mindId !== "string" ||
        (pairingId !== undefined && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      return ownAiChecks.check(mindId, pairingId);
    },
    stopOwnAiCheck: async (mindId) => ownAiChecks.stop(mindId),
    listRunningChecks: async () => ({
      builtIn: checks.runningChecks(),
      ownAi: [...ownAiChecks.runningChecks(), ...(acpNarrowChecks?.runningWhole() ?? [])],
    }),
    async checkReplyWithOwnAi(turnId, pairingId) {
      if (
        typeof turnId !== "string" ||
        turnId === "" ||
        (pairingId !== undefined && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      return ownAiChecks.checkReply(replyToCheck(turnId), pairingId);
    },
    stopReplyCheck: async (turnId) => {
      if (typeof turnId !== "string" || turnId === "") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      ownAiChecks.stopReply(turnId);
    },
    askInNote: (input) => acpNarrowChecks?.ask(input) ?? ownAiConversations.ask(input),
    typedInNote: (input) => ownAiConversations.typed(input),
    stopInNote: async (conversationId) => {
      if (typeof conversationId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      ownAiConversations.stop(conversationId);
    },
    discardInNote: async (conversationId, turnId) => {
      if (typeof conversationId !== "string" || typeof turnId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.discard(conversationId, turnId);
    },
    restoreDiscardedInNote: async (conversationId, turnId, restore) => {
      if (typeof conversationId !== "string" || typeof turnId !== "string") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      return ownAiConversations.restoreDiscarded(conversationId, turnId, restore);
    },
    sendNowInNote: async (conversationId, turnId) => {
      if (typeof conversationId !== "string" || typeof turnId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      ownAiConversations.sendNow(conversationId, turnId);
    },
    editHeldInNote: async (input) => {
      const edit: unknown = isRecord(input) ? input.edit : null;
      if (
        !isRecord(input) ||
        typeof input.conversationId !== "string" ||
        typeof input.turnId !== "string" ||
        typeof input.clientId !== "string" ||
        input.clientId === "" ||
        !isRecord(edit) ||
        !(
          edit.kind === "open" ||
          edit.kind === "cancel" ||
          (edit.kind === "save" && typeof edit.words === "string")
        )
      )
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.editHeld(input);
    },
    answerInNote: async (conversationId, questionId, answer) => {
      if (!isValidNoteAnswerInput(conversationId, questionId, answer))
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      ownAiConversations.answer(conversationId, questionId, answer);
    },
    noteTurnNow: async (conversationId) => {
      if (typeof conversationId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.now(conversationId);
    },
    noteRunningTurns: async () => ownAiConversations.runningTurns(),
    noteUnseenTurns: async () => ownAiConversations.unseenTurns(),
    markNoteTurnsSeen: async (target) => {
      if (
        !isRecord(target) ||
        (target.mindId !== undefined && typeof target.mindId !== "string") ||
        (target.turnId !== undefined && typeof target.turnId !== "string") ||
        (target.conversationId !== undefined && typeof target.conversationId !== "string") ||
        (!target.mindId && !target.turnId && !target.conversationId)
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      ownAiConversations.markSeen(target);
    },
    noteDrafts: async () => ownAiConversations.noteDrafts(),
    noteConversation: async (conversationId) => {
      if (typeof conversationId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.turns(conversationId);
    },
    noteTurnsForMind: async (mindId) => {
      if (typeof mindId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.turnsForMind(mindId);
    },
    noteConversations: async () => ownAiConversations.list(),
    latestNoteConversation: async (mindId, pairingId) => {
      if (typeof mindId !== "string" || (pairingId !== undefined && typeof pairingId !== "string"))
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.latestFor(mindId, pairingId);
    },
    noteActiveConversations: async () => ownAiConversations.activeByPairing(),
    selectNoteConversation: async (pairingId, conversationId) => {
      if (
        typeof pairingId !== "string" ||
        pairingId === "" ||
        (conversationId !== null && typeof conversationId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      ownAiConversations.selectActive(pairingId, conversationId);
    },
    renameNoteConversation: async (conversationId, title) => {
      if (typeof conversationId !== "string" || typeof title !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      ownAiConversations.rename(conversationId, title);
    },
    deleteNoteConversation: async (conversationId) => {
      if (typeof conversationId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      await ownAiConversations.remove(conversationId);
    },
    noteModels: async (mindId, conversationId, pairingId) => {
      if (
        typeof mindId !== "string" ||
        (conversationId !== undefined &&
          conversationId !== null &&
          typeof conversationId !== "string") ||
        (pairingId !== undefined && pairingId !== null && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const { models, ...rest } = await ownAiConversations.models(
        mindId,
        conversationId,
        pairingId,
      );
      return { models: [...models], ...rest };
    },
    chooseNoteModel: async (mindId, conversationId, model, pairingId) => {
      if (
        typeof mindId !== "string" ||
        (conversationId !== null && typeof conversationId !== "string") ||
        (model !== null && typeof model !== "string") ||
        (pairingId !== undefined && pairingId !== null && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      await ownAiConversations.chooseModel(mindId, conversationId, model, pairingId);
    },
    chooseNoteMode: async (mindId, conversationId, mode, pairingId) => {
      if (
        typeof mindId !== "string" ||
        (conversationId !== null && typeof conversationId !== "string") ||
        (mode !== null && !(NOTE_MODES as readonly string[]).includes(mode)) ||
        (pairingId !== undefined && pairingId !== null && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      await ownAiConversations.chooseMode(mindId, conversationId, mode, pairingId);
    },
    ownAiRunsHere: () =>
      probeOwnAiRunsHere(adapters.ownAi, NOTE_CONVERSATION_CLIENTS, everInstalledOwnAi),
    frontAgent: (pairingId) => agentAsk.front(pairingId),
    ...versions.deckApi,
    closingFiles: () => filesClosing.closingFiles(),
    markFilesUnfinished: () => filesClosing.markUnfinished(),
    writingDecks: () =>
      decksBeingWritten.size === 0
        ? null
        : Promise.allSettled([...decksBeingWritten]).then(() => undefined),
    deckRefusal: async (documentId) => {
      if (typeof documentId !== "string") return null;
      const zip = openPackage(await readDeck(documentId));
      return zip.rewritable ? protectionOf(zip) : "unrewritable";
    },
    deckProposals: async (documentId) => deckProposals.list(documentId),
    deckProposalPreview: (proposalId, options) =>
      deckProposals.previewBytes(proposalId, options?.fit),
    acceptDeckProposal: (proposalId, options) =>
      writingDeck(
        versions.trackDeckProposalAccept(
          deckProposals.get(proposalId),
          deckProposals.accept(proposalId, options),
        ),
      ),
    rejectDeckProposal: async (proposalId) => deckProposals.reject(proposalId),
    undoDeckProposal: (undoId) => writingDeck(deckProposals.undo(undoId)),
    handedFileOf: async (mindId) => {
      const found = handedFiles.ofMind(mindId);
      if (!found) return null;
      const { pairingId: _, path: __, ...file } = found.file;
      return {
        file,
        version: found.version.number,
        versions: handedFiles
          .versions(found.file.id)
          .map(
            ({ id: _id, file: _file, unread: _unread, checkedAt: _checked, ...version }) => version,
          ),
      };
    },
    listCanvases: async () => canvases.forWindows(),
    showCanvas: async (canvasId, version) =>
      canvases.show(
        typeof canvasId === "string" ? canvasId : "",
        Number.isInteger(version) ? version : undefined,
      ),
    listCanvasVersions: async (canvasId) =>
      canvases.versions(typeof canvasId === "string" ? canvasId : ""),
    restoreCanvasVersion: async (canvasId, version) => {
      if (!Number.isInteger(version))
        throw new NotFoundError({ key: "error.canvas.versionNotFound" });
      const { pairingId: _, ...canvas } = canvases.restoreVersion(
        typeof canvasId === "string" ? canvasId : "",
        version,
      );
      return canvas;
    },
    canvasCitation: async (frameUrl, token) => {
      const host = typeof frameUrl === "string" ? canvasHostOf(frameUrl) : null;
      const found = host && typeof token === "string" ? canvases.citation(host, token) : null;
      if (!found) return null;
      const { citation, number } = found;
      const now = recheckCitation(documents, {
        documentId: citation.documentId,
        quote: citation.quote,
        pageFrom: citation.pageFrom,
        pageTo: citation.pageTo,
        location: citation.location,
        contentHash: citation.contentHash,
      });
      return {
        documentId: citation.documentId,
        quote: citation.quote,
        pageFrom: citation.pageFrom,
        pageTo: citation.pageTo,
        location: citation.location,
        contentHash: citation.contentHash,
        check: now.check,
        checkReason: now.checkReason,
        number,
      };
    },
    deleteCanvas: async (canvasId) => removeCanvas(canvasId),
    canvasShowing: (host) => canvases.showing(host),
    serveCanvas: (host, path) => canvases.served(host, path),
    listAgentRequests: async (mindId) =>
      typeof mindId === "string" ? agents.requestsFor(mindId) : [],
    listAiOutputs: async () => aiOutputs.list(),
    readAiOutputNoteSnapshot: async (versionId) => aiOutputs.readNoteSnapshot(versionId),
    ...versions.api,
    getAgentLaunch: (pairingId) => agents.launch(pairingId),
    listAgentActivity: async (pairingId) => agents.activity(pairingId),
    reconcileDocuments: () => documents.linkedFolders.sync(),
    systemSleeping: () => meetings.sleeping(),
    sessionEnding: () => {
      content.storeWaiting();
      // A disk that refuses the Meeting's save mustn't keep the host from recording the end.
      try {
        meetings.sleeping();
      } catch (error) {
        (adapters.log ?? silentLogger).error("meeting.sessionEndSaveFailed", {
          error: error instanceof Error ? error.name : "unknown",
          reason: unsavedReason(error),
        });
      }
      return unsaved.atEnd();
    },
    systemAwake: () => {
      meetings.awake();
      calendars.awake();
      meetingOffers.refresh();
      documents.linkedFolders.checkWatchedFolders();
    },
    checkWatchedFolders: () => documents.linkedFolders.checkWatchedFolders(),
    windowCalled: (window, method, input) => windows.called(window, method, input),
    windowGone: (window) => windows.gone(window),
    windowReloaded: (window) => windows.reloaded(window),
    dropLayout: (windowId) => leftEmptyNotes.windowClosed(windowId, () => layouts.drop(windowId)),
    on: (event, listener) => events.on(event, listener),
    onAnyEvent: (listener) => events.onAny(listener),
    dataFlows: consent.registry,
    networkTraffic: privacy.traffic,
    retention,
    citedPageImage: (citation) => citedPages.image(citation),
    startTask: (kind, mindId, input) => tasks.start(kind, mindId, input),
    prepareChatModel: (choice) => chat.prepareModel(choice),
    close: () => {
      if (lifetime.signal.aborted) return;
      // As if each tab closed, before anything below stops (#1337).
      leftEmptyNotes.quitting();
      lifetime.abort();
      // First, so no layout reads a Document after the database below has closed.
      filesClosing.close();
      checkItems.close();
      candidateReviews.close();
      // What a Meeting has captured is saved before anything else stops, a line left unsent too.
      for (const meetingId of [...quickNoteDrafts.keys()]) keepUnsentLine(meetingId);
      liveSummaries.close();
      meetingOffers.close();
      meetings.close();
      calendars.close();
      transcripts?.close();
      speakerModel?.close();
      // Notes being filled in are left as they were: the next start says so.
      meetingFill.close();
      // Outside agents can't reach the core while it closes.
      void ownAiConversations.closeWarm().catch((error: unknown) => console.error(error));
      void agents.close().catch((error: unknown) => console.error(error));
      // First, so stopping the Answers below starts no background work.
      citedPages.close();
      background.close();
      // An import goes on from where it got to at the next start.
      wordImports.close();
      void chatGpt.cancelSignIn();
      // Tasks stop where they are first, their journal as it was, so they go on at the next
      // start; what they wait for is withdrawn before approvals deny what is left.
      tasks.close();
      // Answers being written keep what they have, marked "stopped"; Tool calls waiting for
      // the User's approval are denied, and Skill scripts running are stopped.
      answers.stopAll();
      void webSearch.close().catch((error: unknown) => console.error(error));
      void publicFetcher.close().catch((error: unknown) => console.error(error));
      suggestions.stop();
      edits.stopAll();
      checks.stopAll();
      skillDrafts.stopAll();
      scriptRunner.close();
      adapters.analysisRuntime?.close();
      pythonRuntime?.close();
      approvals.close();
      connectors.close();
      tagger.close();
      library.close();
      batches.close();
      skills.close();
      modelSpend.close();
      stopTrackingUsage();
      consent.close();
      outputs.close();
      citationStyles.close();
      canvases.close();
      documents.close();
      embeddingModel.close();
      rerankingModel.close();
      textRecognitionModel?.close();
      activity.stop();
      checkpoints.close();
      aiUse.close();
      mindIndex.close();
      reframed.close();
      events.clear();
      content.closeAll();
      unsaved.quit();
      // The Word import screen's temporary .docx copies go with the app.
      for (const folder of wordConversions.values()) {
        void rm(folder, { recursive: true, force: true }).catch(() => undefined);
      }
      wordConversions.clear();
      db.close();
    },
  };
  return api;
}

/** The account's name, or "" where the OS can't say (`userInfo` throws for a user without one). */
function accountName(): string {
  try {
    return userInfo().username;
  } catch (error) {
    console.warn("settings.accountName", error instanceof Error ? error.message : String(error));
    return "";
  }
}
