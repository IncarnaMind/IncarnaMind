import type { NoteConversationClientId } from "../agents/clientDefinitions";
import type { NoteAnswer } from "../agents/noteAskOptions";
import type { NoteTurnRestoreInput } from "../agents/noteAskRestoreTypes";
import type { OwnAiCheckStart } from "../agents/ownAiCheckStarted";
import type {
  DeckProposal,
  DeckProposalAccepted,
  DeckProposalFitChoice,
  DeckProposalUndone,
} from "../decks/proposalTypes";
import type { ShapeEdit } from "../exports/pptxPatch/shapeEdit";
import type {
  AgentPairing,
  AgentSetupResult,
  AskAgentInput,
  AskAgentResult,
  SetUpAgent,
  SetUpAgentInput,
} from "./agents";
import type {
  Canvas,
  CanvasFrame,
  CanvasVersionInfo,
  DeckEdit,
  DeckRestored,
  DeckUnwritable,
  HandedFileOfMind,
  KeptDeckStates,
} from "./canvases";
import type { SavedCanvasExport, SavedFile } from "./exports";
import type {
  NoteHeldEditInput,
  NoteMode,
  NoteRequestInput,
  NoteTurn,
  NoteTurnEvent,
  NoteTypedInput,
  NoteUnseenTurn,
} from "./noteAsk";
import type {
  NoteConversationSummary,
  NoteRequestStart,
  RestoreDiscardedResult,
  RunningChecks,
} from "./noteCheckEvents";
import type { AgentRequest, AiOutput, NoteDraftSnapshot, NoteModels } from "./noteTurns";
import type { CanvasCitationPlace } from "./references";

export interface AgentsCoreApi {
  /**
   * Pairs an agent and sets IncarnaMind up in it, as `connectAgent` does,
   * once the User has confirmed: opens its app to finish, writes its settings
   * file, or gives what to paste. A setup that fails leaves no pairing.
   * An app already connected is not paired again (Other agent aside): its
   * pairing is set up once more, under its name, reading and writing what
   * the User chose now; a failure then leaves it connected.
   */
  setUpAgent(input: SetUpAgentInput): Promise<SetUpAgent>;
  /** Takes a setup just made back: its settings file as it was, and the pairing gone. */
  undoAgentSetup(pairingId: string): Promise<void>;
  /** A paired agent's settings to paste again, e.g. into a second copy of it. */
  copyAgentSetup(pairingId: string): Promise<Extract<AgentSetupResult, { kind: "copy" }>>;
  /**
   * Makes the install file of a pairing in `AgentSettings.awaitingInstall` anew and opens it in
   * its app, for when the file is gone or the app's install window is stale (#3523). Does nothing
   * for a pairing that isn't in it: its agent is connected, or has been used.
   */
  openAgentInstallAgain(pairingId: string): Promise<void>;
  /** The agents the User can ask about this Note now, or about none (null): the one connected or used last first (#3373). */
  listAgentsToAsk(mindId: string | null, documentId?: string): Promise<AgentPairing[]>;
  /**
   * The command-line AIs that can run in this Note's conversation inside IncarnaMind (or in any
   * Note when `mindId` is null), ordered the same way as `askInNote` (switched-on programs first,
   * unticked programs excluded).
   */
  listNoteAgents(mindId: string | null): Promise<AgentPairing[]>;
  /**
   * Ask your AI (#3373): one line in the interface language, in the User's words, for them to send
   * in their own AI. Its app opens with the line typed where it documents a link for that;
   * otherwise the line comes back to copy. Nothing is sent. What the line doesn't say waits in
   * IncarnaMind for that agent's `read_request` (#3419).
   */
  askAgent(input: AskAgentInput): Promise<AskAgentResult>;
  /**
   * Brings the agent's app to the front, starting no chat, for the chat the User has open (#3588),
   * where its documentation gives a link for that. Called once the line is copied: the app can take
   * the focus a copy needs. False where it gives none, or no app took the link.
   */
  frontAgent(pairingId: string): Promise<boolean>;
  /**
   * Checks the Note on the User's own command-line AI, in the background, with nothing opened in
   * its app (ADR-0032): on `pairingId`, or on the first agent the User can ask that can run it.
   * Asks once for the consent of a connection made before this existed.
   */
  checkWithOwnAi(mindId: string, pairingId?: string): Promise<OwnAiCheckStart>;
  /** Stops the check running on the User's own AI for the Note, if one is: nothing of it lands. */
  stopOwnAiCheck(mindId: string): Promise<void>;
  /** Lists built-in and own-AI checks running right now so every window shows them with Stop (#3937). */
  listRunningChecks(): Promise<RunningChecks>;
  /**
   * Checks a landed Note-input reply on the User's own command-line AI, in the background, using
   * the same sentence check a Note runs (ADR-0032, #3889).
   */
  checkReplyWithOwnAi(turnId: string, pairingId?: string): Promise<OwnAiCheckStart>;
  /** Stops the check running on the User's own AI for the reply turn, if one is. */
  stopReplyCheck(turnId: string): Promise<void>;
  /**
   * Sends a request typed at a Note's foot to the User's own command-line AI, in the background, in
   * the Note's one conversation (ADR-0034): on `pairingId`, or the first agent that can run it.
   * Asks once for the consent to send it. Its progress and end are told by "agents.noteTurn".
   * While a request of the Note's runs, this one is held, about the whole Note, and sent as a
   * request of its own once that reply ends, each held in the order sent (#3765).
   */
  askInNote(input: NoteRequestInput): Promise<NoteRequestStart>;
  /**
   * The User has started typing a request in a Note's box. The program the Send would use is
   * checked now, as the Send's preflight checks it, and with conversation files on and a program
   * that may read this Note's Documents, their files are laid out, so the Send waits for neither.
   * It sends nothing, and a failed check shows nothing until the Send (#4392).
   */
  typedInNote(input: NoteTypedInput): Promise<void>;
  /**
   * Stops the request running in the conversation, if one is: what it applied stays, with its
   * Undo, and the oldest message held for it is sent at once (#3765).
   */
  stopInNote(conversationId: string): Promise<void>;
  /**
   * Removes a request of the conversation that was never sent, or a message held for it, which
   * then is never sent (#3765); any other stays.
   */
  discardInNote(conversationId: string, turnId: string): Promise<boolean>;
  /**
   * Brings back a discarded "Not sent" message in its original place, for Undo (#3815).
   * Says whether it was restored, was already back, or can't be brought back because the
   * conversation or turn is gone.
   */
  restoreDiscardedInNote(
    conversationId: string,
    turnId: string,
    restore: NoteTurnRestoreInput | string,
  ): Promise<RestoreDiscardedResult>;
  /**
   * Sends a message held for the conversation at once (#3765): into the request running, whose AI
   * takes it at its next step, or as a request of its own when none runs. Any other does nothing.
   * Refused while its editor is open in a window.
   */
  sendNowInNote(conversationId: string, turnId: string): Promise<void>;
  /**
   * Opens or closes a held message's editor in a window (#3765). Whether the message was still
   * held: if not, it has gone, the editor isn't opened and its words aren't kept. An editor left
   * open in a window that closes, crashes or loads again is closed as by Cancel.
   */
  editHeldInNote(input: NoteHeldEditInput): Promise<boolean>;
  /**
   * Answers what the User's own AI asks in the conversation (#3653), with one of the answers the
   * question offers. One no longer waiting, or an answer it doesn't offer, does nothing.
   */
  answerInNote(conversationId: string, questionId: string, answer: NoteAnswer): Promise<void>;
  /**
   * The request running in the conversation as it is now, as "agents.noteTurn" last told it, for a
   * window opened while it runs (#3653); null when none runs. Looking starts nothing.
   */
  noteTurnNow(conversationId: string): Promise<NoteTurnEvent | null>;
  /** Every request running in any own-AI conversation now, for a window opening mid-run (#3731). */
  noteRunningTurns(): Promise<NoteTurnEvent[]>;
  /** Finished own-AI turns the User has not yet seen, newest per Note. */
  noteUnseenTurns(): Promise<NoteUnseenTurn[]>;
  /** Marks finished own-AI turns seen by Note id, conversation id or turn id. */
  markNoteTurnsSeen(target: {
    mindId?: string;
    turnId?: string;
    conversationId?: string;
  }): Promise<void>;
  /** Every live streamed Note draft active right now, for a window or Note opened mid-write (#4046). */
  noteDrafts(): Promise<NoteDraftSnapshot[]>;
  /** The conversation's turns with the User's own AI, as IncarnaMind keeps them, oldest first. */
  noteConversation(conversationId: string): Promise<NoteTurn[]>;
  /** All turns asked from `mindId` across live conversations, oldest first (#3731). */
  noteTurnsForMind(mindId: string): Promise<NoteTurn[]>;
  /** Every live conversation with the User's own AI that has at least one turn, newest first (#3731). */
  noteConversations(): Promise<NoteConversationSummary[]>;
  /** The newest live conversation that touched `mindId` (for `pairingId` when given), or null (#3731). */
  latestNoteConversation(mindId: string, pairingId?: string): Promise<string | null>;
  /** Last active Note conversation per connected AI pairing on this device (#1741). */
  noteActiveConversations(): Promise<Record<string, string | null>>;
  /** Records the active Note conversation for `pairingId` (`null` for New conversation) (#1741). */
  selectNoteConversation(pairingId: string, conversationId: string | null): Promise<void>;
  /** Sets the conversation's user-chosen name; a blank string changes nothing (#3731). */
  renameNoteConversation(conversationId: string, title: string): Promise<void>;
  /** Permanently deletes a conversation from IncarnaMind and purges the agent's transcript (#3731). */
  deleteNoteConversation(conversationId: string): Promise<void>;
  /**
   * The models the User's own command-line AI offers for a request from this Note (#3677, #3731,
   * #4442), and the model and mode of `conversationId` (or the connection's last saved list/choice
   * before any run in this start). Passing `pairingId` selects that connection for a blank Note.
   */
  noteModels(
    mindId: string,
    conversationId?: string | null,
    pairingId?: string | null,
  ): Promise<NoteModels>;
  /**
   * Chooses the model for this conversation or blank Note, scoped to its current pairing; null
   * clears the override back to the program's default. Kept across restarts per connection (#4442).
   */
  chooseNoteModel(
    mindId: string,
    conversationId: string | null,
    model: string | null,
    pairingId?: string | null,
  ): Promise<void>;
  /**
   * Chooses the AI's permission mode for the conversation by the input (#3765, #3731, #4442): for
   * this conversation (and kept per connection across restarts), taken by a request running now
   * from its next step where the AI can; null goes back to the User's own settings for the AI.
   * Writes nothing to the AI's own settings.
   */
  chooseNoteMode(
    mindId: string,
    conversationId: string | null,
    mode: NoteMode | null,
    pairingId?: string | null,
  ): Promise<void>;
  /**
   * The command-line AIs a request at a Note's foot can run on here, by their pairing's client: each
   * one's command is on this computer's path (ADR-0034). Looking starts nothing.
   */
  ownAiRunsHere(): Promise<NoteConversationClientId[]>;
  /**
   * The file an outside agent handed over that this Note checks, with its versions (#3412); null
   * for a Note that checks none.
   */
  handedFileOf(mindId: string): Promise<HandedFileOfMind | null>;
  /**
   * Reads a file an agent handed over again, where the agent keeps it (#5002): when it holds
   * something else now, that is its next version. `onDisk` is the hash of what is there, null when
   * the file is gone, may not be read or isn't an agent's. `replacedEdit` is the number of the
   * User's own version, edited here, that a version from outside stands over now, until
   * `seenReplacedEdit`; null for none. Never rejects for the file.
   */
  readHandedFile(
    documentId: string,
  ): Promise<{ onDisk: string | null; replacedEdit: number | null }>;
  /** The User has seen that their edit of a handed-over file was replaced: it isn't said again. */
  seenReplacedEdit(documentId: string): Promise<void>;
  /**
   * Saves a version of a file an agent handed over as a file of the User's (#5002), byte for byte:
   * the one with this number or hash, or, given null, the one its Document holds once it is read
   * again.
   */
  saveHandedFileCopy(input: {
    documentId: string;
    version: { number: number } | { contentHash: string } | null;
  }): Promise<SavedFile>;
  /**
   * Makes one gesture's edits on a deck the User edits by hand and writes it (#149): a new version
   * of a deck IncarnaMind keeps, or the User's own file itself, the file as it stood kept first.
   * `shown` is the content hash of the version the viewer shows; the first gesture of a sitting
   * applies nothing to another. Throws when the file changed under the sitting. `viewer`: the
   * window's own name for itself, new with each load; a gesture from the viewer that began the
   * sitting joins it though made on the version it began from (its window closing before the
   * first write came back).
   */
  editDeck(input: {
    documentId: string;
    sittingId: string | null;
    shown: string;
    edits: ShapeEdit[];
    viewer?: string;
    /**
     * The bytes the viewer already showed, supplied only when a sitting's first edit finds the
     * file gone, evicted to a cloud placeholder or locked for reading on disk; verified against `shown`.
     */
    shownBytes?: Uint8Array;
  }): Promise<DeckEdit>;
  /** Takes back a deck's newest step done by hand, writing the deck as it was before it (#149). */
  undoDeckEdit(sittingId: string, stepId: string): Promise<DeckEdit>;
  /** Does again the step of a deck that was taken back last (#149). */
  redoDeckEdit(sittingId: string, stepId: string): Promise<DeckEdit>;
  /** Saves the edit a deck's file couldn't take as a copy beside it, where the sitting goes on (#149). */
  saveDeckCopy(sittingId: string): Promise<DeckEdit>;
  /** The deck's viewer closed: its next hand edit begins another sitting (#149). */
  closeDeckSitting(sittingId: string): Promise<void>;
  /** Writes the change that waits for its file again, as the file may take it now (#149). */
  retryDeckEdit(sittingId: string): Promise<DeckEdit>;
  /**
   * Why a deck is never edited by hand, if it isn't (#149): signed, marked as final, protected by a
   * password to modify, or stored so it can't be written back whole. The viewer says so once.
   */
  deckRefusal(
    documentId: string,
  ): Promise<"signed" | "final" | "protected" | "unrewritable" | null>;
  /** The hand edit of this deck that waits to be saved, if one does: a viewer opened again shows it (#149). */
  deckChangeWaiting(documentId: string): Promise<DeckUnwritable | null>;
  /** What a deck of the User's own can be put back to: before its latest sitting, and as it first was (#149). */
  keptDeckStates(documentId: string): Promise<KeptDeckStates>;
  /**
   * Puts a deck of the User's own back as it stood then, keeping it as it is now first, so this
   * can be undone (#149). `shown`: the content hash of the version the viewer shows.
   */
  restoreKeptDeck(input: {
    documentId: string;
    keptId: string;
    shown: string;
  }): Promise<DeckRestored>;
  /** AI Proposals waiting for the User's confirmation on a deck (#149 part 2). */
  deckProposals(documentId: string): Promise<DeckProposal[]>;
  /** Unwritten patched deck bytes for live Before/After preview of a waiting Proposal (#149 part 2). */
  deckProposalPreview(
    proposalId: string,
    options?: { fit?: DeckProposalFitChoice },
  ): Promise<Uint8Array>;
  /** Accepts an AI deck Proposal, preserving hand edits on other shapes and keeping the original before writing (#149 part 2). */
  acceptDeckProposal(
    proposalId: string,
    options?: { fit?: DeckProposalFitChoice },
  ): Promise<DeckProposalAccepted>;
  /** Dismisses an AI deck Proposal without changing the deck (#149 part 2). */
  rejectDeckProposal(proposalId: string): Promise<boolean>;
  /** Undoes an accepted AI deck Proposal (#149 part 2). */
  undoDeckProposal(undoId: string): Promise<DeckProposalUndone>;
  /** The live Canvases (#3406), newest first. */
  listCanvases(): Promise<Canvas[]>;
  /**
   * Where to draw a live Canvas's version (#3406), its newest without `version`: an address minted
   * for this showing alone. NotFoundError for one deleted or unknown.
   */
  showCanvas(canvasId: string, version?: number): Promise<CanvasFrame>;
  /** A live Canvas's versions, newest first, each with who published it and when (#3406). */
  listCanvasVersions(canvasId: string): Promise<CanvasVersionInfo[]>;
  /**
   * Brings an earlier version of a Canvas back as its newest (#3406), a version of its own: none is
   * lost. The User can't change a Canvas otherwise.
   */
  restoreCanvasVersion(canvasId: string, version: number): Promise<Canvas>;
  /**
   * The Citation a marker opens in the Canvas drawn at `frameUrl` (#3406), by its token, among that
   * version's own Citations alone, checked now; null for a token it doesn't cite.
   */
  canvasCitation(frameUrl: string, token: string): Promise<CanvasCitationPlace | null>;
  /**
   * Moves a Canvas to Recently deleted (#3406), where it waits as a Note does; its tabs close in
   * every window. NotFoundError for one deleted or unknown.
   */
  deleteCanvas(canvasId: string): Promise<void>;
  /**
   * Exports a Canvas version (its newest without `version`) as one self-contained `.html` file in
   * the Output location, with companion files inlined, Citations linked to a Sources list, and no
   * network policy.
   */
  saveCanvasHtmlExport(canvasId: string, version?: number): Promise<SavedCanvasExport>;
  /** The requests made of the User's own AI about this Note, the newest first (#3419). */
  listAgentRequests(mindId: string): Promise<AgentRequest[]>;
  /** Everything the User's AI made or changed locally: one item per Note, Canvas, Word file or handed file, with versions. */
  listAiOutputs(): Promise<AiOutput[]>;
  /** Read-only Yjs snapshot stored for a Note version (`AiOutputVersion.id`), or null when none was stored. */
  readAiOutputNoteSnapshot(versionId: string): Promise<Uint8Array | null>;
}

export const agentsCoreApiMethods: Record<keyof AgentsCoreApi, true> = {
  setUpAgent: true,
  undoAgentSetup: true,
  copyAgentSetup: true,
  openAgentInstallAgain: true,
  listAgentsToAsk: true,
  listNoteAgents: true,
  askAgent: true,
  frontAgent: true,
  checkWithOwnAi: true,
  stopOwnAiCheck: true,
  listRunningChecks: true,
  checkReplyWithOwnAi: true,
  stopReplyCheck: true,
  askInNote: true,
  typedInNote: true,
  stopInNote: true,
  discardInNote: true,
  restoreDiscardedInNote: true,
  sendNowInNote: true,
  editHeldInNote: true,
  answerInNote: true,
  noteTurnNow: true,
  noteRunningTurns: true,
  noteUnseenTurns: true,
  markNoteTurnsSeen: true,
  noteDrafts: true,
  noteConversation: true,
  noteTurnsForMind: true,
  noteConversations: true,
  latestNoteConversation: true,
  noteActiveConversations: true,
  selectNoteConversation: true,
  renameNoteConversation: true,
  deleteNoteConversation: true,
  noteModels: true,
  chooseNoteModel: true,
  chooseNoteMode: true,
  ownAiRunsHere: true,
  handedFileOf: true,
  readHandedFile: true,
  seenReplacedEdit: true,
  saveHandedFileCopy: true,
  editDeck: true,
  undoDeckEdit: true,
  redoDeckEdit: true,
  saveDeckCopy: true,
  closeDeckSitting: true,
  retryDeckEdit: true,
  deckRefusal: true,
  deckChangeWaiting: true,
  keptDeckStates: true,
  restoreKeptDeck: true,
  deckProposals: true,
  deckProposalPreview: true,
  acceptDeckProposal: true,
  rejectDeckProposal: true,
  undoDeckProposal: true,
  listCanvases: true,
  showCanvas: true,
  listCanvasVersions: true,
  restoreCanvasVersion: true,
  canvasCitation: true,
  deleteCanvas: true,
  saveCanvasHtmlExport: true,
  listAgentRequests: true,
  listAiOutputs: true,
  readAiOutputNoteSnapshot: true,
};
