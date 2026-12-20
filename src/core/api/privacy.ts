import type { CommandId, CommandTarget } from "../../shared/commands";
import type { ErrorWording } from "../errors";
import type { ExternalService } from "./providers";

/**
 * Network traffic that carries no User content: it needs no consent, and the
 * Privacy page lists it. The UI names and describes each one
 * (`privacy.traffic.<id>`). Features register theirs; later tickets add ids.
 * - "update-check": asks GitHub Releases for a newer version, when IncarnaMind starts.
 * - "embedding-model": downloads the built-in embedding model's files, once.
 * - "reranking-model": downloads the built-in reranking model's files, once,
 *   when the first Documents are ready to search, unless reranking is off or
 *   uses a service.
 * - "text-recognition-model": downloads the built-in text recognition
 *   model's files (#397), once, when the first scanned page needs reading.
 * - "transcription-model": downloads the speech-to-text model and Silero VAD,
 *   once, when a Meeting is first transcribed on this computer (#136), and the
 *   two models that tell its speakers apart (#138), when one is first recorded.
 * - "python-runtime": downloads IncarnaMind's own Python for analyses on whole files, once,
 *   the first time one runs Python (ADR-0025), from the release this build came from.
 * - "model-source-modelscope", "model-source-hf-mirror", "model-source-copy": where else a
 *   built-in model's files may come from when Hugging Face doesn't give them (#1578):
 *   IncarnaMind's copy on ModelScope (whose front page the probe asks whenever a model
 *   downloads), hf-mirror.com, and IncarnaMind's own copy on Cloudflare R2, once it exists.
 * - "ollama-pull": Ollama downloads a model from its registry, when the User picks local models.
 * - "chatgpt-sign-in": Sign in with ChatGPT, refreshing it, signing out, and
 *   reading OpenAI's signing keys; listed once the User has signed in.
 * - "claude-sign-in": signing in with a Claude account and refreshing it;
 *   listed once the User has started signing in.
 * - "copilot-sign-in": signing in with GitHub for Copilot, renewing it, and
 *   reading the account's name and the plan's models; listed once the User
 *   has started signing in.
 * - "usage-data": anonymous product events (src/core/usageEvents.ts), only
 *   while the User agrees, and only from a copy built with an analytics
 *   project (see `PrivacySettings.usageData`).
 */
export const networkTrafficIds = [
  "update-check",
  "embedding-model",
  "reranking-model",
  "text-recognition-model",
  "transcription-model",
  "python-runtime",
  "model-source-modelscope",
  "model-source-hf-mirror",
  "model-source-copy",
  "ollama-pull",
  "chatgpt-sign-in",
  "claude-sign-in",
  "copilot-sign-in",
  "usage-data",
] as const;

export type NetworkTrafficId = (typeof networkTrafficIds)[number];

export interface NetworkTraffic {
  id: NetworkTrafficId;
  /** Where it goes. */
  service: ExternalService;
  /** False while the User has turned it off, e.g. automatic update checks. */
  enabled: boolean;
}

/**
 * Usage data (#187): anonymous product events, such as "a Question was asked
 * with a local model", never the User's files, Questions or Answers. Every
 * event and field is listed in src/core/usageEvents.ts.
 */
export interface UsageDataSettings {
  /**
   * Whether this copy of IncarnaMind can send usage data: only a build made
   * with an analytics project can. Without one, nothing is sent or asked.
   */
  available: boolean;
  /** Usage data is being sent now. */
  enabled: boolean;
  /**
   * A test build (for invited testers): usage data is on until the User turns it off,
   * and the first run says so. Otherwise it is off until the User agrees.
   */
  testerBuild: boolean;
  /**
   * The User has answered the first run's question about usage data (in a
   * test build, closed its notice), or chosen on the Privacy page.
   */
  asked: boolean;
  /** Local mode ("Keep everything on this computer") is on, which keeps usage data off. */
  localMode: boolean;
}

/** The privacy choices on this device. */
export interface PrivacySettings {
  crashReports: {
    /**
     * Whether this copy of IncarnaMind can send crash reports: only a build
     * made with a crash-report address (a Sentry DSN) can. Without one, they
     * aren't offered.
     */
    available: boolean;
    /** The User opted in to sending scrubbed crash reports. Off by default. */
    enabled: boolean;
  };
  /** IncarnaMind checks GitHub Releases for a new version when it starts. On by default. */
  automaticUpdateChecks: boolean;
  usageData: UsageDataSettings;
}

/** The choices to change; the others are kept. */
export interface PrivacySettingsPatch {
  crashReports?: boolean;
  automaticUpdateChecks?: boolean;
  /**
   * Sends usage data, or stops at once, dropping what is queued. Either
   * answers the first run's question. Refused if this copy can't send usage
   * data, and turning it on while local mode is on.
   */
  usageData?: boolean;
}

/**
 * What the AI put into a Mind, or proposed and the User turned down. A new kind
 * is a change here, in `src/core/aiUse.ts` and in docs/privacy.md.
 */
export const aiUseKinds = [
  /** An Answer added to a note ("Add to note", #201). */
  "answer-added",
  /** A writing suggestion accepted as the User writes (#282). */
  "suggestion-accepted",
  /** One Block of a change the assistant proposed, accepted (#202). */
  "assistant-change-accepted",
  /** One Block of a change the assistant proposed, rejected (#202). Nothing was inserted. */
  "assistant-change-rejected",
  /** A change from Edit with AI accepted (#93). */
  "edit-with-ai-accepted",
  /** A comparison table from Compare Documents accepted (#98). */
  "comparison-table-accepted",
  /** A change an outside agent proposed, accepted (#352): recorded with the agent's name. */
  "outside-agent-change-accepted",
  /** A sentence of the Mind's checked against the Documents (#906): its model gave a verdict. */
  "sentence-checked",
  /** A sentence of the Mind's whose check a model replied to, left Not checked (#2897). */
  "sentence-asked",
  /** A reply written by the User's own AI in a Note without changing the Note (#4303). */
  "answer",
  /** A Document search completed by the User's own AI for this Note (#4303). */
  "search-documents",
  /** A Note conversation request that ran with the User's Documents laid out as files (#4392). */
  "documents-readable",
  /** A web search completed by the User's own AI for this Note (#4303). */
  "search-web",
] as const;

export type AiUseKind = (typeof aiUseKinds)[number];

/**
 * What became of an insertion, as far as the record can tell. `kept`: its Blocks
 * are in the Mind as inserted; `edited`: the User changed their text, or some
 * but not all are gone; `deleted`: all are gone; `rejected`: proposed, never inserted.
 */
export const aiUseOutcomes = ["kept", "edited", "deleted", "rejected"] as const;

export type AiUseOutcome = (typeof aiUseOutcomes)[number];

/**
 * One AI insertion. It holds no text: the record is about how the AI was
 * used, and stays on this computer whatever the usage-data setting (ADR-0014).
 */
export interface AiUseEntry {
  id: string;
  mindId: string;
  kind: AiUseKind;
  outcome: AiUseOutcome;
  /** The model that wrote it; null when it isn't known. */
  providerId: string | null;
  modelId: string | null;
  /** The outside agent that wrote it, by its name then (#352); null for IncarnaMind's own AI. */
  agent: string | null;
  /** Check run request id matching `claimCheck.request` for sentence checks (#4303). */
  checkRequest?: string | null;
  /** How much the AI wrote, in characters. */
  characters: number;
  /** The Blocks it made, by their stable ids; none for a rejected proposal, a suggestion or a check. */
  blockIds: string[];
  /** When the User accepted or rejected it, ISO 8601 UTC. */
  occurredAt: string;
}

export interface RecordAiUseInput {
  mindId: string;
  kind: AiUseKind;
  providerId?: string | null;
  modelId?: string | null;
  /** The outside agent that wrote it (`AiUseEntry.agent`). */
  agent?: string | null;
  /** Check run request id matching `claimCheck.request` for sentence checks (#4303). */
  checkRequest?: string | null;
  characters: number;
  /**
   * The Blocks the insertion made, already in the Mind (send the Mind's update
   * first). Their later edits and deletions update the entry's outcome.
   */
  blockIds?: string[];
  /** Defaults to now. */
  occurredAt?: string;
}

export interface AiUseStatus {
  /** How many entries the record holds. */
  entries: number;
}

/** What `clearAiUse` removed; `restoreAiUse` takes it back. */
export interface AiUseCleared {
  clearedAt: string;
  count: number;
}

/** The model Jev requests name unless the User changes it: TypeSafe's latest stable Jev. */
export const JEV_DEFAULT_MODEL = "jev-latest";

/**
 * Where Jev's probability that a Tag applies counts as unsure. Below `low` the
 * Tag isn't applied; from `low` up to (not including) `high` it is applied and
 * marked "needs review"; from `high` it is applied. 0 < low ≤ high ≤ 1.
 */
export interface JevReviewBand {
  low: number;
  high: number;
}

export const JEV_DEFAULT_REVIEW_BAND: Readonly<JevReviewBand> = { low: 0.35, high: 0.65 };

/**
 * TypeSafe Jev as set up on this device by an earlier version, which tagged Documents with it.
 * Nothing sends to it now: its settings and key stay until the User removes them.
 */
export interface JevSettings {
  enabled: boolean;
  /** Whether its key can be read on this device. Keys live in the keychain, never in the database. */
  hasApiKey: boolean;
  /** A Jev-compatible server's base URL, or null for TypeSafe's hosted Jev. */
  endpoint: string | null;
  /** The model each request names, e.g. "jev-latest". */
  model: string;
  reviewBand: JevReviewBand;
  /** The service its key was saved for, or null when the server runs on this computer. */
  service: ExternalService | null;
}

export interface SaveJevSettingsInput {
  /** A new key. Leave it out to keep the stored one; the first save needs one. */
  apiKey?: string;
  /**
   * A Jev-compatible server's base URL, e.g. "https://jev.example.com"
   * (requests go to its `/v1/systemone`). Null or empty: TypeSafe's hosted
   * Jev. Left out: unchanged.
   */
  endpoint?: string | null;
  /** Null or empty: "jev-latest". Left out: unchanged. */
  model?: string | null;
  /** Left out: unchanged (at first, `JEV_DEFAULT_REVIEW_BAND`). */
  reviewBand?: JevReviewBand;
}

/**
 * What an approval card named the Answer read (#2240).
 */
export interface ApprovalReadText {
  /** One entry per Document, by its id: two Documents with one name are two. */
  documents: string[];
  /** Web pages read, by host, one entry for each page. */
  webPages: string[];
  /** Pages whose title alone was seen, by host, one entry for each page. */
  webPageTitles: string[];
  /** Web search's results, Find sources' included. */
  webSearchResults: boolean;
  /** One entry per Connector whose results the Answer read, by its id. */
  connectors: string[];
  /** A Skill script's or an Analysis's output. */
  scriptOutput: boolean;
  transcript: boolean;
  /** Some text the kinds here cannot name. */
  otherText: boolean;
}

/** Where an Effect happens. "anywhere" when IncarnaMind can't tell, e.g. for an unconfined script. */
export type EffectScope =
  | { kind: "documents" } // IncarnaMind's index of the User's Documents
  | { kind: "skill"; skillId: string } // a Skill's own folder
  | { kind: "folder"; path: string } // absolute; covers what is inside
  | { kind: "service"; serviceId: string; name: string } // an external service, as consent names it
  | { kind: "host"; host: string } // a web host
  | { kind: "mind"; mindId: string } // one of the User's Minds
  // Code in a sandbox, with no network: an Analysis in the app's (inputs only, ADR-0023) or run_code
  // in the OS's (copies of the Documents given and the system's own files, writing only its own
  // folder, ADR-0025).
  | { kind: "sandbox" }
  | { kind: "library" } // the Library: its Documents' names, Folders and Tags, Recently deleted
  | { kind: "output" } // the Output location, the folder the User chose for new files
  | { kind: "anywhere" };

/**
 * An Effect (CONTEXT.md): something a Tool call can do beyond the
 * conversation it is part of, and where. Whether a call asks the User first
 * depends on its Effects, and on the User's policy for it.
 */
export interface Effect {
  /**
   * "read": takes data in. "write": changes something. "execute": runs code
   * on this computer. "network": sends data off this computer.
   */
  action: "read" | "write" | "execute" | "network";
  scope: EffectScope;
}

/** A Folder or Tag the commands of a Run made, left in place by their Undo: the User filed things in it since. */
export interface CommandKept {
  kind: "folder" | "tag";
  name: string;
}

/** What `undoCommands` took back (#1110). */
export interface CommandsUndone {
  /** The Folders and Tags the Run made that its Undo left in place, from every try so far. */
  kept: CommandKept[];
  /**
   * Why some of its changes weren't taken back, each in English; null: all of them were.
   * `again`: trying again may take back the rest, once the User fixed the cause (restored a
   * Document, say). False once a try again took back nothing more.
   */
  failed: { reasons: string[]; again: boolean } | null;
}

/**
 * A command of the window's list the assistant runs (#1421), sent to the window whose Question
 * asked for it: that window runs it as ⌘K does, on `targets` (none: the window in front), and
 * answers with `answerWindowCommand`.
 */
export interface WindowCommandRequest {
  requestId: string;
  answerId: string;
  toolCallId: string;
  /** The Run the call is part of: a change the window's Undo takes back goes with its other changes. */
  run: string;
  command: CommandId;
  /** What it acts on. */
  targets: { kind: CommandTarget; id: string }[];
  /** The page of the one Document in `targets` that the User names as a source, when they name one (#1554). */
  page?: number;
  /** The Note the Question was asked from, which a command with no `targets` acts on; null: none. */
  mindId: string | null;
  /** The window whose Question it is, which alone runs it. */
  clientId: string;
}

/** How a window command ended: run (`changed`: its Undo takes something back), or not. */
export type WindowCommandEnd =
  | { ran: true; changed: boolean }
  | { ran: false; why: string; wording: ErrorWording | null };

/**
 * What the window says of a command it was asked to run: that it started, as soon as it has, and
 * then how it ended; or only how it ended, when it couldn't start. Why it didn't run is in English
 * for the model and in the interface's words (`wording`) where the window has them.
 */
export type WindowCommandResult = WindowCommandEnd | { started: true };
