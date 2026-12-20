export interface SkillFile {
  /** Relative to the Skill's folder, with "/" between folders, e.g. "references/guide.md". */
  path: string;
  /** In bytes. */
  size: number;
  /**
   * A script: in the Skill's `scripts/` folder, or a script's file type. The
   * model can read it and, unless the User turned Skill scripts off, run it
   * with `run_skill_script`, which asks the User first. Python (.py),
   * JavaScript (.js, .mjs, .cjs) and shell (.sh, .bash; not on Windows)
   * scripts run; any other kind gives an error saying so.
   */
  script: boolean;
}

/**
 * A Skill: a packaged description of how to do a particular task, in the
 * standard `SKILL.md` format (https://agentskills.io/specification), with
 * optional reference files and scripts. Its files are stored in the data
 * folder, under `skills/<id>/`. The system prompt of every Answer lists the
 * enabled Skills' names and descriptions; the model loads a Skill's full
 * instructions when it needs them, or the User forces one on a Question.
 *
 * Built-in Skills ship with the app and are installed on first run. A newer
 * version of the app updates them; whether each is on, or removed, is kept.
 */
export interface Skill {
  /** A random UUID generated on this device. Importing a Skill of the same name again keeps it. */
  id: string;
  /** From the frontmatter: lowercase letters, digits and hyphens. Unique among Skills. */
  name: string;
  /** From the frontmatter: what the Skill does and when to use it. */
  description: string;
  /** From the frontmatter, if given: a licence name, or the name of a bundled licence file. */
  license: string | null;
  /** From the frontmatter, if given: what the Skill needs, e.g. "Requires Python 3.14+". */
  compatibility: string | null;
  /** Turned on, Answers can use it. New Skills start on. */
  enabled: boolean;
  /**
   * Ships with the app. Its files can't be replaced by importing a Skill of
   * its name; `duplicateSkill` makes a copy that is the User's own.
   */
  builtIn: boolean;
  /** Its SKILL.md defines the sections of a Meeting write-up. */
  meetingTemplate: boolean;
  /** Whether a Meeting template adds the sections the User's notes do not already cover. */
  meetingFillUncovered?: boolean;
  /** Every file in the Skill: SKILL.md first, then the others in path order. */
  files: SkillFile[];
  /** ISO 8601, UTC. */
  createdAt: string;
  /** ISO 8601, UTC. */
  updatedAt: string;
}

/** Whether a Skill can be used: on, turned off, or not there (removed, or never imported). */
export type SkillAvailability = "enabled" | "disabled" | "removed";

/** What importing a Skill would add, for the User to check before importing it. */
export interface SkillImportPreview {
  /** Pass to `importSkill` to import exactly this, or to `cancelSkillImport`. */
  importId: string;
  /** The folder or zip it was read from. */
  source: string;
  meetingTemplate: boolean;
  name: string;
  description: string;
  license: string | null;
  compatibility: string | null;
  /** SKILL.md first, then the others in path order. */
  files: SkillFile[];
  /** The files' sizes added up, in bytes. */
  totalBytes: number;
  /** The Skill of the same name that importing replaces (keeping its id and whether it's on), or null. */
  replaces: Skill | null;
}

/**
 * Why a folder or zip can't be imported as a Skill.
 * - "unreadable": it (or a file in it, see `path`) can't be read.
 * - "not-a-skill": there is no SKILL.md at its top, nor in its one top-level folder.
 * - "invalid-zip": not a zip file, or one IncarnaMind can't read (encrypted, ZIP64, damaged).
 * - "invalid-frontmatter": SKILL.md's frontmatter is missing or breaks the format (see `field`).
 * - "path-traversal": a zip entry's path leads outside the Skill (see `path`).
 * - "link-outside": a symbolic link points outside the Skill (see `path`).
 * - "too-large": its files add up to more than `SKILL_LIMITS.maxBytes`, or SKILL.md
 *   is over `SKILL_LIMITS.maxInstructionsBytes`.
 * - "too-many-files": more than `SKILL_LIMITS.maxFiles` files.
 * - "built-in-name": a built-in Skill has its name, and a built-in Skill's files
 *   can't be replaced (`field` is "name").
 */
export type SkillImportErrorKind =
  | "unreadable"
  | "not-a-skill"
  | "invalid-zip"
  | "invalid-frontmatter"
  | "path-traversal"
  | "link-outside"
  | "too-large"
  | "too-many-files"
  | "built-in-name";

export interface SkillImportError {
  kind: SkillImportErrorKind;
  /** The file at fault, relative to the Skill (or as named in the zip), when there is one. */
  path: string | null;
  /** "invalid-frontmatter": the field at fault, e.g. "name", when there is one. */
  field: string | null;
  /** Technical detail in English, for logs and tooltips. */
  message: string;
}

export type SkillImportCheck =
  | { ok: true; preview: SkillImportPreview }
  | { ok: false; error: SkillImportError };

/** What a Skill says in words: its name, when to use it, and its steps (SKILL.md's instructions). */
export interface SkillDraft {
  /** As typed: it is written in the format's characters (lowercase letters, digits, hyphens) when saved. */
  name: string;
  /** When to use the Skill: what Answers read to choose it. At most 1,024 characters. */
  description: string;
  /** What to do, in Markdown, as typed. */
  steps: string;
}

/**
 * Why a Skill wasn't saved, for the field to say.
 * - "invalid-name": nothing of the name is left in the format's characters.
 * - "name-taken": another Skill, built-in or the User's, has that name.
 * - "no-description" and "description-too-long": when to use it is empty, or over 1,024 characters.
 * - "no-steps": there are no steps.
 * - "too-large": the steps are over `SKILL_LIMITS.maxInstructionsBytes`.
 */
export type SkillSaveProblem =
  | "invalid-name"
  | "name-taken"
  | "no-description"
  | "description-too-long"
  | "no-steps"
  | "too-large";

export type SkillSaveResult = { ok: true; skill: Skill } | { ok: false; problem: SkillSaveProblem };

/** How big a Skill may be. Checked before anything is imported. */
export const SKILL_LIMITS = {
  /** All its files together, uncompressed; a zip file itself may be no larger either. */
  maxBytes: 20 * 1024 * 1024,
  maxFiles: 1000,
  /** SKILL.md alone: its instructions are sent whole to the model. */
  maxInstructionsBytes: 256 * 1024,
} as const;

/**
 * Where IncarnaMind reads the User's Meetings coming up from: Google Calendar, Microsoft 365
 * (Outlook), or the Mac's own Calendar app, which holds the iCloud, Exchange and CalDAV accounts
 * added there.
 */
export const calendarServices = ["google", "microsoft", "mac"] as const;

export type CalendarService = (typeof calendarServices)[number];

/**
 * Why a calendar account isn't read now, said on its row in Settings › Meetings:
 * - "offline": the service couldn't be reached; the last events read stay;
 * - "sign-in": its sign-in ended (expired or revoked): Sign in again;
 * - "local-mode": "Keep everything on this computer" is on (Google and Microsoft only);
 * - "not-allowed": the User turned the calendars flow off in Settings › Privacy;
 * - "denied": the Mac's calendar access was refused in System Settings;
 * - "failed": the service answered with something IncarnaMind couldn't use.
 */
export type CalendarProblem =
  | "offline"
  | "sign-in"
  | "local-mode"
  | "not-allowed"
  | "denied"
  | "failed";

export interface CalendarInfo {
  id: string;
  name: string;
  /** Its events show in Coming up. By default the User's own calendars count. */
  counted: boolean;
  /** For the Mac's calendar: the account it is in there ("iCloud", "Exchange"); null otherwise. */
  group: string | null;
}

export interface CalendarAccount {
  id: string;
  service: CalendarService;
  /** The account's address for Google and Microsoft; null for the Mac's calendar. */
  name: string | null;
  calendars: CalendarInfo[];
  /** When its events were last read (ISO 8601, UTC); null before the first read. */
  syncedAt: string | null;
  problem: CalendarProblem | null;
  /** The service the calendars flow goes to, which Allow allows; null for the Mac's calendar. */
  consentServiceId: string | null;
}

export interface CalendarsState {
  /**
   * The services this copy can connect: Google and Microsoft when the build has their client IDs
   * (#209), the Mac's calendar on macOS. Those connected already are among them.
   */
  services: CalendarService[];
  accounts: CalendarAccount[];
  /** The service whose sign-in is waiting in the browser, which `cancelCalendarSignIn` stops. */
  signingIn: CalendarService | null;
}

export interface CalendarAttendee {
  /** As the invite names them, else their address. */
  name: string;
  email: string | null;
  /** The User: the account the event was read from. "Me" in a Transcript. */
  self: boolean;
}

/** A Meeting on a counted calendar: timed, not cancelled and not declined. */
export interface CalendarEvent {
  id: string;
  title: string;
  /** ISO 8601, UTC. */
  startsAt: string;
  endsAt: string;
  attendees: CalendarAttendee[];
  /** The call's address (Meet, Teams, Zoom and the like), https only; null when it has none. */
  joinUrl: string | null;
  service: CalendarService;
  /** The Note Take notes made for it, while it is there. */
  mindId: string | null;
}

/** The calendar event a Note was made for with Take notes, as it is on the calendar now. */
export interface NoteEvent {
  /** The event's id while it is read from a counted calendar; null once it isn't. */
  eventId: string | null;
  title: string;
  startsAt: string;
  endsAt: string;
  attendees: CalendarAttendee[];
  joinUrl: string | null;
}

export interface ListCalendarEventsInput {
  /** ISO 8601: events that end after this… */
  from: string;
  /** …and start before this. */
  to: string;
}
