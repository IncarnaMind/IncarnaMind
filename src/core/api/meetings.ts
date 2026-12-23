import type { NodeJSON } from "../../shared/blockJson";
import type { CallHelpKind, MeetingHelpKind, MeetingHelpTemplate } from "../../shared/meetingHelp";
import type { ChatModelChoice } from "./accounts";
import type { AnnotationColour, AnnotationSource, CitedArea } from "./citationBasics";
import type { TabCitation } from "./citationRecords";
import type { AssistantPlace, CitationLocation, OpenWhere, TabItem } from "./citations";
import type { DataFlowId } from "./consent";
import type { TextRange } from "./conversations";
import type { Citation } from "./figures";
import type { ProviderErrorKind } from "./providers";

/**
 * An annotation Search or ⌘K found: its quote or its note holds the words, as
 * a short excerpt with them marked, and where its Document has it.
 */
export interface AnnotationMatch {
  annotationId: string;
  documentId: string;
  documentName: string;
  colour: AnnotationColour;
  source: AnnotationSource;
  /** The User's note on it, when they wrote one. */
  note: string | null;
  /** What was searched: the quote, the note, or both, a line between. */
  excerpt: string;
  highlights: TextRange[];
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
  missing: boolean;
}

/** Where in its Document a Document tab was opened: a Citation's Units and quote. */
export interface DocumentPlace {
  /**
   * The first Unit to show, from 1 (ADR-0011): a PDF's page, a deck's slide,
   * otherwise the number of a section, block of rows or block of lines.
   */
  pageFrom?: number;
  /** The last Unit the quote may be in. Defaults to `pageFrom`. */
  pageTo?: number;
  /**
   * Text to highlight if it is found: in the Units from `pageFrom` to
   * `pageTo` (the viewer scrolls to it), or without them, anywhere in a
   * TXT or Markdown file.
   */
  quote?: string;
  /**
   * Every quote to highlight when several Citations of one source and place open together,
   * from the one chip they show as: `quote` among them, which the viewer goes to.
   */
  quotes?: string[];
  /** A saved web page's picture the quote was read from, numbered in the page from 1: it is outlined. */
  figure?: number;
  /** The region a figure's Citation points at (#118): the viewer outlines it on its Unit. */
  area?: CitedArea;
  /** The Citation this was opened from, if a Citation opened it. */
  citation?: TabCitation;
  /**
   * The Document as it is now, not the version its Citation quotes (#2159): "Open the
   * current version" from the cited version's view, which keeps the Citation so the
   * viewer still says the Document changed, as it did before the version was shown.
   */
  currentVersion?: true;
  /**
   * In a Word file: the paragraph or table to go to, by its place in the main document
   * part ("w:p#12", "w:tbl#3"), as a Mind imported from it records (`WordSource.n`, #736).
   */
  wordPlace?: string;
  /** A Markdown heading name to scroll to (e.g. from an Obsidian `[[Note#Heading]]` link, #576). */
  heading?: string;
  /** The original Transcript cue, or an exact displayed speaker part within it. */
  transcriptCue?: {
    startMs: number;
    endMs: number;
    part?: true;
    excerpt?: TextRange & { cueHash: string };
  };
}

/** Where the User has got to in what a file's check asks them to look at (#5037), in its card's order. */
export interface LookedPlace {
  checkId: string;
  /** Its part of the list: the contradicted come before the rest, and a workbook's formulas last. */
  rank: number;
  /** Which of the file's results it was, to go on from there once it is settled or gone. */
  at: number;
}

export interface LayoutTab {
  id: string;
  item: TabItem;
  /**
   * A preview (its title in italics): the next Document opened as a preview
   * in its group replaces it, until the User keeps it. Only Documents open as previews.
   */
  preview: boolean;
  /** Kept at the left of its group; ⌘W and a middle click leave it open. */
  pinned: boolean;
  /** A Document tab: where it was last opened with a place, if it was. */
  place: DocumentPlace | null;
  /** How many times it was opened with a place: each time, the viewer goes there again. */
  opened: number;
  /** The place of its file's check last gone to, kept with the tab. */
  looked?: LookedPlace;
}

export interface LayoutGroup {
  id: string;
  /** In order, the pinned ones first. */
  tabs: LayoutTab[];
  /** The tab it shows: null only in an empty window's one group. */
  activeTabId: string | null;
  /** Its share of the width, above 0; the groups' shares add up to 1. */
  width: number;
}

export interface WindowLayout {
  /** From left to right: one to `MAX_TAB_GROUPS`. Only a window's one group may be empty. */
  groups: LayoutGroup[];
  /** The group the User is in: shortcuts such as ⌘W act on it. */
  focusedGroupId: string;
  /** How many closed tabs ⇧⌘T can reopen, most recent first. */
  reopenable: number;
  /**
   * The conversation the assistant shows; null for a New chat. Kept so a quit and reopening, or
   * a reload of the page, shows it again (#258).
   */
  conversationId: string | null;
  /** Where the window's one assistant sits, outside the groups, and its sizes. */
  assistant: AssistantPlace;
  /** Whether this window's sidebar is hidden (#3937); falls back to device setting for "main". */
  sidebarHidden?: boolean;
  /** This window's sidebar width in CSS pixels (#3937); falls back to device setting for "main". */
  sidebarWidth?: number;
}

/** A change to a window's layout (see `CoreApi.changeLayout`). */
export type LayoutChange =
  | {
      type: "open";
      item: TabItem;
      where?: OpenWhere;
      /** A Document as a preview, replacing the group's preview if it has one. */
      preview?: boolean;
      /** A Document already open as a preview is kept, as a double-click on its tab does. */
      keep?: boolean;
      /** Its group becomes the focused one: true unless false. */
      focus?: boolean;
      /**
       * Opened behind the tab shown, which stays in front with the focus, as a middle click opens
       * a browser's tab; several in a row keep the order they were opened in.
       */
      behind?: boolean;
      /** A Document: where in it, e.g. a Citation's quote. */
      place?: DocumentPlace;
    }
  /** Shows a tab in its group, which takes the focus. */
  | { type: "show"; tabId: string }
  | { type: "close"; tabId: string }
  /** Closes the other tabs of its group, except pinned ones. */
  | { type: "closeOthers"; tabId: string }
  /** Closes the tabs after it in its group, except pinned ones. */
  | { type: "closeToTheRight"; tabId: string }
  | { type: "closeGroup"; groupId: string }
  /** Reopens the tab closed last, where it was. */
  | { type: "reopen" }
  /** Moves a tab before another one (to the end for null), in its group or another; it stops being a preview. */
  | { type: "move"; tabId: string; groupId: string; before: string | null }
  /**
   * Puts a tab in a new group to the `side` of `groupId` (its own group by
   * default): a copy of it (⌥⌘\), or the tab itself (a drag). Nothing happens
   * with `MAX_TAB_GROUPS` groups already.
   */
  | { type: "split"; tabId: string; side: "left" | "right"; copy: boolean; groupId?: string }
  /** A preview becomes a normal tab. */
  | { type: "keep"; tabId: string }
  | { type: "pin"; tabId: string; pinned: boolean }
  /** A place of the check of a tab's file was gone to. */
  | { type: "looked"; tabId: string; looked: LookedPlace }
  | { type: "focus"; groupId: string }
  /** The groups' widths, left to right, in any unit: they are made shares of 1. */
  | { type: "resize"; widths: number[] }
  /** Every group as wide as the others. */
  | { type: "equalize" }
  /** Moves, resizes, folds or unfolds the assistant: what is given changes, the rest stays. */
  | { type: "assistant"; place: Partial<AssistantPlace> }
  /** The conversation the assistant shows; null for a New chat (#258). */
  | { type: "conversation"; conversationId: string | null }
  /** This window's sidebar visibility and/or width in CSS pixels (#3937). */
  | { type: "sidebar"; hidden?: boolean; width?: number };

/** Where a Meeting's audio comes from: the microphone, or the computer's own sound (the other people in the Meeting). */
export type AudioSource = "microphone" | "system";

/**
 * A Meeting's state:
 * - "ready": its Mind shows the start block; nothing is recorded yet.
 * - "recording": its audio goes to disk as it is captured, in 10-second parts.
 * - "paused": by the User, or because IncarnaMind closed while it was recording.
 * - "stopped": over. Its audio is kept until it expires.
 */
export type MeetingStatus = "ready" | "recording" | "paused" | "stopped";

/**
 * What is recorded: a call ("meeting"), or a voice memo (#1568), the User alone, with the
 * microphone only, no help during the call and no Speakers, whose note after Stop is the speech
 * tidied under a title line.
 */
export type MeetingKind = "meeting" | "memo";

/**
 * How one source is recorded right now:
 * - "off": not asked for ("Only me"), or the Meeting isn't recording.
 * - "waiting": the system's permission prompt is open, and nothing is captured until it is answered.
 * - "starting": asked for, not heard from yet.
 * - "recording": its audio is coming in.
 * - "late": the microphone has given nothing but silence in the two seconds since it opened, as a
 *   headset still waking does; it records once its sound comes.
 * - "silent": the computer's sound has been nothing but silence for a minute,
 *   which is what macOS gives when IncarnaMind isn't allowed to record it; or
 *   the microphone for fifteen seconds, which a muted or wrong one gives.
 * - "denied": this computer doesn't allow IncarnaMind to record it.
 * - "unavailable": there is none (no microphone), or this computer can't
 *   record it (the computer's sound on Linux, for now).
 * - "ended": it stopped part way, e.g. its device went, and couldn't start again.
 */
export type MeetingSourceState =
  | "off"
  | "waiting"
  | "starting"
  | "recording"
  | "late"
  | "silent"
  | "denied"
  | "unavailable"
  | "ended";

/**
 * A meeting this version joined with its Transcript on the walled side of the one wall between
 * them (#2528): its Note moved into its Transcript's Folder, or its Transcript into its Note's.
 */
export interface JoinedMeeting {
  id: string;
  mindId: string;
  /** The Folder the meeting is in now. */
  folderId: string;
  /** Its Note went in to its Transcript's Folder; false: its Transcript went in to its Note's. */
  noteMoved: boolean;
}

/**
 * A meeting left apart from its Transcript when pairs filed apart were joined (#2528): two walls
 * lay between them, so each stayed exactly where it was, the Transcript a Document of its own.
 */
export interface MeetingLeftApart {
  id: string;
  mindId: string;
}

/**
 * A stretch the User didn't choose not to record: IncarnaMind wasn't running
 * (it closed or crashed while recording), or the computer slept.
 */
export interface MeetingGap {
  /** Where it falls, in the Meeting's time: ms of recording before it (pauses and gaps take none). */
  atMs: number;
  /** How long nothing was recorded, in ms. */
  missedMs: number;
  reason: "interrupted" | "sleep";
}

export interface MeetingSummaryItem {
  id: number;
  kind: "decision" | "action";
  status: "active" | "done" | "cancelled";
  text: string;
  corrected?: true;
}

export interface MeetingSummarySource {
  startMs: number;
  endMs: number;
  text: string;
}

export interface MeetingBriefQuestion {
  question: string;
  /** The cited sentence in the source's own words; null when there is no checked answer. */
  citation: Citation | null;
}

export interface MeetingBriefPreparation {
  route: { id: string; label: string; external: boolean; client?: true } | null;
  invitation: Citation[];
  questions: MeetingBriefQuestion[];
  prepared: boolean;
}

export interface MeetingBriefItem {
  meetingId: string;
  itemId: number;
  title: string;
  kind: MeetingSummaryItem["kind"];
  text: string;
  citation: Citation;
}

export interface MeetingSummaryCandidate {
  id: number;
  sources: MeetingSummarySource[];
}

export interface MeetingSummaryContent {
  type: "doc";
  content: NodeJSON[];
}

export interface MeetingSummary {
  text: string;
  editedContent?: MeetingSummaryContent;
  items?: MeetingSummaryItem[];
  candidateCount?: number;
  candidatesReviewed?: true;
  problem?: "codex-input-limit";
  /** The connected agent originally selected for a failed summary. */
  retryAgentId?: string;
  throughMs: number;
  state: "preparing" | "updating" | "ready" | "failed";
}

/** A stretch of a call its notes lack (#3287), by the call's clock, in ms from its start. */
export interface MeetingFillStretch {
  from: number;
  to: number;
  /**
   * "none": no notes of it could be made, asked for twice. "thin": its notes are few for its
   * length and the model didn't say little was said there, so they may be incomplete.
   */
  notes: "none" | "thin";
}

/**
 * Why the notes weren't filled in:
 * - "model": the model failed (`message`: its words, or a provider error's);
 * - "empty": the model's reply held nothing to add;
 * - "unchecked": none of what the model wrote could be checked against the Transcript;
 * - "stopped": IncarnaMind closed while they were being filled in;
 * - "user-stopped": the User stopped preparing the notes;
 * - "local-mode": "Keep everything on this computer" is on and the Mind's model isn't local;
 * - "not-allowed": the User hasn't allowed sending to the model's service yet (`service`);
 * - "no-model": no model is set up, or it needs a key or a sign-in;
 * - "model-removed": the Note's own model, on this computer, was removed, and the default is in the
 *   cloud: nothing is sent automatically; Try again forgets the removed pick and uses `model`
 *   (the model in Settings), on the same consent path as any other Note;
 * - "no-transcript": the Transcript has no lines;
 * - "added": a voice memo's tidied note had words that weren't said.
 */
export interface MeetingFillProblem {
  kind:
    | "model"
    | "empty"
    | "unchecked"
    | "user-stopped"
    | "stopped"
    | "local-mode"
    | "not-allowed"
    | "no-model"
    | "model-removed"
    | "no-transcript"
    | "added";
  message: string;
  /** For "not-allowed": the service's name, as the User knows it. */
  service?: string;
  /** For "not-allowed": the data flow and service id that Allow grants (#3756). */
  serviceId?: string;
  flow?: DataFlowId;
  /**
   * For "no-model" when the User's own AI is connected but wasn't given the meeting's Note, so it
   * can't write the notes: its connection's name. `message` then says so, and what to do.
   */
  agent?: string;
  /** For "model" from the provider: its error's kind, which the line may word as an Answer's does. */
  error?: ProviderErrorKind;
  /** For "model" (with `error`): the model the fill asked. For "model-removed": the model in Settings that Try again uses. */
  model?: ChatModelChoice;
}

/**
 * The Mind's notes filled in from the Transcript after Stop (#142), with no question first:
 * under each of the User's lines, or, with none, in sections. Every addition is AI text citing
 * the Transcript's times; the User's own text never changes.
 * - "waiting": for the Transcript to be finished and saved, and in a room, or with a model on
 *   this computer, for its speakers to be told apart;
 * - "filling": the model is writing, then its claims are checked (`checking`). A call's notes
 *   are filled in while its speakers are told apart, and written once ready (#2773, #2839);
 * - "filled": written, and one Undo takes it all back;
 * - "undone": taken back;
 * - "failed": nothing was written, and `problem` says why; Try again fills it in;
 * - "off": not run, and `problem` says why: "Keep everything on this computer" is on and the
 *   Mind's model isn't on this computer, or the model isn't ready or allowed yet.
 *
 * A voice memo's note (#1568) is its speech tidied into paragraphs under a title line, each citing
 * its time ("memo"), at the start of a Mind with no text yet, so the title line names it. With no
 * model to tidy it, or when the tidied note had words that weren't said, the Transcript goes in as
 * it is instead, a line a paragraph ("transcript"), and `problem` says why.
 */
export interface MeetingFill {
  state: "waiting" | "filling" | "filled" | "undone" | "failed" | "off" | "own-ai";
  /** The pairing chosen at Stop. Its request is opened only by the User. */
  agentId?: string;
  /**
   * Under the User's lines ("notes"), or in sections because they wrote none; a voice memo's
   * note tidied ("memo") or its Transcript as it is ("transcript"). Null before it knows.
   */
  mode: "notes" | "sections" | "memo" | "transcript" | null;
  /** The model that wrote it runs on this computer. */
  local: boolean;
  problem: MeetingFillProblem | null;
  /** Known rejected additions, including an unavailable overview; absent on older fills. */
  omitted?: number;
  /** Transcript parts not finished when a request failed; absent on older fills. */
  unfinishedParts?: number;
  /** The stretches of the call the notes lack, in its order; absent when none, and on older fills. */
  stretches?: MeetingFillStretch[];
  /** How many of its claims are being checked against the Documents now; 0 or absent when none. */
  checking?: number;
  /**
   * While a long call is read in parts: the part being read (from 1) and how many there are. `of`
   * grows when a part is asked again as two. Absent for a call read whole, and once all are read.
   */
  part?: { at: number; of: number };
  /** Blocks inserted by this fill, for status placement without changing the Note. */
  addedBlockIds?: string[];
}

/** Help asked for during a call: its button or the question typed, and its Answer in a conversation. */
export interface MeetingHelp {
  /** The button pressed, or "question": the User typed a question in the panel's field (#2925). */
  kind: CallHelpKind;
  /** What the User typed, for a "question"; null for a button. */
  question: string | null;
  conversationId: string;
  answerId: string;
  /**
   * The line it answers, for its heading: the other side's newest ("Them"), the User's own for
   * "Am I leading them?", or the newest of all where speakers aren't told apart. `speaker` as
   * the Transcript has it ("Me", "Them", "Speaker ?"). Null for the buttons about the whole call.
   */
  heard: { text: string; speaker: string | null } | null;
  /** The Meeting's time when it was asked, in ms of recording before it. */
  atMs: number;
}

export interface AskMeetingHelpInput {
  meetingId: string;
  kind: MeetingHelpKind;
  /**
   * The conversation to ask in, as the assistant shows it; null: a new one. Absent: the one
   * this meeting's help went to last, or a new one.
   */
  conversationId?: string | null;
}

/** A question about the call, typed in the call-help panel's field (#2925). */
export interface AskMeetingQuestionInput {
  meetingId: string;
  /** What the User typed; the spaces at either end are trimmed. */
  text: string;
}

export interface SetMeetingTemplateInput {
  meetingId: string;
  template: MeetingHelpTemplate | null;
}
