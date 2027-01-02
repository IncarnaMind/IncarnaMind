import type { AgentSettings } from "../agents/agentSettingsTypes";
import type { OwnAiCheckStarted } from "../agents/ownAiCheckStarted";
import type { CheckDocChanged } from "../answers/checks/itemTypes";
import type { ConsentRequest, RegisteredDataFlow } from "../dataFlowTypes";
import type { DeckProposal } from "../decks/proposalTypes";
import type { DocumentBatch, DocumentGroupAssignment } from "../library/types";
import type { VersionTarget } from "../versions/types";
import type {
  ChatGptPlanStatus,
  ChatReadiness,
  ClaudeAccountStatus,
  CopilotStatus,
} from "./accounts";
import type { ClaudeCodeInstallState } from "./agents";
import type {
  AnswerCitationAdded,
  AnswerFailed,
  AnswerFinished,
  AnswerPhaseEvent,
  AnswerReasoning,
  AnswerToolCallEvent,
} from "./answerEvents";
import type { AgentCanvasChange, AgentOpened, Canvas } from "./canvases";
import type { OwnAiCheckEnd } from "./checkRuns";
import type { KeptCitationText } from "./citationBasics";
import type { MindUpdate } from "./citationRecords";
import type { EmbeddingSettings, OllamaPullProgress } from "./consent";
import type { ConversationMessage } from "./conversations";
import type { FileWriteRequest, OutputSettings } from "./exports";
import type { Examples, Folder, LinkedFolder } from "./linkedFolders";
import type { Meeting, MeetingLevel, TranscriptionModelStatus } from "./meetingCapture";
import type { WindowLayout } from "./meetings";
import type { AnswerDelta, AnswerStarted, MindCheckEarly, SuggestionAccepted } from "./mindChecks";
import type { EditAsk, MindWriting, RateLimitWaiting } from "./mindEdits";
import type { Mind, NoteCitations } from "./minds";
import type { NoteTurnEvent } from "./noteAsk";
import type {
  AskedCheckEnd,
  NoteCheckRunningEvent,
  OwnAiCheckProgress,
  OwnAiCheckQuiet,
  ReplyCheckEnd,
} from "./noteCheckEvents";
import type {
  AgentActivity,
  AgentCitationShown,
  AgentNoteChange,
  AgentRequest,
  NoteDraftEvent,
  NoteTurnStepsEvent,
} from "./noteTurns";
import type { AiUseStatus, JevSettings, PrivacySettings } from "./privacy";
import type { EmbeddingModelStatus, RerankSettings } from "./providers";
import type { Document } from "./references";
import type { DecisionHostStatus, MeetingOffers, Settings } from "./settings";
import type { CalendarsState, Skill } from "./skills";
import type { Tag } from "./sourceDiscovery";

/**
 * Events the core pushes to the UI, by name, with their payloads. Tickets that
 * need to push something (processing progress, Answer streams) add their
 * events here. Payloads are plain data (Uint8Array included), so they survive IPC.
 */
/** Why storage refused changes to a Mind (#1119), from the database's own code. */
export type SaveFailureReason = "full" | "io" | "readOnly" | "busy" | "other";

/** Changes to Minds storage refused (#1119): kept in memory while the app runs, tried again. */
export interface UnsavedChanges {
  /** How many changes wait, in all the Minds, deleted ones included (#1202). */
  count: number;
  /** The Minds they wait in, but deleted ones: a copy of those isn't offered. */
  mindIds: string[];
  reason: SaveFailureReason;
  /** The database's own words, for Details. */
  detail: string;
}

/** The Library's database is damaged: a restart can put back the copy made at `copyMadeAt`, if any. */
export interface LibraryDamage {
  copyMadeAt: string | null;
}

/** The changes that still wait as the system ends the session (#2309): how many, and in which Minds. */
export interface UnsavedAtEnd {
  count: number;
  /** Each Mind's share of `count`, deleted Minds left out. */
  minds: { mindId: string; count: number }[];
}

export interface CoreEvents {
  /** The settings in effect changed, e.g. the interface language. */
  "settings.changed": Settings;
  /** The computer woke from sleep: open screens refresh clock-dependent words without waiting. */
  "system.awake": null;
  /**
   * Items left Recently deleted, by deleting permanently or after 30 days: read `listDeleted` again.
   */
  "deleted.changed": null;
  /**
   * Minds were created, renamed, moved to another Folder, deleted, restored or edited, or
   * their Folder was deleted or restored: the list as `listMinds` now returns it.
   */
  "minds.changed": Mind[];
  /**
   * Conversations were started, asked in, renamed, moved to another Folder, deleted or
   * restored, or their Folder was deleted or restored: read `listConversations` again.
   */
  "conversations.changed": null;
  /**
   * A message of a conversation, whole: a Question was asked, or an Answer was written
   * (as it streams, at most every 50 ms, and when it ends). Replace it by its `id`.
   */
  "conversation.message": ConversationMessage;
  /** A window's tabs and groups changed: by `changeLayout`, or a deleted Mind's tab closed. */
  "layout.changed": { windowId: string; layout: WindowLayout };
  "examples.changed": Examples;
  /** A Mind's content changed. Clients editing that Mind apply the update to their `Y.Doc`. */
  "mind.update": MindUpdate;
  /** The assistant is writing changes into a Mind as they come (#202), or has stopped. */
  "mind.writing": MindWriting;
  /** An edit too long for one request, on a model billed per token, waits for the User's go (#2348). */
  "edits.ask": EditAsk;
  /** Changes storage refused wait in memory, or (null) all of them are stored now (#1119). */
  "minds.unsaved": UnsavedChanges | null;
  /** Making the Library's daily copy found its database damaged: once while the app runs. */
  "library.damaged": LibraryDamage;
  /** A deck's waiting AI Proposals changed (#149 part 2). */
  "deck.proposals": { documentId: string; proposals: DeckProposal[] };
  /** A Mind's Checkpoints changed: one was saved, kept for good, or thinned out. Read `listCheckpoints` again. */
  "checkpoints.changed": { mindId: string };
  /** An item's version list changed: read `listVersions` again (#4171). */
  "versions.changed": { target: VersionTarget };
  /** A Note's results whose frame changed are worked out (`MindContentSnapshot.judged`): read it again. */
  "mind.reframed": { mindId: string };
  /** What these Notes cite changed, or they were read for the first time (#345). */
  "citations.changed": { notes: NoteCitations[] };
  /**
   * A Document was added or restored, or its processing status (or embedding
   * progress) changed, or its creation date, title or reference record was read
   * in the background. Carries the whole Document.
   */
  "document.status": Document;
  /** The built-in embedding model's state changed, or its download made progress. */
  "embeddingModel.status": EmbeddingModelStatus;
  /** The built-in text recognition model's download state changed (#397). */
  "textRecognitionModel.status": EmbeddingModelStatus;
  /**
   * The embedding model search uses changed, or local mode, or a rebuild made
   * progress (a Document finished) or finished, or the provider failed or recovered.
   */
  "embedding.changed": EmbeddingSettings;
  /**
   * Rerank was set up, changed or removed on this device, or paused by local
   * mode; or the built-in reranking model's download moved on.
   */
  "rerank.changed": RerankSettings;
  /** Whether Questions can be asked may have changed. */
  "chatReadiness.changed": ChatReadiness;
  /** The Output location, or what IncarnaMind may do in a Linked folder, changed. */
  "outputSettings.changed": OutputSettings;
  /** A save waits for the User's answer: where new files go, or whether it may add files to a Linked folder. */
  "fileWrite.requested": FileWriteRequest;
  /** A save's question was answered, here or in another window, or withdrawn. */
  "fileWrite.resolved": { requestId: string };
  /** A data flow needs the User's consent before anything is sent. */
  "consent.requested": ConsentRequest;
  /** A consent request was answered, here or in another window. */
  "consent.resolved": { requestId: string; accepted: boolean };
  /** The User allowed or revoked a data flow in Settings. */
  "dataFlows.changed": RegisteredDataFlow[];
  /** The privacy choices changed, e.g. crash reports were turned on. */
  "privacy.changed": PrivacySettings;
  /** The record of AI use gained or lost entries (recorded, cleared or restored). */
  "aiUse.changed": AiUseStatus;
  /** Progress of a model download through Ollama. */
  "ollama.pullProgress": OllamaPullProgress;
  /**
   * Documents whose file moved to another Folder on disk, or into or out of
   * a Linked folder, or notes whose Obsidian vault came or went. Carries each Document whole.
   */
  "documents.moved": Document[];
  /** Documents removed from the index, by the User or with their Linked folder: their ids. */
  "documents.removed": string[];
  /** A Document's highlights and notes changed (#327): read `listAnnotations` again. */
  "annotations.changed": { documentId: string };
  /** A cited page's picture finished saving (#133): read `citedPageImage` again. */
  "citedPage.saved": { documentId: string; contentHash: string; pageFrom: number; pageTo: number };
  /** A Document renamed, by the User or the assistant (#1110), whole as it is named now. */
  "documents.renamed": Document[];
  /** Who's who in a Transcript changed (#138): the Document whole, as it is now. */
  "documents.speakersChanged": Document[];
  /** The Documents whose PDF password is kept changed (#763): their ids now. */
  "documentPasswords.changed": string[];
  /** Folders appeared or went with the folders on disk: the list as `listFolders` now returns it. */
  "folders.changed": Folder[];
  /**
   * Linked folders were added, removed, paused or resumed, or one's status,
   * layout, progress or online-only files changed: the list as
   * `listLinkedFolders` now returns it.
   */
  "linkedFolders.changed": LinkedFolder[];
  /**
   * A Linked folder was unlinked, and the text its Citations quote kept: the
   * list as `listKeptCitationTexts` now returns it.
   */
  "keptCitationTexts.changed": KeptCitationText[];
  /** Tags were created (including the presets), edited, deleted or restored: the list as `listTags` now returns it. */
  "tags.changed": Tag[];
  /**
   * The Library's Folders or settings changed, or a deleted Folder left its
   * Documents Not in a Folder, or a restored one took them back: read the current snapshot.
   */
  "library.changed": null;
  /**
   * Documents' Library assignments changed: the User put one in a Folder or
   * took it out, or a Folder bound to a folder on disk filed it. Carries each
   * one's assignment whole, as `getLibrary` lists it, so the snapshot needn't
   * be read again.
   */
  "library.assignments": DocumentGroupAssignment[];
  /**
   * A batch of Documents added together moved on: one joined it or was read. Carries the batch
   * whole.
   */
  "documents.batch": DocumentBatch;
  /**
   * Documents' Tags changed, or where automatic tagging is for them: the User
   * added or removed a Tag, automatic tagging started, waited, finished or
   * failed, or a deleted Tag left them. Carries each Document whole.
   */
  "documents.tagged": Document[];
  /**
   * Documents' reference records changed (#286): the User edited one or put
   * one back, or Look up filled one. Reading a record from a file comes with
   * "document.status". Carries each Document whole.
   */
  "references.changed": Document[];
  /** A Check this Note run's sentences checked before it marks them (`MindCheckEarly`). */
  "mindCheck.early": MindCheckEarly;
  /** A check or an Answer waits on the model's rate limit, or no longer does: its line says when it resumes. */
  "rateLimit.waiting": RateLimitWaiting;
  /** How far a Mind's `checkReferences` is: `done` of `total` entries looked up. */
  "referenceCheck.progress": { mindId: string; done: number; total: number };
  /** `exportNotes` has written or failed `done` of `total` Notes. */
  "notesExport.progress": { exportId: string; done: number; total: number };
  /** `importReferences` has matched `done` of `total` references. */
  "references.importProgress": { done: number; total: number };
  /** The ChatGPT sign-in changed: started, finished, signed out, or expired. */
  "chatGptPlan.changed": ChatGptPlanStatus;
  /** The Claude account sign-in changed: started, finished, signed out, or expired. */
  "claudeAccount.changed": ClaudeAccountStatus;
  /** The Copilot sign-in changed: started, showed its code, finished, signed out, or expired. */
  "copilot.changed": CopilotStatus;
  /** Jev was set up, changed or removed on this device. */
  "jev.changed": JevSettings;
  /** A decision model host's key or account was kept or forgotten: the list as `listDecisionHosts` returns it. */
  "decisions.changed": DecisionHostStatus[];
  /**
   * Skills were imported, duplicated, turned on or off, removed or restored:
   * the list as `listSkills` now returns it.
   */
  "skills.changed": Skill[];
  /**
   * The Answer event stream. The core writes each Answer into its Mind's Yjs
   * document as it streams (its text, Citations and Tool calls), so every
   * window sees it; these events are for UI state, e.g. the stop button, and
   * for the evaluation.
   */
  "answer.started": AnswerStarted;
  /** The Answer is loading its model, searching, or writing: its meta line says which. */
  "answer.phase": AnswerPhaseEvent;
  "answer.reasoning": AnswerReasoning;
  "answer.delta": AnswerDelta;
  "answer.toolCallStarted": AnswerToolCallEvent;
  "answer.toolCallFinished": AnswerToolCallEvent;
  "answer.citationAdded": AnswerCitationAdded;
  "answer.finished": AnswerFinished;
  "answer.failed": AnswerFailed;
  /** The User accepted a suggestion into a Mind (see `acceptSuggestion`). */
  "suggestion.accepted": SuggestionAccepted;
  /**
   * A Meeting was created, started, paused, resumed, stopped or discarded, a
   * source's state changed, or its audio was saved or deleted: the list as
   * `listMeetings` now returns it.
   */
  "meetings.changed": Meeting[];
  "transcriptionModel.status": TranscriptionModelStatus;
  /** Calendar accounts were connected, chosen, read or failed (#190). */
  "calendars.changed": CalendarsState;
  /** The events on counted calendars changed: listCalendarEvents again. */
  "calendarEvents.changed": null;
  /** About ten times a second while a Meeting's audio is captured: how loud each source is. */
  "meetings.level": MeetingLevel;
  /** A notification that a Meeting's notes were filled in was clicked: its Mind is shown (#142). */
  "meetings.notesShown": { mindId: string };
  /** The offer to take notes in a call, or a call's end, came or went (#208). */
  "meetings.offers": MeetingOffers;
  /**
   * Sent by the host, not the core: the User clicked an offer's notification where no menu can
   * show it (#208). Home, which holds the offer with Take notes, comes in front.
   */
  "meetings.offerShown": null;
  "meetings.offerLinkFailed": null;
  /**
   * Connecting agents was turned on or off, Local mode paused or resumed them, or a pairing
   * was made, changed, used or removed: as `getAgents` now returns it.
   */
  "agents.changed": AgentSettings;
  "claudeCodeInstall.changed": ClaudeCodeInstallState;
  /** An outside agent made a call (see `listAgentActivity`). */
  "agents.activity": AgentActivity;
  /**
   * A User-requested clear couldn't verify an old mirrored copy folder (e.g. a file was added or
   * its index changed): emitted once per folder per run so the window can show one plain line
   * where the clear was asked for (#4392).
   */
  "agents.filesClearLeftBehind": { path: string };
  /** A request to the User's own AI was made or read (see `listAgentRequests`). */
  "agents.request": AgentRequest;
  /** A built-in Check on a Note started or finished (#3937). */
  "check.running": NoteCheckRunningEvent;
  /** A check on the User's own AI started in the background (see `checkWithOwnAi`, #3937). */
  "agents.ownCheckStarted": OwnAiCheckStarted;
  /** A check on the User's own AI ended (see `checkWithOwnAi`). */
  "agents.ownCheck": OwnAiCheckEnd;
  "agents.ownCheckProgress": OwnAiCheckProgress;
  /** Nothing has come from a check's program for a minute, or something came again (#4995). */
  "agents.ownCheckQuiet": OwnAiCheckQuiet;
  /** A check the User asked of their AI in its own chat ended (#3961). */
  "agents.askedCheckEnded": AskedCheckEnd;
  /** A check of a Note-input reply on the User's own AI ended (see `checkReplyWithOwnAi`, #3889). */
  "agents.replyCheck": ReplyCheckEnd;
  /** A file version's check changed (#4170). */
  "checkDoc.changed": CheckDocChanged;
  /** A request at a Note's foot is working, or ended (see `askInNote`). */
  "agents.noteTurn": NoteTurnEvent;
  /** Steps-only update when a background `check_this_note` settles after a turn ended (#4138). */
  "agents.noteTurnSteps": NoteTurnStepsEvent;
  /** Live streamed text of a `propose_changes` call filling a Note as it is written (#4046). */
  "agents.noteDraft": NoteDraftEvent;
  /** The mode the input shows for a conversation may have changed (see `noteModels`). */
  "agents.noteMode": { conversationId: string | null; mindId: string };
  /** The chosen model the input shows for a conversation or blank Note may have changed. */
  "agents.noteModel": { conversationId: string | null; mindId: string | null };
  /** The list or names of own-AI Note conversations changed (#3731). */
  "agents.noteConversationsChanged": { conversationId?: string };
  /** An outside agent asked to show one of its Citations: open it in the viewer, in front. */
  "agents.citationShown": AgentCitationShown;
  /** An outside agent wrote a Note, or changed one it wrote (#3371). */
  "agents.noteChanged": AgentNoteChange;
  /** The live Canvases changed: one was published or updated (#3406). */
  "canvases.changed": Canvas[];
  /** An outside agent published a Canvas, or a new version of one (#3406). */
  "agents.canvasChanged": AgentCanvasChange;
  /** An outside agent made a Note, a file's Note or a Canvas: open it (#3534). */
  "agents.opened": AgentOpened;
  /** The local list of AI-made items changed (a Note turn, Canvas, Word file or handed file). */
  "aiOutputs.changed": null;
}

export type CoreEventName = keyof CoreEvents;

export type CoreEventListener<E extends CoreEventName> = (payload: CoreEvents[E]) => void;

/** Stops a listener. Safe to call more than once. */
export type Unsubscribe = () => void;

/** The push half of the core's public interface. */
export interface CoreEventSource {
  on<E extends CoreEventName>(event: E, listener: CoreEventListener<E>): Unsubscribe;
}
