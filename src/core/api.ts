/**
 * The core's public interface: the only API the UI uses.
 *
 * The preload script exposes it to the renderer over IPC, and the tests drive it
 * directly. Everything that crosses it is plain data, so it survives IPC.
 *
 * This file must stay free of imports with side effects: the preload script and
 * the renderer import it.
 * The modules under `src/core/api/` take type-only imports for the same reason.
 */

export type { CommandTarget, OfferedCommand, Yours } from "../shared/commands";
export type {
  CallHelpKind,
  HelpKeys,
  MeetingHelpKind,
  MeetingHelpTemplate,
} from "../shared/meetingHelp";
export type { NoteReadBatch } from "../shared/noteRead";
export type { AgentSettings } from "./agents/agentSettingsTypes";
export type {
  CustomAcpInvalidReason,
  CustomAcpProbeResult,
  CustomAcpSetResult,
} from "./agents/customAcpTypes";
export type * from "./agents/noteAskOptions";
export type { NoteRequestPurpose, UpdateCitationTarget } from "./agents/noteAskPurpose";
export type {
  NoteComposedRequest,
  NoteQuoteCheck,
  NoteTurnRequestPayload,
  NoteTurnRestoreInput,
} from "./agents/noteAskRestoreTypes";
export type {
  NoteActionLibrary,
  NoteCheckStep,
  NoteCheckStepProblem,
  NoteStep,
} from "./agents/noteStep";
export { NOTE_WRITE_PROBLEMS, type NoteWriteProblem } from "./agents/noteWriteProblems";
export type { OwnAiCheckStart, OwnAiCheckStarted } from "./agents/ownAiCheckStarted";
export type { ClaimCheckFailure } from "./answers/checks/claimFailureTypes";
export type {
  CanvasPageText,
  CheckDoc,
  CheckDocChanged,
  CheckedItemVersion,
  CheckItem,
  CheckItemInput,
  CheckItemStart,
  CheckItemState,
  ConfirmCheckQuoteInput,
  FileCheckMade,
  FileCheckResult,
  FixedSince,
  PictureNotRead,
} from "./answers/checks/itemTypes";
export type {
  ClaimChange,
  ClaimCorrection,
  ClaimCorrectionChoice,
  GivenVerdict,
} from "./answers/checks/verdictWords";
export * from "./api/accounts";
export * from "./api/agents";
export * from "./api/answerEvents";
export * from "./api/canvases";
export * from "./api/checkRuns";
export {
  ANNOTATION_COLOURS,
  type AnnotationAnchor,
  type AnnotationColour,
  type AnnotationEdit,
  type AnnotationSource,
  type AnnotationsIn,
  type AskedPick,
  type AskedPictureData,
  type AskedTable,
  CITATION_CHECK_REASONS,
  type CitationCheck,
  type CitationCheckReason,
  type CitationKeptInside,
  type CitedArea,
  type CitePassageInput,
  type CreateAnnotationInput,
  DELETED_KINDS,
  type DeletedAgainRef,
  type DeletedKind,
  type DeletedRef,
  type ExpiredAudio,
  type FolderDeletion,
  type KeptCitationText,
  type LibrarySource,
  MAX_CITED_PAGES,
  MOST_ASKED_QUOTES,
  type QuotedName,
  type QuotedPiece,
  type QuotedWords,
  RECENTLY_DELETED_DAYS,
  type RestoreResult,
  type SelectedPart,
  type TagAsShown,
  type TagSourceRevert,
  type TurnPlace,
} from "./api/citationBasics";
export * from "./api/citationRecords";
export * from "./api/citations";
export * from "./api/claimChecks";
export * from "./api/comparison";
export * from "./api/consent";
export * from "./api/conversations";
export * from "./api/coreApi";
export * from "./api/documents";
export * from "./api/editActions";
export * from "./api/events";
export * from "./api/exports";
export * from "./api/figures";
export * from "./api/linkedFolders";
export * from "./api/meetingCapture";
export * from "./api/meetings";
export * from "./api/mindChecks";
export * from "./api/mindEdits";
export * from "./api/minds";
export * from "./api/mindToolCalls";
export * from "./api/noteAsk";
export * from "./api/noteCheckEvents";
export * from "./api/noteTurns";
export * from "./api/privacy";
export * from "./api/providers";
export * from "./api/references";
export * from "./api/settings";
export * from "./api/skills";
export * from "./api/sourceDiscovery";
export * from "./api/webSources";
export * from "./api/wordImport";
export type { FigureScheduleModel, FigureScheduleReason } from "./chatModelNames";
export type { CreateMindInput } from "./createMindInput";
export type { ConsentRequest, DataFlow, DataFlowStatus, RegisteredDataFlow } from "./dataFlowTypes";
export type {
  DeckChange,
  DeckCitationRecord,
  DeckPlaceKind,
  DeckProposal,
  DeckProposalAccepted,
  DeckProposalFitChoice,
  DeckProposalItem,
  DeckProposalOverflow,
  DeckProposalUndone,
} from "./decks/proposalTypes";
export type {
  AssignmentChange,
  AssignmentState,
  DocumentBatch,
  DocumentGroupAssignment,
  DocumentWall,
  LibraryGroup,
  LibraryGroupInput,
  LibrarySnapshot,
} from "./library/types";
export type { TranscriptProblem, TranscriptState } from "./meetings/transcriptState";
export type { NoteDoing } from "./noteDoingTypes";
export type { DecisionHost } from "./providers/catalog/decisions";
export type { TagKind } from "./tags/kinds";
export type * from "./versions/types";
