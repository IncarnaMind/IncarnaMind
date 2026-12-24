import type { CitationStyleId, StyleCatalogue } from "../../shared/citationStyles";
import type { ExportMarks, ExportMarksChoice, MarkedFormat } from "../../shared/exportMarks";
import type { MindStyle } from "../../shared/mindStyle";
import type { DecisionHost } from "../providers/catalog/decisions";
import type { ComparisonCsvRequest, ComparisonTableRef } from "./accounts";
import type { CheckDecisionStatus } from "./citationRecords";
import type { PageSetup } from "./consent";
import type {
  ExportMindOptions,
  FileCorrections,
  FileWriteRequest,
  FormattedCitations,
  MindCitationStyle,
  MindExportPreview,
  NotesExportRequest,
  OutputSettings,
  SavedCheckRecord,
  SavedExport,
  SavedNotesExport,
  SetMindCitationStyleOptions,
  SharePagePreview,
} from "./exports";
import type { Folder } from "./linkedFolders";
import type { CreateMeetingInput, Meeting, StartMeetingInput } from "./meetingCapture";
import type {
  JoinedMeeting,
  MeetingBriefItem,
  MeetingBriefPreparation,
  MeetingLeftApart,
} from "./meetings";
import type { JevSettings, SaveJevSettingsInput } from "./privacy";
import type { CitationFormatRequest } from "./references";
import type { DecisionHostStatus, SetDecisionKeyInput } from "./settings";
import type {
  CalendarAccount,
  CalendarEvent,
  CalendarService,
  CalendarsState,
  ListCalendarEventsInput,
  NoteEvent,
  Skill,
  SkillDraft,
  SkillImportCheck,
  SkillSaveResult,
} from "./skills";
import type { Tag } from "./sourceDiscovery";
import type { MindExport, RewrittenMindExport, SavedMindExport } from "./webSources";
import type { SavedComparisonExport } from "./wordImport";

export interface SettingsCoreApi {
  /**
   * The Folders of every Linked folder, as a flat list in name order (ignoring
   * case). Build the tree from each Folder's `parentId`; siblings keep the
   * list's order. Each Linked folder's own Folder has no parent.
   */
  listFolders(): Promise<Folder[]>;
  /** Tags that are not deleted, in name order (ignoring case). */
  listTags(): Promise<Tag[]>;
  /** TypeSafe Jev: whether it is set up on this device, and how. */
  getJevSettings(): Promise<JevSettings>;
  /** Saves Jev's settings on this device. The key goes to the keychain, never the database. */
  saveJevSettings(input: SaveJevSettingsInput): Promise<JevSettings>;
  /** Removes Jev's key and settings from this device. */
  removeJevSettings(): Promise<JevSettings>;
  /** The hosts of decision models other than Jev (#1907), and whether each can be used here. */
  listDecisionHosts(): Promise<DecisionHostStatus[]>;
  /**
   * Keeps a decision model host's own key, and the account it asks for, once a question about a
   * fixed text (nothing of the User's) shows the host accepts them. Throws `InvalidInputError` when
   * it refuses them, and `LocalModeError` in Local mode; nothing is kept then.
   */
  setDecisionKey(input: SetDecisionKeyInput): Promise<DecisionHostStatus[]>;
  /** Forgets what a decision model host keeps on this device: its own key and its account. */
  removeDecisionKey(host: DecisionHost): Promise<DecisionHostStatus[]>;
  /**
   * The decision model that reads a check's sentences first (#3118), and whether it does now.
   * "settings.changed", "decisions.changed", "privacy.changed" and "dataFlows.changed" events
   * say when to read it again.
   */
  getCheckDecision(): Promise<CheckDecisionStatus>;
  /** Skills that are not removed, in name order. */
  listSkills(): Promise<Skill[]>;
  /**
   * Reads a Skill folder, or a zip holding one, given its absolute path, and
   * checks it: SKILL.md's frontmatter, paths and links that stay inside the
   * Skill, and its size (`SKILL_LIMITS`). Nothing is imported yet: the preview
   * says what would be, and `importSkill` imports exactly what was read.
   */
  previewSkillImport(path: string): Promise<SkillImportCheck>;
  /**
   * Imports a previewed Skill into the data folder, turned on. A Skill of the
   * same name is replaced, keeping its id and whether it's on. Previews are
   * kept in memory only: after a restart, or a few newer previews, preview again.
   */
  importSkill(importId: string): Promise<Skill>;
  /** Forgets a preview without importing it. Forgetting one that's gone does nothing. */
  cancelSkillImport(importId: string): Promise<void>;
  /** Turns a Skill on or off. Answers list and load only Skills that are on. Returns the Skill. */
  setSkillEnabled(skillId: string, enabled: boolean): Promise<Skill>;
  /** Saves the per-template choice of whether a write-up adds sections beyond the User's notes. */
  setMeetingTemplateFillUncovered(skillId: string, fill: boolean): Promise<Skill>;
  /**
   * Removes a Skill: soft-deleted in the database (ADR-0003). Its files are
   * deleted once nothing uses them, e.g. after Answers still being written with it finish.
   * A removed built-in Skill stays removed, through updates of the app too,
   * until `restoreBuiltInSkills`.
   */
  removeSkill(skillId: string): Promise<void>;
  /**
   * Copies a Skill as the User's own, e.g. a built-in one, whose files can't
   * be replaced: the same files, named "<name>-copy" (or "<name>-copy-2" and
   * on), turned on, not built-in. Returns the copy.
   */
  duplicateSkill(skillId: string): Promise<Skill>;
  /** A Skill as its editor shows it: its name, its "when to use" and its steps (SKILL.md's instructions). */
  getSkillDraft(skillId: string): Promise<SkillDraft>;
  /**
   * Saves a new Skill the User wrote or edited from a draft, turned on. A name
   * another Skill has is refused (`name-taken`), never replaced.
   */
  createSkill(draft: SkillDraft & { meetingTemplate?: boolean }): Promise<SkillSaveResult>;
  /**
   * Saves what the User changed in a Skill that isn't built-in, keeping its
   * other files and whether it's on. Only the name, the description and the
   * instructions of its SKILL.md change; every other frontmatter field stays as
   * written. Throws for a built-in Skill: duplicate it.
   */
  updateSkill(skillId: string, draft: SkillDraft): Promise<SkillSaveResult>;
  /**
   * Saves a Skill as a zip in the Output location, under the next free name
   * (as `saveMindExport` does, asking where the first time). The zip imports
   * again with the same preview.
   */
  saveSkillExport(skillId: string): Promise<SavedExport>;
  /**
   * The names of the built-in Skills the User removed, which
   * `restoreBuiltInSkills` would install again. Empty when they are all there.
   */
  listRemovedBuiltInSkills(options?: { meetingTemplatesOnly?: boolean }): Promise<string[]>;
  /**
   * Installs again, turned on, the built-in Skills the User removed (those
   * `listRemovedBuiltInSkills` names), with this version's files. Returns them.
   */
  restoreBuiltInSkills(options?: { meetingTemplatesOnly?: boolean }): Promise<Skill[]>;
  /**
   * What `exportMind` will write with these options: the file name, and how
   * many of the exported Citations are unverified, so the User sees that
   * before the file is written. Given the folder it goes to, the names are the
   * ones it writes there, the next free one where a name is taken.
   */
  previewMindExport(
    mindId: string,
    options: ExportMindOptions,
    folder?: string,
  ): Promise<MindExportPreview>;
  /**
   * Exports a Mind as a file, which the host saves: its title, its Notes
   * (those switched out of Question context too), its Answers and, if
   * included, its Questions, in order. Its Citations are in the Mind's
   * citation style (#289): in the text, or as notes, with the Bibliography at
   * the end; in Numbered, each is its own footnote naming its Document and
   * Location, e.g. "Tides, p. 12–13" or "Deck, slide 4"; a web page's also
   * names its site, its address and the day the quoted version was fetched.
   * A Citation is marked "[unverified]" unless its quote was found. Math stays
   * LaTeX in Markdown, becomes Word equations in a .docx, and is typeset in a
   * PDF, which the `printer` adapter prints with each footnote on the page of
   * its marker.
   */
  exportMind(mindId: string, options: ExportMindOptions): Promise<MindExport>;
  /**
   * Prints a Mind as its PDF export lays it out, with each footnote at the foot of its page, in
   * the printer the User chooses. Nothing is saved, and the Mind doesn't change.
   */
  printMind(mindId: string): Promise<void>;
  /**
   * What the Mind's web page to share would hold with these options (Questions, someone's changes
   * waiting): its Documents, their quotes and pictures.
   */
  previewSharePage(mindId: string, options: ExportMindOptions): Promise<SharePagePreview>;
  /**
   * The Documents whose Citations the Mind's web page to share keeps as text, without their
   * page pictures; kept with the Mind.
   */
  setSharePageTextOnly(mindId: string, documentIds: string[]): Promise<void>;
  /**
   * Exports a Mind (as `exportMind`) into the Output location, under the
   * next free name, asking where new files go the first time.
   */
  saveMindExport(mindId: string, options: ExportMindOptions): Promise<SavedMindExport>;
  /**
   * Exports several Notes, one file for each, into a new folder in the Output location (as
   * `saveMindExport`, with the choices saved for the format), their Folders as folders in it.
   * A Note that fails is named in the answer and the others are written.
   */
  exportNotes(request: NotesExportRequest): Promise<SavedNotesExport>;
  /** Stops an export of several Notes after the one being written; what is written stays. */
  stopNotesExport(exportId: string): Promise<void>;
  /** The name of the new folder `exportNotes` would make now in the Output location. */
  notesExportFolderName(folderId: string | null): Promise<string>;
  /**
   * Writes a Mind's export again into the file this Mind's `saveMindExport` saved at `path`
   * since the app opened, in place, as it would be written now: for a choice changed under its
   * Saved line, so no second copy sits beside the first (#110). `checkComments`, for someone
   * else's file, writes with that choice and keeps it for the Note once the file holds it, and so
   * does `options.includeMyComments` for the User's own Note (#328). A file
   * the User changed since is left as it is, and the export is saved beside it instead
   * (`changedFile`). What it replaces is kept for `restoreMindExport`, under the `step` it
   * returns. Throws InvalidInputError for a file another Note exported or this session didn't
   * save, and a plain-words problem naming a file that was moved, deleted or can't be changed.
   */
  rewriteMindExport(
    mindId: string,
    options: ExportMindOptions,
    path: string,
    checkComments?: boolean,
  ): Promise<RewrittenMindExport>;
  /**
   * Undoes the `rewriteMindExport` that returned `step` for `path` (#110): the file's bytes as
   * they were, or, for a file saved beside one the User had changed, no file; and the Note's
   * comment choice as it was. Only the newest step of `path`, and never over a file changed since
   * it was written. Refused, it throws a plain-words problem and leaves the file, the choice and
   * the step as they were, so it can be tried again.
   */
  restoreMindExport(path: string, step: string): Promise<void>;
  /**
   * For a Mind made by Verify from someone else's file (#110): whether its Word export gets
   * comments on what needs a look. Off until the User turns it on, for this Note only, as its
   * comments quote the User's Documents in a file that goes back to its author. Throws
   * InvalidInputError for a Mind that verifies nothing.
   */
  setCheckComments(mindId: string, on: boolean): Promise<void>;
  /**
   * For the User's own Note: whether its Word file gets their own comments (#328). Off until they
   * turn it on, for this Note only.
   */
  setMyComments(mindId: string, on: boolean): Promise<void>;
  /**
   * Saves a record of what was checked in a Mind (#738) into the Output location, as
   * `saveMindExport` does, as a PDF and a CSV side by side under one name: each checked sentence
   * and each Citation with its result, the Document version, the model and the time. Nothing is
   * sent anywhere.
   */
  saveCheckRecord(mindId: string): Promise<SavedCheckRecord>;
  /**
   * A checked file's corrections as plain text (#4992), in the file's order: each line that needs a
   * look, where it stands, and what to write instead or what is wrong with it. A Document kept
   * inside its Folder gives neither its name, its words nor the change. `withoutSources` leaves out
   * every quote and name of the User's Documents, and the AI's reason.
   */
  fileCorrections(targetId: string, withoutSources?: boolean): Promise<FileCorrections>;
  /**
   * Saves a comparison table as an Excel workbook (#132) into the Output location, as
   * `saveMindExport` does. A Document a row, a Question a column: each cell its Answer's text,
   * or a number or date with its words as written in its note when the Answer is a single
   * figure, and its Citations in its note; and a Sources sheet, a Citation a row.
   */
  saveComparisonExport(input: ComparisonTableRef): Promise<SavedComparisonExport>;
  /**
   * Saves a comparison table as CSV (#1839) into the Output location, beside Export to Excel:
   * the table as shown, a Sources column with each row's Citations, UTF-8 with a byte order
   * mark so Excel opens Chinese, and only the rows `documentIds` names when a filter hides some.
   */
  saveComparisonCsvExport(input: ComparisonCsvRequest): Promise<SavedComparisonExport>;
  /**
   * Formats Citations and their Bibliography in a citation style (#289), from the cited
   * Documents' reference records as they are now. The work is done off the main thread, and a
   * request like the last ones is answered from memory.
   */
  formatCitations(request: CitationFormatRequest): Promise<FormattedCitations>;
  /** The citation style a Mind is in: its own choice, or Numbered, the default. */
  getMindCitationStyle(mindId: string): Promise<MindCitationStyle>;
  /**
   * Chooses the Mind's citation style; null forgets the choice. A style chosen is also the one
   * new Minds in its Folder start in (see `SetMindCitationStyleOptions`). Undo sets the ones
   * before.
   */
  setMindCitationStyle(
    mindId: string,
    style: CitationStyleId | null,
    options?: SetMindCitationStyleOptions,
  ): Promise<MindCitationStyle>;
  /**
   * Every style the app ships but the common ones, for the picker, read from the style pack the
   * first time it is asked for.
   */
  listCitationStyles(): Promise<StyleCatalogue>;
  /** Opens the licence notice of the shipped citation styles in the app that opens text files. */
  openCitationStyleLicences(): Promise<void>;
  /** The font and text size a Mind is written in: its own choice, else the default style. */
  getMindStyle(mindId: string): Promise<MindStyle>;
  /** Sets the Mind's font and text size together, so Undo can put both back. */
  setMindStyle(mindId: string, style: MindStyle): Promise<MindStyle>;
  /**
   * The page numbers and watermark a Mind's Word file or PDF carries (#1258): its own choice, saved
   * with the Mind, else what that format starts with (#1741).
   */
  getExportMarks(mindId: string, format: MarkedFormat): Promise<ExportMarks>;
  /**
   * Sets the Mind's page numbers and watermark: one choice for every format. Without page numbers,
   * the Mind keeps the ones it chose before, else each format's own; returns the choice as saved.
   */
  setExportMarks(mindId: string, marks: ExportMarksChoice): Promise<ExportMarksChoice>;
  /**
   * The pages of a Mind, for Page view (#803): each section's size, orientation and margins, and its
   * headers and footers with their page fields, as the Word file it was imported from has them; for
   * any other Mind, the native export's paper (A4 or Letter by region) and margins in one section.
   */
  getPageSetup(mindId: string): Promise<PageSetup>;
  /** Where new files go, and the Linked folders IncarnaMind may or may not add files to. */
  getOutputSettings(): Promise<OutputSettings>;
  /**
   * Sets the Output location: an absolute path to a folder, made if it is the
   * suggested one and isn't there yet. A save waiting to know where goes on there.
   */
  setOutputLocation(path: string): Promise<OutputSettings>;
  /**
   * Allows or stops IncarnaMind adding new files inside a Linked folder (it
   * never changes the files there). A save waiting for that answer goes on with it.
   */
  setLinkedFolderWriting(linkedFolderId: string, allowed: boolean): Promise<OutputSettings>;
  /** Saves waiting for the User's answer, oldest first. */
  listFileWriteRequests(): Promise<FileWriteRequest[]>;
  /** Answers a save's question (see `FileWriteRequest`). One already answered does nothing. */
  respondToFileWrite(requestId: string, accept: boolean): Promise<void>;
  /** The calendars connected on this device, and those that can be (#190). */
  getCalendars(): Promise<CalendarsState>;
  /**
   * Connects a calendar: Google or Microsoft by signing in in the browser, which allows the
   * calendars flow to it (ADR-0022); the Mac's calendar by asking the system for access, which it
   * asks only here, never in the background. Its events are read at once. Null when the User
   * cancelled the sign-in. Rejects when the sign-in fails, and for Google or Microsoft in Local
   * mode. The Mac's calendar with access refused is kept, its `problem` "denied", so its row says
   * how to allow it.
   */
  connectCalendar(service: CalendarService): Promise<CalendarAccount | null>;
  /** Stops a sign-in waiting in the browser. */
  cancelCalendarSignIn(): Promise<void>;
  /** Forgets the account on this device: its sign-in, calendars and events. Notes stay. */
  disconnectCalendar(accountId: string): Promise<CalendarsState>;
  /** Whether a calendar's events count, shown in Coming up. */
  setCalendarCounted(input: { calendarId: string; counted: boolean }): Promise<CalendarsState>;
  /** Reads every account's events now: Try again. */
  syncCalendars(): Promise<CalendarsState>;
  /** The Meetings on counted calendars between two times, in order, each once. */
  listCalendarEvents(input: ListCalendarEventsInput): Promise<CalendarEvent[]>;
  /**
   * Take notes: the event's Note, made now, named for it, or the one made for it before while
   * it is there.
   */
  takeEventNotes(eventId: string): Promise<{ mindId: string; created: boolean }>;
  /** The calendar event a Note was made for, as the calendar has it now; null for any other Note. */
  getNoteEvent(mindId: string): Promise<NoteEvent | null>;
  getMeetingBriefPreparation(mindId: string): Promise<MeetingBriefPreparation | null>;
  prepareMeetingBrief(mindId: string, route: string | null): Promise<MeetingBriefPreparation>;
  getMeetingBriefHistory(mindId: string): Promise<MeetingBriefItem[]>;
  keepMeetingBrief(mindId: string, section?: "questions"): Promise<boolean>;
  dismissMeetingBrief(mindId: string, section?: "questions"): Promise<void>;
  /** Opens the system's Calendars privacy settings, after the Mac's calendar access was refused. */
  openCalendarSettings(): Promise<void>;
  /** Every Meeting, newest first. */
  listMeetings(): Promise<Meeting[]>;
  /**
   * The meetings this version joined across a wall's edge (#2528), not said yet, each still where
   * the join put it: the sidebar says each once, with Undo.
   */
  listJoinedMeetings(): Promise<JoinedMeeting[]>;
  /** Records that the sidebar said these (`listJoinedMeetings`), so it never says them again. */
  joinedMeetingsSaid(ids: string[]): Promise<void>;
  /**
   * Puts a joined meeting back exactly as it was: its Transcript a Document of its own in its own
   * Folder, its Note in its own. Refused once the User has moved the Note since.
   */
  undoMeetingJoin(id: string): Promise<void>;
  /**
   * The meetings this version left apart from their Transcripts, two walls lying between them,
   * when it joined each pair filed apart (#2528), not said yet: the sidebar says so once.
   */
  listMeetingsLeftApart(): Promise<MeetingLeftApart[]>;
  /** Records that the sidebar said these (`listMeetingsLeftApart`), so it never says them again. */
  meetingsLeftApartSaid(ids: string[]): Promise<void>;
  /**
   * A Meeting ready to record, in a new Mind named for the day or in an empty
   * Mind given: its Mind shows the start block. Needs a Mind with no Meeting,
   * and a copy that can record audio.
   */
  createMeeting(input?: CreateMeetingInput): Promise<Meeting>;
  /** Takes back a Meeting that hasn't started ("Don't record; keep this as a note"): its Mind stays. */
  discardMeeting(meetingId: string): Promise<void>;
  /**
   * Starts recording a ready Meeting: the microphone, and the computer's sound
   * if asked. Needs no other Meeting recording.
   */
  startMeeting(input: StartMeetingInput): Promise<Meeting>;
  /**
   * Records a voice memo at once (#1568): the microphone alone, in the empty Mind given, else in
   * a new Mind with no title, in the Folder given, so the note's title line names it. Needs what
   * `startMeeting` does; nothing is made when it can't start.
   */
  recordMemo(input?: CreateMeetingInput): Promise<Meeting>;
}

export const settingsCoreApiMethods: Record<keyof SettingsCoreApi, true> = {
  listFolders: true,
  listTags: true,
  getJevSettings: true,
  saveJevSettings: true,
  removeJevSettings: true,
  listDecisionHosts: true,
  setDecisionKey: true,
  removeDecisionKey: true,
  getCheckDecision: true,
  listSkills: true,
  previewSkillImport: true,
  importSkill: true,
  cancelSkillImport: true,
  setSkillEnabled: true,
  setMeetingTemplateFillUncovered: true,
  removeSkill: true,
  duplicateSkill: true,
  getSkillDraft: true,
  createSkill: true,
  updateSkill: true,
  saveSkillExport: true,
  listRemovedBuiltInSkills: true,
  restoreBuiltInSkills: true,
  previewMindExport: true,
  exportMind: true,
  printMind: true,
  previewSharePage: true,
  setSharePageTextOnly: true,
  saveMindExport: true,
  exportNotes: true,
  stopNotesExport: true,
  notesExportFolderName: true,
  rewriteMindExport: true,
  restoreMindExport: true,
  setCheckComments: true,
  setMyComments: true,
  saveCheckRecord: true,
  fileCorrections: true,
  saveComparisonExport: true,
  saveComparisonCsvExport: true,
  formatCitations: true,
  getMindCitationStyle: true,
  setMindCitationStyle: true,
  listCitationStyles: true,
  openCitationStyleLicences: true,
  getMindStyle: true,
  setMindStyle: true,
  getExportMarks: true,
  setExportMarks: true,
  getPageSetup: true,
  getOutputSettings: true,
  setOutputLocation: true,
  setLinkedFolderWriting: true,
  listFileWriteRequests: true,
  respondToFileWrite: true,
  getCalendars: true,
  connectCalendar: true,
  cancelCalendarSignIn: true,
  disconnectCalendar: true,
  setCalendarCounted: true,
  syncCalendars: true,
  listCalendarEvents: true,
  takeEventNotes: true,
  getNoteEvent: true,
  getMeetingBriefPreparation: true,
  prepareMeetingBrief: true,
  getMeetingBriefHistory: true,
  keepMeetingBrief: true,
  dismissMeetingBrief: true,
  openCalendarSettings: true,
  listMeetings: true,
  listJoinedMeetings: true,
  joinedMeetingsSaid: true,
  undoMeetingJoin: true,
  listMeetingsLeftApart: true,
  meetingsLeftApartSaid: true,
  createMeeting: true,
  discardMeeting: true,
  startMeeting: true,
  recordMemo: true,
};
