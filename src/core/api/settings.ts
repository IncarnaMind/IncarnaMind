import type { HelpKeys } from "../../shared/meetingHelp";
import type { ChineseScript } from "../../shared/meetingWords";
import type { Language } from "../language";
import type { DecisionHost } from "../providers/catalog/decisions";
import type { Localized } from "../providers/catalog/types";
import type { CheckDecisionModel, GettingStarted, UserSettings } from "./citationRecords";
import type { WorkKind } from "./linkedFolders";
import type { ExternalService, ModelSourceChoice, Money } from "./providers";

/**
 * Why this computer can't tell when a call starts (#208): PulseAudio's `pactl` is missing (Linux),
 * Windows, which has no watcher yet, or the watcher couldn't run or stopped.
 */
export type CallWatchProblem = "no-pactl" | "not-on-windows" | "unavailable";

/** An offer to take notes in a call that isn't on the calendar (#208): a call app took the microphone. */
export interface CallOffer {
  kind: "call";
  id: string;
  /** The call app's id (src/shared/meetingApps.ts). */
  app: string;
  /** When the app took the microphone (ISO 8601). */
  at: string;
}

export interface CalendarOffer {
  kind: "calendar";
  id: string;
  eventId: string;
  title: string;
  startsAt: string;
}

export type MeetingOffer = CallOffer | CalendarOffer;

/** A Meeting taken from a call offer whose call app let go of the microphone: it stops at `stopsAt` (ISO 8601) unless kept. */
export interface CallEnding {
  meetingId: string;
  app: string;
  stopsAt: string;
}

/** The offers to take notes as they are now (#208). */
export interface MeetingOffers {
  offer: MeetingOffer | null;
  ending: CallEnding | null;
  /**
   * Why calls can't be noticed here; null while they can. While offers for calls are off, only
   * what this copy knows before watching (no watcher in the build, no `pactl`), else null.
   */
  problem: CallWatchProblem | null;
}

/** Whether IncarnaMind opens at login on this computer (#189). */
export interface OpenAtLogin {
  /** This copy can: false in a build the system can't open at login. */
  supported: boolean;
  on: boolean;
  /** macOS waits for the User to allow it in System Settings › Login Items. */
  needsApproval: boolean;
}

/**
 * Where a Meeting's audio is turned into text: on this computer, or live by a cloud service with
 * the User's own key (#141, #866): OpenAI, Qwen (Alibaba Cloud Model Studio, for mainland China),
 * Gemini and xAI with the key of their provider in Settings › Models; Soniox, Deepgram
 * (also at Cloudflare Workers AI or a server of the User's own), AssemblyAI, ElevenLabs,
 * Speechmatics and Gladia with a key of their own.
 */
export const TRANSCRIPTION_ROUTES = [
  "local",
  "openai",
  "soniox",
  "qwen",
  "deepgram",
  "assemblyai",
  "gemini",
  "elevenlabs",
  "speechmatics",
  "gladia",
  "xai",
] as const;

export type TranscriptionRoute = (typeof TRANSCRIPTION_ROUTES)[number];

export type CloudTranscriptionRoute = Exclude<TranscriptionRoute, "local">;

/** A cloud transcription service, as Settings and the first-meeting sheet offer it. */
export interface TranscriptionServiceStatus {
  route: CloudTranscriptionRoute;
  name: string;
  /** Who gets the audio, as the consent line names it ("Alibaba Cloud" for Qwen). */
  recipient: Localized;
  model: string;
  perHour: Money;
  /**
   * What an hour costs while the meeting's words to know go with the audio, as the monthly cap
   * counts it (#1031): Deepgram's and ElevenLabs' key terms are priced besides. Null where they
   * cost nothing more.
   */
  perHourWithWords: Money | null;
  /** The region the key is for, named as in Settings › Models. */
  region: Localized | null;
  dataUse: { summary: Localized; url: Localized } | null;
  /** "provider": it uses the key of the chat provider of the same name in Settings › Models. */
  key: "provider" | "own";
  /** The saved chat provider whose key it uses, for a `key` "provider" route that has one; null otherwise. */
  providerId: string | null;
  hasKey: boolean;
  /** The service refused the key it has now, and keeps refusing it until the key changes. */
  refused: boolean;
  liveSpeakers: boolean;
  keyUrl: string | null;
  /** Where credit is added to the account the key is for; null where none is known. */
  billingUrl: string | null;
  /**
   * The server the audio goes to, where the User can give one (Deepgram's: Deepgram, Cloudflare
   * Workers AI or their own); null for every other service, whose address is its own.
   */
  server: string | null;
  /** Its key may be left out: a server of the User's own. */
  keyOptional: boolean;
  /**
   * Saving its key first sends it to the service to check it, except in Local mode; a Deepgram
   * key is checked only when the server saved is Deepgram's own.
   */
  keyChecked: boolean;
  /** What it transcribes, as ISO 639 codes. */
  languages: string[];
  /** The languages the User speaks (the interface's and the computer's) that it doesn't transcribe. */
  missingLanguages: string[];
  /**
   * It was chosen, and set back to this computer when its key began to send the audio somewhere
   * the User hadn't chosen (a Qwen key for another region, another Deepgram server): choosing it
   * again sends it there.
   */
  chooseAgain: boolean;
  /**
   * It is the route chosen, and the User chose it before it was sent the meeting's words to know
   * (#1031): its audio goes, and the words wait until the User allows them.
   */
  wordsWaiting: boolean;
}

/**
 * The transcription services and the core's revision of what they say. The revision grows with
 * every committed change (a key kept or forgotten, a provider saved or deleted). A list is
 * stamped with the revision it began at, so of two answers the one to keep is the one with the
 * higher revision, whichever was asked first.
 */
export interface TranscriptionServices {
  revision: number;
  services: TranscriptionServiceStatus[];
}

/** A host of decision models other than TypeSafe's Jev, as Settings › Models lists it (#1907). */
export interface DecisionHostStatus {
  host: DecisionHost;
  name: Localized;
  /** "provider": it uses the key of the chat provider `provider` (a catalog id); "own": a key of its own. */
  key: "provider" | "own";
  provider: string | null;
  /** What else it asks for, and what is saved: Cloudflare's account ID, or the Model Studio workspace. */
  account: { kind: "cloudflare-account" | "alibaba-workspace"; value: string | null } | null;
  hasKey: boolean;
  /** Its key and account are there: its models can be chosen. */
  ready: boolean;
  /** Best first. */
  models: { id: string; name: string; maker: string }[];
  /** Where Document text goes, once its account is known. */
  service: ExternalService | null;
  keyUrl: string;
  pricingUrl: string;
}

export interface SetDecisionKeyInput {
  host: DecisionHost;
  /** A new key, for a host with its own; left out to keep the saved one. */
  apiKey?: string;
  /** Cloudflare's account ID or the Model Studio workspace; left out to keep the saved one. */
  account?: string;
}

export interface SetTranscriptionKeyInput {
  route: CloudTranscriptionRoute;
  apiKey: string;
  /** Deepgram's server, where it isn't Deepgram's own: Cloudflare Workers AI's, or the User's. */
  server?: string;
}

/**
 * How the window moves on a device (DESIGN.md, Motion): as the system's own
 * Reduce motion setting says ("system", until the User chooses), on,
 * reduced (movement becomes short fades) or off (every change is instant).
 */
export const MOTION_PREFERENCES = ["system", "on", "reduced", "off"] as const;

export type MotionPreference = (typeof MOTION_PREFERENCES)[number];

/**
 * The window's theme on a device (#1262): as the system's appearance is ("system", the default,
 * followed live), or always light or dark. Documents and pages stay paper-white in both.
 */
export const APPEARANCES = ["system", "light", "dark"] as const;

export type Appearance = (typeof APPEARANCES)[number];

/** Settings that belong to this device and never sync (ADR-0003). */
export interface DeviceSettings {
  /** Width of the left sidebar, in CSS pixels. */
  sidebarWidth: number;
  /** Width of a Note's conversation column, in CSS pixels (#4044). */
  noteColumnWidth: number;
  /** The User hid the sidebar (the shortcut, the button, View menu, or dragging it shut). Its width is kept. */
  sidebarHidden: boolean;
  /** The User dismissed the sidebar's line saying the app runs without its sandbox (#1179). */
  sandboxNoticeDismissed: boolean;
  /** The version whose update card the User closed with ✕ (#1042): a newer one shows again. */
  updateDismissed: string | null;
  /** The app has opened on this device before. */
  openedBefore: boolean;
  /** The "Get started" checklist's progress on this device (see `GettingStarted`). */
  gettingStarted: GettingStarted;
  /**
   * What the User works on, as the first run's setup asked it (#3296), first pick first: it
   * chooses the example made first and Get started's words. Empty: not said.
   */
  work: WorkKind[];
  /** The first run's setup was finished or skipped through on this device: it never shows again. */
  setupFinished: boolean;
  /**
   * Skill scripts may run on this device: on by default, and each run still
   * asks first unless the Skill's scripts always run. Off, Answers aren't
   * offered `run_skill_script` at all, scripts running are stopped, and runs
   * waiting for approval are denied.
   */
  skillScriptsEnabled: boolean;
  /**
   * How long a Skill script may run, in seconds, before it is stopped with
   * every process it started: from `SKILL_SCRIPT_LIMITS.minTimeoutSeconds` to
   * `maxTimeoutSeconds`, `defaultTimeoutSeconds` by default.
   */
  skillScriptTimeoutSeconds: number;
  /**
   * How many times the offer to turn on suggestions as the User writes has
   * shown on this device: it shows at most twice (docs/agents/interaction.md, rule 14).
   */
  suggestionOffers: number;
  /**
   * How many times each tip has shown on this device, by its id: a tip shows at most twice, and
   * a closed or used one is counted as shown twice (docs/agents/interaction.md, rule 14).
   */
  tips: Record<string, number>;
  /** What a Meeting records unless the start block says otherwise: the computer's sound too ("Me and them"), or only the microphone. */
  meetingSystemAudio: boolean;
  /** The connected agent chosen for notes after Stop on this device. */
  meetingNotesAgentId: string | null;
  /** The pairing allowed to answer explicit Call Help requests on this device. */
  meetingCallHelpAgentId: string | null;
  /** The pairing or chat model allowed to prepare a summary during Meetings on this device. */
  meetingSummaryRoute: string | null;
  /**
   * "Keep a meeting's audio" (#687): a Meeting that starts recording while it is on keeps its
   * audio until the User deletes it, instead of for a day. Off by default; turning it on or off
   * leaves Meetings already recorded as they are.
   */
  keepMeetingAudio: boolean;
  /**
   * The source a failed model download's line picked on this device (#1578), leading the others.
   * "auto" by default: the probe orders them.
   */
  modelSource: ModelSourceChoice;
  /**
   * Where meeting audio is transcribed, once the User has chosen: at first run (Change on the
   * Meetings job) or in Settings. Null: not chosen, so this computer, and a first Meeting may
   * ask once cloud routes exist (#141).
   */
  transcriptionRoute: TranscriptionRoute | null;
  /**
   * The decision model that reads each sentence of Check this Note first (#3118), on a host
   * whose key this device holds. "off": none, so the AI model checks every sentence. Null: the
   * User hasn't said, so one reads only where it does by default.
   */
  checkDecisionModel: CheckDecisionModel | "off" | null;
  /**
   * A Meeting or voice memo has been recorded on this device: Home's line that turns on the offers
   * to take notes waits for it. Its name is from when a notice had to be read first; the first
   * recording now starts at once and the core sets it (#3762). Nothing else is turned on with it.
   */
  meetingNoticeAccepted: boolean;
  /**
   * A recording asks, when it starts, whether someone will share their screen, to read it for
   * Answers during the call (ADR-0031).
   */
  meetingScreenAsk: boolean;
  meetingScreenPictureLimit: number;
  /** Settings › Meetings › "Show the call help panel": it appears while a Meeting records. */
  meetingPanel: boolean;
  /** Settings › Meetings › "Keep the panel out of my screen share", where the system honours it. */
  meetingPanelHidden: boolean;
  /** The help buttons' global shortcuts the User changed; the others keep their defaults. */
  meetingHelpKeys: HelpKeys;
  /**
   * Settings › General › "Keep running in the menu bar" (in the tray on Windows and Linux, #189):
   * its icon stays, and closing the window leaves IncarnaMind running. On from a new data folder's
   * first start (#3758); in one an earlier version started, Home's line after the first recording
   * turns it on with the offers for calls.
   */
  keepRunning: boolean;
  /** Settings › General › Notifications: the offer to take notes before a calendar meeting (#207). */
  calendarOffers: boolean;
  /**
   * Settings › General › Notifications: the offer to take notes when a call app takes the
   * microphone (#208). On from a new data folder's first start where calls can be noticed (#3758).
   * In one an earlier version started, Home asks once, after the first recording, to turn it on.
   */
  callOffers: boolean;
  /** The call apps the User turned offers off for ("Don't ask for Zoom"), by id (src/shared/meetingApps.ts). */
  callOffersOff: string[];
  /** How the window moves here (Settings → General → Motion): see `MotionPreference`. */
  motion: MotionPreference;
  /** Light or dark here (Settings → General → Appearance): see `Appearance`. */
  appearance: Appearance;
}

/**
 * How the programs Tools start (Skill scripts) are confined:
 * - "none": not at all; they run as the User, with the User's permissions
 *   (Windows; Linux without bubblewrap).
 * - "os": in the OS sandbox (macOS Seatbelt, Linux bubblewrap): they can't
 *   read the User's home or IncarnaMind's data folder, write only their
 *   working folder, and have no network.
 * - "container": in a container or virtual machine on this computer.
 * - "remote": on another machine (the hosted version).
 */
export type SandboxLevel = "none" | "os" | "container" | "remote";

/**
 * Why the OS sandbox can't start here (Linux, ADR-0025): "missing", the packages it needs that
 * aren't installed; "start", they are, but the system doesn't let an app start one (Ubuntu's
 * AppArmor restriction on user namespaces).
 */
export type SandboxProblem = { kind: "missing"; packages: string[] } | { kind: "start" };

export interface Settings {
  user: UserSettings;
  device: DeviceSettings;
  /** The interface language in effect: the User's choice, or the OS language for "system". */
  language: Language;
  /**
   * How Skill scripts run on this device, found out when the app starts: not
   * a setting. The approval card and Settings say what a script can reach by it.
   */
  scriptSandbox: SandboxLevel;
  /**
   * Why the OS sandbox can't start here, when the User can fix it (Linux): Settings says how,
   * since code then runs neither in it nor on whole files (`run_code`, ADR-0025). Null otherwise.
   */
  sandboxProblem: SandboxProblem | null;
  /**
   * What this copy can record for a Meeting, found out when the app starts:
   * not a setting. "both": the microphone and the computer's sound; "microphone":
   * the microphone only (Linux, for now); "none": nothing (no capture).
   */
  meetingAudio: "both" | "microphone" | "none";
  /**
   * Whether this copy can transcribe a Meeting on this computer with its speech model, found out
   * when the app starts: not a setting. False where the host has no transcriber.
   */
  localTranscription: boolean;
  /**
   * The name the User's edits go under as tracked changes in a Word file
   * (#107): `UserSettings.authorName`, or the name the computer knows them by.
   */
  author: string;
  /** The script Transcripts write Chinese in: `UserSettings.transcriptScript`, or the interface's. */
  chineseScript: ChineseScript;
}

export interface SettingsPatch {
  user?: Partial<UserSettings>;
  device?: Partial<DeviceSettings>;
}
