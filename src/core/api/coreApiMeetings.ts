import type { AgentSettings } from "../agents/agentSettingsTypes";
import type { CustomAcpSetResult } from "../agents/customAcpTypes";
import type {
  AgentClient,
  AgentClientId,
  AgentDisconnected,
  AgentLaunch,
  AgentPairing,
  AgentSetupPreview,
  AgentSetupResult,
  ClaudeCodeInstallAvailability,
  ClaudeCodeInstallState,
  ConnectAgentInput,
  ConnectedAgent,
  UpdateAgentInput,
} from "./agents";
import type { AddedToNote, ConversationAskResult, TextRange } from "./conversations";
import type {
  AddQuickNoteInput,
  Meeting,
  MeetingAudioStretch,
  MeetingSpeakerReviewQuote,
  MeetingSpeakerReviewResult,
  ReadSharedScreenInput,
  SetMeetingMicrophoneInput,
  ShareableWindow,
  SharedScreenFrame,
  TranscriptionModelStatus,
} from "./meetingCapture";
import type {
  AskMeetingHelpInput,
  AskMeetingQuestionInput,
  AudioSource,
  MeetingSummaryCandidate,
  MeetingSummaryContent,
  MeetingSummaryItem,
  MeetingSummarySource,
  SetMeetingTemplateInput,
} from "./meetings";
import type { AgentActivity } from "./noteTurns";
import type {
  CloudTranscriptionRoute,
  MeetingOffers,
  OpenAtLogin,
  SetTranscriptionKeyInput,
  TranscriptionServices,
} from "./settings";

export interface MeetingsCoreApi {
  pauseMeeting(meetingId: string): Promise<Meeting>;
  /**
   * Records again after a pause, the User's or one IncarnaMind closing made, or after Stop
   * (#3762): the same Note and Transcript, its time going on from where it stopped, and Stop ends
   * it again. A call's notes written at Stop stay until the next Stop writes them anew, which
   * Undo takes back. InvalidInputError for a voice memo after Stop (`error.meeting.resumeMemo`),
   * when recording on would lose lines its Transcript holds
   * (`error.meeting.resumeTranscriptUnreadable`), and when its Transcript is saved outside the
   * data folder, where new lines can't reach it (`error.meeting.resumeTranscriptElsewhere`).
   */
  resumeMeeting(meetingId: string): Promise<Meeting>;
  /** Ends the recording. Its audio is kept for at most a day. */
  stopMeeting(meetingId: string): Promise<Meeting>;
  /** Deletes the Meeting's audio on this computer now; a recording goes on keeping what comes next. */
  deleteMeetingAudio(meetingId: string): Promise<Meeting>;
  /**
   * Keep audio (#687): keeps a Meeting's audio until the User deletes it, or with `kept` false
   * lets it go a day after its last stretch again, as its Undo does; past that, at the next
   * sweep. InvalidInputError with no audio to keep.
   */
  keepMeetingAudio(input: { meetingId: string; kept: boolean }): Promise<Meeting>;
  /**
   * Up to 30 seconds of a stopped Meeting's audio, from `fromMs` (#138). NotFoundError once its
   * audio is deleted or its files are gone, and while it records.
   */
  readMeetingAudio(input: {
    meetingId: string;
    /** Play the track that the speaker review checked. */
    source?: AudioSource;
    fromMs: number;
    toMs: number;
  }): Promise<MeetingAudioStretch>;
  getMeetingSpeakerReview(meetingId: string): Promise<MeetingSpeakerReviewQuote>;
  reviewMeetingSpeakers(input: {
    meetingId: string;
    confirmed: true;
    onDevice?: true;
    selfMatch?: { label: string; revision: string };
    /** View a previous review without authorizing another upload. */
    reuseOnly?: true;
  }): Promise<MeetingSpeakerReviewResult>;
  cancelMeetingSpeakerReview(meetingId: string): Promise<void>;
  /** The cloud services that can transcribe meeting audio (#141), and whether each has a key. */
  listTranscriptionServices(): Promise<TranscriptionServices>;
  /**
   * Keeps a transcription service's own key (Soniox, Deepgram, AssemblyAI, ElevenLabs,
   * Speechmatics, Gladia), in the keychain, once the service accepts it, with Deepgram's server
   * where it is another. Throws `InvalidInputError` when it refuses the key or the server's
   * address isn't one.
   */
  setTranscriptionKey(input: SetTranscriptionKeyInput): Promise<TranscriptionServices>;
  /** Forgets a transcription service's own key; meeting audio is then transcribed on this computer. */
  removeTranscriptionKey(route: CloudTranscriptionRoute): Promise<TranscriptionServices>;
  /**
   * The User allows the chosen route, already sent meeting audio, the meeting's words to know too
   * (#1031): the consent for the words alone, with the route and its settings as they were.
   */
  allowTranscriptionWords(): Promise<TranscriptionServices>;
  /**
   * Whether this computer keeps up with live speech, as the last Meeting transcribed here
   * measured it; null before one has been. The speed probe (#462) will measure it sooner.
   */
  getTranscriptionSpeed(): Promise<{ keepsUp: boolean | null }>;
  /**
   * The speech-to-text model on this computer and its download, or null where this copy can't
   * transcribe.
   */
  getTranscriptionModel(): Promise<TranscriptionModelStatus | null>;
  /** Starts or retries downloading the on-device speech model. Progress comes through its status event. */
  downloadTranscriptionModel(): Promise<void>;
  /**
   * Tries the Meeting's Transcript again after a problem (`MeetingTranscript.problem`):
   * downloads or starts the speech-to-text model, or saves the WebVTT file again.
   */
  retryTranscript(meetingId: string): Promise<Meeting>;
  /**
   * Fills the Meeting's notes in from its Transcript again (#142), after a problem or an Undo:
   * on Try again. The model is the Answers one the User chose; nothing asks first.
   */
  fillMeetingNotes(meetingId: string): Promise<Meeting>;
  stopMeetingNotes(meetingId: string): Promise<Meeting>;
  retryMeetingSummary(meetingId: string): Promise<Meeting>;
  /** Whether the selected AI route can start a new quote review for this saved Meeting. */
  canReviewMeetingSummaryCandidates(meetingId: string): Promise<boolean>;
  reviewMeetingSummaryCandidates(meetingId: string): Promise<MeetingSummaryCandidate[]>;
  getMeetingSummaryCandidates(meetingId: string): Promise<MeetingSummaryCandidate[]>;
  addMeetingTranscriptAction(
    meetingId: string,
    documentId: string,
    source: MeetingSummarySource,
    excerpt?: TextRange,
  ): Promise<{ itemId: number; added: boolean }>;
  undoAddMeetingTranscriptAction(meetingId: string, itemId: number): Promise<void>;
  undoAddMeetingSummaryCandidate(meetingId: string, candidateId: number): Promise<Meeting>;
  addMeetingSummaryCandidate(meetingId: string, candidateId: number): Promise<Meeting>;
  getMeetingSummaryItemSources(
    meetingId: string,
    itemId: number,
  ): Promise<{
    documentId: string;
    sources: (MeetingSummarySource & {
      excerpt?: TextRange & { cueHash: string };
      part?: true;
      parentCue?: { startMs: number; endMs: number };
    })[];
  } | null>;
  updateMeetingSummaryContent(
    meetingId: string,
    expected: MeetingSummaryContent | null,
    content: MeetingSummaryContent,
  ): Promise<Meeting>;
  correctMeetingSummaryItem(
    meetingId: string,
    expected: MeetingSummaryItem,
    replacement: Pick<MeetingSummaryItem, "kind" | "status" | "text"> & { restoreGenerated?: true },
  ): Promise<Meeting>;
  /** Takes back what filling in added, leaving the notes as the User left them (#142). */
  undoMeetingFill(meetingId: string): Promise<Meeting>;
  /**
   * The editor showing the Note took the fill back with its own Undo (`undone`), or put it back
   * with its Redo: the fill's state follows, and nothing in the Note is changed (#2527).
   */
  followMeetingFillUndo(input: { meetingId: string; undone: boolean }): Promise<Meeting>;
  /** Opens the system's settings where the User allows IncarnaMind to record this source. */
  openAudioSettings(source: AudioSource): Promise<void>;
  /**
   * The windows a recording Meeting can read (ADR-0031), for IncarnaMind's
   * picker. On macOS the first call asks for the Screen Recording permission;
   * null when it isn't given, which the Meeting's screen line then says.
   */
  listShareableWindows(meetingId: string): Promise<ShareableWindow[] | null>;
  /** Reads one window of a recording Meeting, each time what it shows changes. */
  readSharedScreen(input: ReadSharedScreenInput): Promise<Meeting>;
  /** Not this time: the meeting bar stops asking, and offers "Read the shared screen…" instead. */
  declineSharedScreen(meetingId: string): Promise<Meeting>;
  /** Stops reading the shared screen. What was read stays until the Meeting stops. */
  stopSharedScreen(meetingId: string): Promise<Meeting>;
  /**
   * A screen read during a Meeting that is still recording or paused, with
   * the quote between `from` and `to` in its text; null once it was deleted.
   */
  getSharedScreen(input: {
    screen: string;
    from: number;
    to: number;
  }): Promise<SharedScreenFrame | null>;
  /**
   * One-click help during the call: asks the button's Question in a conversation, from
   * the Meeting's Mind, while it records or is paused; its Answer is one or two options to
   * say, read from the live transcript and from what the Mind's Folder says about its newest
   * lines. The Meeting's `help` names it. As `askInConversation` otherwise.
   */
  askMeetingHelp(input: AskMeetingHelpInput): Promise<ConversationAskResult>;
  /**
   * A question about the call, typed in the call-help panel's field (#2925): asked where the
   * Meeting's help went last, from its Mind, while it records or is paused, after that
   * conversation's earlier turns. Its Answer keeps the call's short form unless the question asks
   * for more, and reads what a button's does: the live transcript, the Mind, and what its Folder's
   * Documents say about the question, found ahead. The Meeting's `help` names it.
   * InvalidInputError for a blank question or a Meeting not live. As `askInConversation` otherwise.
   */
  askMeetingQuestion(input: AskMeetingQuestionInput): Promise<ConversationAskResult>;
  /** Sets the kind of meeting a live Meeting's help buttons are for: its template adds two or three. */
  setMeetingTemplate(input: SetMeetingTemplateInput): Promise<Meeting>;
  /** Chooses the Skill for a Meeting's write-up. Choosing null uses the default sections. */
  setMeetingWriteupTemplate(meetingId: string, templateId: string | null): Promise<Meeting>;
  /**
   * Pauses the microphone of a Meeting that records or is paused, or resumes it. Paused, nothing
   * from the microphone is saved, transcribed or sent to a transcription service, and the Transcript
   * marks the stretch; the computer's sound goes on. Every Meeting starts with its microphone on.
   */
  setMeetingMicrophone(input: SetMeetingMicrophoneInput): Promise<Meeting>;
  /**
   * A quick note from the call-help panel (#2925), while the Meeting records or is paused: each
   * line a paragraph of the User's own text at the end of its Note, after the last line that holds
   * anything, the first with `atMs` as its time, capped at the Meeting's time now. It reaches an
   * open copy of the Note as the core's change, not as a step of that editor's Undo:
   * `undoAddToNote` takes it back. InvalidInputError for no text or a Meeting not live.
   */
  addQuickNote(input: AddQuickNoteInput): Promise<AddedToNote>;
  /**
   * Keeps the line typed in the call-help panel's field but not sent (#2925), in memory only: a
   * line that is blank, a "/" search, or for a Meeting not live is forgotten instead. Stopping the
   * Meeting, a call's end and quitting add it as a quick note first, and `addQuickNoteDraft` does
   * when the panel closes. `addQuickNote` forgets it.
   */
  setQuickNoteDraft(input: AddQuickNoteInput): Promise<void>;
  /**
   * Adds the Meeting's kept unsent line as a quick note (`setQuickNoteDraft`); null with none. A
   * Note that refuses it leaves it kept.
   */
  addQuickNoteDraft(meetingId: string): Promise<AddedToNote | null>;
  /** The live Meeting's kept unsent line, for a panel that opens again to show it; null with none. */
  getQuickNoteDraft(meetingId: string): Promise<{ text: string; atMs: number | null } | null>;
  /** The offer to take notes in a calendar meeting or call, and a call's end waiting to stop its Meeting (#208). */
  getMeetingOffers(): Promise<MeetingOffers>;
  /**
   * Take notes opens the event’s Note (a new Note for an ad-hoc call) and starts recording.
   * For a calendar meeting it also opens the invite’s link, if present. Rejects stale offers.
   */
  takeMeetingOffer(offerId: string): Promise<Meeting>;
  /** Not now, or with `always` "Don't ask for {app}": the offer goes, and nothing is recorded. */
  declineMeetingOffer(input: { offerId: string; always: boolean }): Promise<void>;
  /** Keep recording: the Meeting whose call app let go of the microphone doesn't stop. */
  keepRecordingAfterCall(meetingId: string): Promise<void>;
  /** Whether IncarnaMind opens at login on this computer (#189). */
  getOpenAtLogin(): Promise<OpenAtLogin>;
  /** Registers IncarnaMind to open at login, or stops it, through the system. */
  setOpenAtLogin(on: boolean): Promise<OpenAtLogin>;
  /** Opens the system's settings where opening at login waits for the User's approval (macOS). */
  openLoginItemSettings(): Promise<void>;
  /** Outside agents (#351, experimental): the setting, what pauses them, and every pairing. */
  getAgents(): Promise<AgentSettings>;
  /** Turns connecting agents on or off on this device. Off, nothing listens and every call is refused. */
  setAgentsEnabled(enabled: boolean): Promise<AgentSettings>;
  /**
   * Ticks or unticks a found command-line AI program for Note conversations without writing its
   * settings file or installing a Skill. Ticking records its consent and creates its pairing inside
   * IncarnaMind; unticking takes that consent away without touching any optional external setup.
   */
  setOwnAiProgram(client: AgentClientId, enabled: boolean): Promise<AgentSettings>;
  /** Probes and saves (or clears when null/blank) the command for "Another program…" (#4049). */
  setCustomAcpCommand(command: string | null): Promise<CustomAcpSetResult>;
  /**
   * Pairs a new agent, and records the User's consent to its data flow: call
   * it only once the User has confirmed what the agent will be able to read
   * and where that goes. Returns how the agent starts IncarnaMind's server.
   */
  connectAgent(input: ConnectAgentInput): Promise<ConnectedAgent>;
  /** Renames a pairing, or changes the Folders it may read; calls already made keep their activity. */
  updateAgent(pairingId: string, input: UpdateAgentInput): Promise<AgentPairing>;
  /**
   * Unpairs an agent: its token stops working at once, its connections close and its consent goes.
   * Its Skill goes too, whichever release wrote it, unless the User changed it (#3430). Its Activity
   * and requests are marked deleted and removed `RECENTLY_DELETED_DAYS` after, at start-up.
   */
  disconnectAgent(pairingId: string): Promise<AgentDisconnected>;
  /**
   * Replaces the Skill file of this agent that the User changed, with the current text: the Skill
   * is out of date (`AgentSettings.skillsOutOfDate`) and the User confirmed their changes go (#3430).
   */
  replaceAgentSkill(pairingId: string): Promise<void>;
  /**
   * Whether the entry IncarnaMind wrote in this agent's settings starts a program that is no longer
   * there (an AppImage's from an earlier start, an app moved since), so the agent can't reach
   * IncarnaMind until it is repaired (#3644).
   */
  agentNeedsRepair(pairingId: string): Promise<boolean>;
  /** Writes this agent's entry in its settings again, with IncarnaMind as it is now: the User's Repair (#3644). */
  repairAgent(pairingId: string): Promise<AgentSetupResult>;
  /** How a paired agent starts IncarnaMind's server, again: e.g. to set it up in that agent once more. */
  getAgentLaunch(pairingId: string): Promise<AgentLaunch>;
  /** The calls a paired agent made, newest first: the most recent 500. */
  listAgentActivity(pairingId: string): Promise<AgentActivity[]>;
  /** The agents IncarnaMind can be set up in, those on this computer first. */
  listAgentClients(options?: { refresh?: boolean }): Promise<AgentClient[]>;
  /** Whether one-press Claude Code installation is offered on this computer (#3638). */
  getClaudeCodeInstallAvailability(): Promise<ClaudeCodeInstallAvailability>;
  /** Current state of the one-press Claude Code installation and browser sign-in flow (#3638). */
  getClaudeCodeInstallState(): Promise<ClaudeCodeInstallState>;
  /**
   * Downloads and runs Anthropic's official Claude Code installer on explicit User press (#3638).
   * Records consent for the download through `consent.ts` (ADR-0022). Leaves an already-installed
   * `claude` untouched and hands off to Anthropic's sign-in when needed.
   */
  installClaudeCode(options?: { update?: boolean }): Promise<ClaudeCodeInstallState>;
  /** Opens Anthropic's own browser sign-in again (`claude auth login`) without seeing credentials. */
  openClaudeCodeSignIn(): Promise<ClaudeCodeInstallState>;
  /** Checks whether Claude Code sign-in has completed (`claude auth status --json`). */
  checkClaudeCodeAuth(): Promise<ClaudeCodeInstallState>;
  /** Cancels an active installation or browser sign-in wait and cleans up partial downloads. */
  cancelClaudeCodeInstall(): Promise<ClaudeCodeInstallState>;
  /** Resets a finished or failed installation state back to idle. */
  resetClaudeCodeInstall(): Promise<ClaudeCodeInstallState>;
  /** What setting up an agent will change in its settings file; null for one that has none. */
  previewAgentSetup(client: AgentClientId): Promise<AgentSetupPreview | null>;
}

export const meetingsCoreApiMethods: Record<keyof MeetingsCoreApi, true> = {
  pauseMeeting: true,
  resumeMeeting: true,
  stopMeeting: true,
  deleteMeetingAudio: true,
  keepMeetingAudio: true,
  readMeetingAudio: true,
  getMeetingSpeakerReview: true,
  reviewMeetingSpeakers: true,
  cancelMeetingSpeakerReview: true,
  listTranscriptionServices: true,
  setTranscriptionKey: true,
  removeTranscriptionKey: true,
  allowTranscriptionWords: true,
  getTranscriptionSpeed: true,
  getTranscriptionModel: true,
  downloadTranscriptionModel: true,
  retryTranscript: true,
  fillMeetingNotes: true,
  stopMeetingNotes: true,
  retryMeetingSummary: true,
  canReviewMeetingSummaryCandidates: true,
  reviewMeetingSummaryCandidates: true,
  getMeetingSummaryCandidates: true,
  addMeetingTranscriptAction: true,
  undoAddMeetingTranscriptAction: true,
  undoAddMeetingSummaryCandidate: true,
  addMeetingSummaryCandidate: true,
  getMeetingSummaryItemSources: true,
  updateMeetingSummaryContent: true,
  correctMeetingSummaryItem: true,
  undoMeetingFill: true,
  followMeetingFillUndo: true,
  openAudioSettings: true,
  listShareableWindows: true,
  readSharedScreen: true,
  declineSharedScreen: true,
  stopSharedScreen: true,
  getSharedScreen: true,
  askMeetingHelp: true,
  askMeetingQuestion: true,
  setMeetingTemplate: true,
  setMeetingWriteupTemplate: true,
  setMeetingMicrophone: true,
  addQuickNote: true,
  setQuickNoteDraft: true,
  addQuickNoteDraft: true,
  getQuickNoteDraft: true,
  getMeetingOffers: true,
  takeMeetingOffer: true,
  declineMeetingOffer: true,
  keepRecordingAfterCall: true,
  getOpenAtLogin: true,
  setOpenAtLogin: true,
  openLoginItemSettings: true,
  getAgents: true,
  setAgentsEnabled: true,
  setOwnAiProgram: true,
  setCustomAcpCommand: true,
  connectAgent: true,
  updateAgent: true,
  disconnectAgent: true,
  replaceAgentSkill: true,
  agentNeedsRepair: true,
  repairAgent: true,
  getAgentLaunch: true,
  listAgentActivity: true,
  listAgentClients: true,
  getClaudeCodeInstallAvailability: true,
  getClaudeCodeInstallState: true,
  installClaudeCode: true,
  openClaudeCodeSignIn: true,
  checkClaudeCodeAuth: true,
  cancelClaudeCodeInstall: true,
  resetClaudeCodeInstall: true,
  previewAgentSetup: true,
};
