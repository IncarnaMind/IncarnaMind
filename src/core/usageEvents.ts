/**
 * Usage data (#187): every event IncarnaMind can send, and every field of
 * each, in one place. Nothing else can be sent: the core checks each event
 * against this list before it leaves (`parseUsageEvent`), and
 * docs/privacy.md lists the same.
 *
 * A field is one of three kinds, and nothing else:
 * - `oneOf`: one value of a closed list, so no text the User wrote (a
 *   Document's name, a Question, a Folder or Tag name, a path) can fit;
 * - `count`: a whole number, 0 or more, such as a count or a duration;
 * - `flag`: true or false.
 *
 * Events go out only while the User agrees (./usage), under a random install
 * ID, with `COMMON_FIELDS`. The same names will serve the mobile app.
 *
 * Pure module, with no imports but types: the renderer may import it too.
 */
import type {
  AgentClientId,
  ChatProviderKind,
  CitationCheck,
  ConnectorErrorKind,
  DocumentFailureReason,
  DocumentKind,
  ExampleGroup,
  ExportFormat,
  HandedFile,
  ProviderErrorKind,
  WorkKind,
} from "./api";
import type { Language } from "./language";

interface OneOf<V extends string> {
  readonly kind: "one-of";
  readonly values: readonly V[];
}

interface Count {
  readonly kind: "count";
}

interface Flag {
  readonly kind: "flag";
}

export type UsageField = OneOf<string> | Count | Flag;

const oneOf = <const V extends readonly string[]>(values: V): OneOf<V[number]> => ({
  kind: "one-of",
  values,
});
const count: Count = { kind: "count" };
const flag: Flag = { kind: "flag" };

/** True when `List` holds every member of `T` and nothing else: keeps a list here in step with its type. */
type Exactly<List extends readonly string[], T extends string> = [T] extends [List[number]]
  ? [List[number]] extends [T]
    ? true
    : never
  : never;

const LANGUAGES = ["en", "zh-CN"] as const;
const EXAMPLE_GROUPS = ["credit", "papers", "reports", "contracts", "meetings"] as const;
const PROVIDER_KINDS = [
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "qwen",
  "kimi",
  "glm",
  "siliconflow",
  "mistral",
  "xai",
  "openrouter",
  "openai-compatible",
  "ollama",
  "chatgpt",
  "claude-account",
  "copilot",
] as const;
const CITATION_CHECKS = [
  "checking",
  "found",
  "not-found",
  "cant-check",
  "not-checked",
  "unsupported",
  "contradicted",
] as const;
const EXPORT_FORMATS = ["markdown", "docx", "pdf", "source-pack", "html", "share-page"] as const;

/** The Settings pages (src/renderer/src/settingsPages.ts; a test keeps them the same). */
export const SETTINGS_PAGES = [
  "general",
  "ai",
  "meetings",
  "connectors",
  "skills",
  "privacy",
] as const;

const generalSkills = [
  "chronology",
  "cim-red-flags",
  "covenant-summary",
  "credit-memo-outline",
  "deposition-summary",
  "earnings-review",
  "literature-review",
  "mind-to-report",
  "summarise-document",
] as const;
const meetingTemplates = [
  "meeting-board",
  "meeting-client",
  "meeting-interview",
  "meeting-legal",
  "meeting-one-on-one",
  "meeting-sales",
  "meeting-team",
] as const;

export const BUILT_IN_SKILL_NAMES = [...generalSkills, ...meetingTemplates].sort();
export const builtInSkillUsage = (name: string) =>
  generalSkills.find((skill) => skill === name) ??
  (meetingTemplates.some((skill) => skill === name) ? "meeting-template" : "own");

/** Where an error happened, for `error_occurred`. */
const ERROR_AREAS = ["answer", "document", "connector"] as const;
const ANSWER_ERRORS = [
  "auth",
  "api-key-unreadable",
  "model",
  "rate-limit",
  "network",
  "provider",
  "refused",
  "out-of-credit",
  "region",
  "consent-declined",
  "consent-revoked",
  "local-mode",
  "ollama-not-running",
  "data-retention",
  "not-signed-in",
  "plan-limit",
  "blocked",
  "too-long",
  "window-too-small",
  "cost-cap",
  "no-answer",
  "cut-short",
  "cut-short-small-window",
  "unknown",
] as const;
const DOCUMENT_ERRORS = [
  "unreadable",
  "binary",
  "misnamed",
  "password-protected",
  "too-large",
  "picture-unreadable",
  "file-missing",
  "processing-error",
  "pages-unread",
  "forms-unread",
  "app-stopped",
] as const;
const CONNECTOR_ERRORS = [
  "missing-command",
  "missing-secrets",
  "timed-out",
  "stopped",
  "unreachable",
  "key-refused",
  "failed",
] as const;

/** Organize's model, by kind only: never which model, server or provider. */
const ORGANIZE_MODELS = ["chat", "jev", "decision", "auto", "ollama"] as const;

/** A week's model spend in US dollars, as the cost cap's estimate counts it (#1993). */
export const SPEND_RANGES = ["0", "under_1", "1_5", "5_20", "20_50", "over_50"] as const;

/** What paid for a week's model calls (#1993). */
export const SPEND_ROUTES = ["own_key", "subscription_sign_in", "local", "mixed"] as const;

/** The kind of provider of a week's model calls (#1993): never a model's name. */
export const SPEND_PROVIDER_KINDS = [
  "anthropic",
  "openai",
  "google",
  "china",
  "openrouter",
  "ollama",
  "other",
] as const;

/** Each Document format, counted in `documents_added`. */
export const DOCUMENT_FORMATS = [
  "pdf",
  "docx",
  "pptx",
  "xlsx",
  "csv",
  "markdown",
  "text",
  "image",
  "rtf",
  "html",
  "web",
  "transcript",
] as const satisfies readonly DocumentKind[];

export const AI_PROGRAMS = [
  "claude-desktop",
  "claude-code",
  "codex",
  "cursor",
  "vscode",
  "copilot-cli",
  "opencode",
  "openclaw",
  "antigravity",
  "gemini-cli",
  "devin",
  "cline",
  "kilo-code",
  "zed",
  "trae",
  "qoder",
  "codebuddy",
  "qwen-code",
  "kimi-code",
  "workbuddy",
  "minimax-code",
  "other",
] as const satisfies readonly AgentClientId[];

export type AiProgram = (typeof AI_PROGRAMS)[number];

export const CHECK_PROGRAMS = [...AI_PROGRAMS, "in-app"] as const;
export type CheckProgram = (typeof CHECK_PROGRAMS)[number];

export const AI_REQUEST_PLACES = ["note_conversation", "outside_agent"] as const;
export type AiRequestPlace = (typeof AI_REQUEST_PLACES)[number];

export const AI_REQUEST_OUTCOMES = ["answered", "stopped", "failed", "refused"] as const;
export type AiRequestOutcome = (typeof AI_REQUEST_OUTCOMES)[number];

export const CHECK_STARTED_BY = ["button", "conversation", "outside_agent"] as const;
export type CheckStartedBy = (typeof CHECK_STARTED_BY)[number];

/**
 * How a `check_run` ended (#4057):
 * - `"done"`: finished its sentences, including a Check-button run that finished its share while a
 *   conversation held the rest.
 * - `"stopped"`: you stopped the check, or a check in a Note's conversation ended with sentences
 *   still unchecked, for example when your AI checked only the part a question needed; not a failure.
 * - `"failed"`: failed, timed out, or ended partly checked.
 */
export const CHECK_OUTCOMES = ["done", "stopped", "failed"] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

export const CHECK_FIX_WAYS = ["in_app", "check_change", "asked_ai"] as const;
export type CheckFixWay = (typeof CHECK_FIX_WAYS)[number];

export const HANDED_FILE_KINDS = [
  "pptx",
  "xlsx",
  "docx",
  "pdf",
] as const satisfies readonly HandedFile["kind"][];

/** Bucketed so timing cannot single out a Note or Document (#4048). */
export const DURATION_BANDS = ["under_5", "5_15", "15_60", "60_300", "over_300"] as const;
export type DurationBand = (typeof DURATION_BANDS)[number];

/** Bucketed so sentence and verdict counts cannot single out a Note or Document (#4048). */
export const SENTENCE_BANDS = ["0", "1_5", "6_20", "21_50", "over_50"] as const;
export type SentenceBand = (typeof SENTENCE_BANDS)[number];

export const aiProgramOf = (client: string | null | undefined): AiProgram =>
  AI_PROGRAMS.find((each) => each === client) ?? "other";

export function durationBand(durationMs: number): DurationBand {
  const seconds = Math.max(0, durationMs) / 1000;
  if (seconds < 5) return "under_5";
  if (seconds < 15) return "5_15";
  if (seconds < 60) return "15_60";
  if (seconds < 300) return "60_300";
  return "over_300";
}

export function sentenceBand(sentences: number): SentenceBand {
  if (sentences <= 0) return "0";
  if (sentences <= 5) return "1_5";
  if (sentences <= 20) return "6_20";
  if (sentences <= 50) return "21_50";
  return "over_50";
}

// The lists above follow their types: a new kind fails the type-check until it is listed.
const _inStep: [
  Exactly<typeof LANGUAGES, Language>,
  Exactly<typeof EXAMPLE_GROUPS, ExampleGroup>,
  Exactly<typeof PROVIDER_KINDS, ChatProviderKind>,
  Exactly<typeof CITATION_CHECKS, CitationCheck>,
  Exactly<typeof EXPORT_FORMATS, ExportFormat>,
  Exactly<typeof ANSWER_ERRORS, ProviderErrorKind>,
  Exactly<typeof DOCUMENT_ERRORS, DocumentFailureReason>,
  Exactly<typeof CONNECTOR_ERRORS, ConnectorErrorKind>,
  Exactly<typeof DOCUMENT_FORMATS, DocumentKind>,
  Exactly<typeof AI_PROGRAMS, AgentClientId>,
  Exactly<typeof HANDED_FILE_KINDS, HandedFile["kind"]>,
] = [true, true, true, true, true, true, true, true, true, true, true];
void _inStep;

/**
 * Every event, and its fields. Every field is required. Events marked in
 * `UI_USAGE_EVENTS` come from the interface; the core sends the others.
 */
export const USAGE_EVENTS = {
  /** IncarnaMind started. `language`: the interface language. */
  app_opened: { language: oneOf(LANGUAGES) },
  /**
   * What the User works on, as the first run's setup asked it (#3296): one flag per kind, set
   * for each one picked. Sent once, on "Send and continue" (`createUsageData().sendWorkPicked`).
   */
  work_picked: {
    finance: flag,
    legal: flag,
    research: flag,
    reports: flag,
    meetings: flag,
    other: flag,
  },
  example_opened: { group: oneOf(EXAMPLE_GROUPS) },
  /** The User made a Mind (not the example Mind). */
  mind_created: {},
  /** An Answer started: the kind of provider of its model, and whether the model runs on this computer. */
  question_asked: { provider: oneOf(PROVIDER_KINDS), local: flag },
  /** An Answer finished or was stopped: how long it took, and its Citations by check. */
  answer_finished: {
    outcome: oneOf(["done", "stopped"]),
    duration_ms: count,
    citations: count,
    found: count,
    not_found: count,
    cant_check: count,
  },
  /**
   * A completed week with a model call in it, sent while usage data is on:
   * about what the week's models cost (a range of the cost record's own
   * estimate, not a provider's bill), the kind of route that paid, and how
   * many Answers were started and how many checks there were (#1993). Never a
   * model's name, a Question or a Document.
   */
  model_spend_week: {
    spend_range: oneOf(SPEND_RANGES),
    route: oneOf(SPEND_ROUTES),
    provider_kind: oneOf(SPEND_PROVIDER_KINDS),
    questions: count,
    checks: count,
  },
  /** The User opened a Citation's card: its check. */
  citation_opened: { check: oneOf(CITATION_CHECKS) },
  /**
   * The User added files: how many became new Documents, how many were in
   * already, how many couldn't be added, and the new ones by format.
   */
  documents_added: {
    documents: count,
    already_added: count,
    skipped: count,
    pdf: count,
    docx: count,
    pptx: count,
    xlsx: count,
    csv: count,
    markdown: count,
    text: count,
    image: count,
    rtf: count,
    html: count,
    web: count,
    transcript: count,
  },
  /** The User linked a folder. */
  folder_linked: {},
  /** The User ran Organize: on how many Documents, whether on all of them, and the kind of model. */
  organize_run: { documents: count, all: flag, model: oneOf(ORGANIZE_MODELS) },
  /** The User exported a Mind or their own AI saved a Word file (`save_as_word`): the format, and whether Questions were included. */
  mind_exported: { format: oneOf(EXPORT_FORMATS), questions: flag },
  /**
   * An Answer used a Connector, once per Connector and Answer: whether it is
   * remote. Every Connector is the User's own, so nothing names it.
   */
  connector_used: { remote: flag },
  /**
   * The seven built-in meeting templates share a value so usage data does not identify the kind of call.
   */
  skill_used: { skill: oneOf([...generalSkills, "meeting-template", "own"]), forced: flag },
  /** Something failed: where, and the kind of error. Never its message. */
  error_occurred: {
    area: oneOf(ERROR_AREAS),
    kind: oneOf([...ANSWER_ERRORS, ...DOCUMENT_ERRORS, ...CONNECTOR_ERRORS]),
  },
  /** The User opened a Settings page. */
  settings_page_viewed: { page: oneOf(SETTINGS_PAGES) },
  /** The User set up a connection for one of their own AI programs. */
  ai_connected: { program: oneOf(AI_PROGRAMS) },
  /**
   * An own-AI request ended. For an outside AI, a run of Tool calls ends after two minutes with no
   * call, when the AI's last connection closes, when the pairing is disconnected, or when a new
   * request from a link is read (#4048).
   */
  ai_request_ended: {
    where: oneOf(AI_REQUEST_PLACES),
    program: oneOf(AI_PROGRAMS),
    outcome: oneOf(AI_REQUEST_OUTCOMES),
    duration: oneOf(DURATION_BANDS),
    wrote_note: flag,
    made_note: flag,
    carried_citations: flag,
  },
  /**
   * A check the User or their AI started ran or failed (including a started check that fails before
   * any sentence reaches the model, with `sentences: "0"` and `outcome: "failed"`). Never sent for
   * background contradiction watches, automatic checks on handed-over files, reading results, or a
   * check that finds nothing new to check (#4048).
   */
  check_run: {
    started_by: oneOf(CHECK_STARTED_BY),
    program: oneOf(CHECK_PROGRAMS),
    sentences: oneOf(SENTENCE_BANDS),
    /**
     * `"done"`: finished its sentences, including a Check-button run that finished its share while
     * a conversation held the rest; `"stopped"`: you stopped the check, or a check in a Note's
     * conversation ended with sentences still unchecked, for example when your AI checked only the
     * part a question needed; not a failure; `"failed"`: failed, timed out, or ended partly checked.
     */
    outcome: oneOf(CHECK_OUTCOMES),
    duration: oneOf(DURATION_BANDS),
    supported: oneOf(SENTENCE_BANDS),
    contradicted: oneOf(SENTENCE_BANDS),
    unsupported: oneOf(SENTENCE_BANDS),
    not_found: oneOf(SENTENCE_BANDS),
    not_checked: oneOf(SENTENCE_BANDS),
  },
  /** The User read a check mark's card (shown for two seconds, once per mark in a window session). */
  check_mark_opened: {},
  /**
   * A fix from a check result actually landed: in the app (`in_app`), accepting the change that
   * came with a check (`check_change`), or a change asked of the User's own AI landing (`asked_ai`).
   * Never sent when nothing was written, or when a change was refused or declined (#4048).
   */
  check_fix_applied: {
    way: oneOf(CHECK_FIX_WAYS),
  },
  /** An AI handed over a file to the Library; `save_as_word` is covered by `mind_exported`. */
  file_handed_over: {
    kind: oneOf(HANDED_FILE_KINDS),
    from: oneOf(AI_REQUEST_PLACES),
  },
} as const satisfies Readonly<Record<string, Readonly<Record<string, UsageField>>>>;

// `work_picked` has one flag for each kind of work, and nothing else.
type WorkFlag = keyof (typeof USAGE_EVENTS)["work_picked"];
const _workInStep: [WorkFlag] extends [WorkKind]
  ? [WorkKind] extends [WorkFlag]
    ? true
    : never
  : never = true;
void _workInStep;

/** The events the interface sends (`CoreApi.recordUsage`); the core sends the others itself. */
export const UI_USAGE_EVENTS = [
  "example_opened",
  "citation_opened",
  "settings_page_viewed",
  "check_mark_opened",
  "check_fix_applied",
] as const satisfies readonly (keyof typeof USAGE_EVENTS)[];

/**
 * Sent with every event, set by the core, never by a caller:
 * - `app_version`: this build's version, the only value accepted;
 * - `os` and `arch`: the operating system and processor family, "other"
 *   for any the app isn't built for;
 * - `build`: "tester" for a test build (for invited testers), otherwise "release".
 */
export const COMMON_FIELDS = {
  app_version: { kind: "app-version" },
  os: oneOf(["darwin", "win32", "linux", "other"]),
  arch: oneOf(["arm64", "x64", "other"]),
  build: oneOf(["release", "tester"]),
} as const;

/**
 * Added to every event by the desktop app's sender (src/main/usageAnalytics.ts)
 * and PostHog's SDK, the same for every event and every install:
 * - `$process_person_profile: false`: no person profile is made;
 * - `$geoip_disable: true`: no location is looked up;
 * - `$ip: "0.0.0.0"`: stored instead of the connection's IP address, which
 *   PostHog would otherwise fill in (it does for a missing or null `$ip`);
 * - `$lib` and `$lib_version`: the SDK's name and version.
 */
export const SENDER_FIELDS = [
  "$process_person_profile",
  "$geoip_disable",
  "$ip",
  "$lib",
  "$lib_version",
] as const;

export type UsageEventName = keyof typeof USAGE_EVENTS;
export type UiUsageEventName = (typeof UI_USAGE_EVENTS)[number];

type FieldValue<F> =
  F extends OneOf<infer V> ? V : F extends Count ? number : F extends Flag ? boolean : never;

/** An event's fields, as the type-checker enforces them: no free text fits. */
export type UsageEventFields<E extends UsageEventName> = {
  -readonly [K in keyof (typeof USAGE_EVENTS)[E]]: FieldValue<(typeof USAGE_EVENTS)[E][K]>;
};

/** One event, with its fields. */
export type UsageEvent = {
  [E in UsageEventName]: { event: E; fields: UsageEventFields<E> };
}[UsageEventName];

/** An event the interface sends. */
export type UiUsageEvent = Extract<UsageEvent, { event: UiUsageEventName }>;

/** A field's value as sent: one of a list's values, a count or a flag. */
export type UsageValue = string | number | boolean;

/** The largest count accepted: anything bigger is a bug, not a count. */
const MAX_COUNT = 1_000_000_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The reason `value` doesn't fit `field`, or null when it does. */
function misfit(field: UsageField, value: unknown): string | null {
  switch (field.kind) {
    case "one-of":
      return typeof value === "string" && field.values.includes(value)
        ? null
        : `must be one of ${field.values.join(", ")}`;
    case "count":
      return typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= MAX_COUNT
        ? null
        : "must be a whole number, 0 or more";
    case "flag":
      return typeof value === "boolean" ? null : "must be true or false";
  }
}

export class InvalidUsageEventError extends Error {
  override name = "InvalidUsageEventError";
}

const isUsageEventName = (value: unknown): value is UsageEventName =>
  typeof value === "string" && Object.hasOwn(USAGE_EVENTS, value);

/**
 * Checks an event against the catalog at runtime: a known event, an object
 * with exactly its fields, each of the right kind. Returns a copy holding only
 * those fields; throws `InvalidUsageEventError` otherwise.
 */
export function parseUsageEvent(event: unknown, fields: unknown): UsageEvent {
  if (!isUsageEventName(event)) throw new InvalidUsageEventError(`Unknown usage event "${event}".`);
  if (!isRecord(fields)) throw new InvalidUsageEventError(`"${event}" needs an object of fields.`);
  const declared: Readonly<Record<string, UsageField>> = USAGE_EVENTS[event];
  for (const key of Object.keys(fields)) {
    if (!Object.hasOwn(declared, key)) {
      throw new InvalidUsageEventError(`"${event}" has no field "${key}".`);
    }
  }
  const parsed: Record<string, UsageValue> = {};
  for (const [key, field] of Object.entries(declared)) {
    const value = fields[key];
    const problem = misfit(field, value);
    if (problem) throw new InvalidUsageEventError(`"${event}.${key}" ${problem}.`);
    parsed[key] = value as UsageValue;
  }
  return { event, fields: parsed } as UsageEvent;
}

/** The common fields, checked: `appVersion` is the only version accepted. */
export function parseCommonFields(
  appVersion: string,
  fields: Record<string, unknown>,
): Record<keyof typeof COMMON_FIELDS, UsageValue> {
  const parsed: Record<string, UsageValue> = {};
  for (const [key, field] of Object.entries(COMMON_FIELDS)) {
    const value = fields[key];
    const problem =
      field.kind === "app-version"
        ? value === appVersion
          ? null
          : "must be this build's version"
        : misfit(field, value);
    if (problem) throw new InvalidUsageEventError(`"${key}" ${problem}.`);
    parsed[key] = value as UsageValue;
  }
  return parsed as Record<keyof typeof COMMON_FIELDS, UsageValue>;
}
