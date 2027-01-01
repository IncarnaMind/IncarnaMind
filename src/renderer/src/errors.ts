import type { ProviderError, ProviderErrorKind } from "../../core/api";
import {
  type ErrorWording,
  InvalidInputError,
  SecretsFileDamagedError,
  TranslatableError,
} from "../../core/errors";
import { MAX_MESSAGE_LENGTH, redactSecrets } from "../../core/redact";
import { errorPathOf, takePath, takeWording } from "../../shared/errorWording";
import { type MessageKey, type MessageParams, translate } from "../../shared/i18n";
import { saveFailureReason, systemErrorPath, systemReason } from "../../shared/systemReasons";

/**
 * What a failure says, split between the notice's line, its "Details" in plain words
 * (`errorDetails`) and the log: the core's own sentence, its wording for the interface language,
 * plain words when the sentence is the system's code, and what was being done.
 */
export interface ErrorDescription {
  /** The sentence the error carries, without Electron's wrapping, its class name or a stack. */
  message: string;
  /** The sentence as a key of the dictionary, when the core gave one (#627). */
  wording: ErrorWording | null;
  /** Plain words, in the dictionary, for a failure of the system's (a full disk, a name too long). */
  reason: MessageKey | null;
  /** The real file or folder path the failure itself reports; null when absent (never guessed). */
  path: string | null;
  /** The error class name, when known, for classifying typed failures that crossed IPC. */
  className: string | null;
  /**
   * The core call that failed ("renameDocument"), for saying what was tried in words
   * (`errorDoing`); null for a failure that never crossed the bridge. Never shown as it is.
   */
  call: string | null;
  /**
   * The call, the error's class, its sentence, its stack and its cause, for the log, never the
   * screen: a method's or a class's name says nothing to the User.
   */
  log: string;
  /**
   * This window's own code threw a TypeError, ReferenceError and the like: its sentence names
   * code, so the notice shows the plain Problem instead (#2823).
   */
  programError: boolean;
  /** A call to a method the core doesn't have: a restart loads the window and the main process together. */
  stale: boolean;
  /** Direct, causeless `InvalidInputError` with a wording (not wrapped, no cause) (#822). */
  directInvalidInput: boolean;
}

/** The failures this window's own code raises, whose sentences name code rather than what happened. */
const PROGRAM_FAILURE = /^(?:TypeError|ReferenceError|RangeError|SyntaxError)$/;

/** A call to a method that isn't there, which a restart fixes when the window and the main process differ. */
const MISSING_METHOD = /\bis not a function\b/;

/**
 * Electron rejects a call to the main process with the error written out:
 * "Error invoking remote method 'core:x': InvalidInputError: …".
 */
const IPC_WRAPPING = /^Error invoking remote method '([^']*)': ([\s\S]*)$/;
const CLASS_NAME = /^(\w*Error): ([\s\S]*)$/;
/** A line of a stack, which a message may carry when someone wrote the stack into it. */
const STACK_FROM = /\r?\n\s+at\s[\s\S]*$/;

/**
 * Takes a failure apart. This is the one place the wrapping Electron puts around an error from the
 * core is taken off, so no notice or line shows it.
 */
export function describeError(error: unknown): ErrorDescription {
  const text = error instanceof Error ? error.message : String(error);
  const wrapped = IPC_WRAPPING.exec(text);
  const inner = wrapped ? (wrapped[2] ?? "") : text;
  const named = CLASS_NAME.exec(inner);
  const className = (named ? named[1] : error instanceof Error ? error.name : null) ?? null;
  const taken = takeWording(named ? (named[2] ?? "") : inner);
  const takenPath = takePath(taken.sentence);
  const { sentence } = takenPath;
  // One thrown in this window never crossed from the main process, so its wording is still on it.
  const wording =
    error instanceof TranslatableError && error.wording ? error.wording : taken.wording;
  const message = sentence.replace(STACK_FROM, "").trim();
  const reason = systemReason(message);
  const path = errorPathOf(error) ?? takenPath.path ?? systemErrorPath(message);
  const call = /^core:(\w+)$/.exec(wrapped?.[1] ?? "")?.[1] ?? null;
  const said = `${className || "Error"}: ${message}`;
  const programError =
    !wrapped &&
    wording === null &&
    reason === null &&
    error instanceof Error &&
    PROGRAM_FAILURE.test(error.name);
  const stale = programError && error instanceof TypeError && MISSING_METHOD.test(message);
  const hasCause = error instanceof Error && error.cause !== undefined;
  const cause = hasCause
    ? `\nCaused by: ${error.cause instanceof Error ? error.cause.message : String(error.cause)}`
    : "";
  const directInvalidInput =
    !hasCause &&
    ((wrapped !== null &&
      call !== null &&
      error instanceof Error &&
      error.name === "Error" &&
      named?.[1] === "InvalidInputError" &&
      taken.wording !== null &&
      !STACK_FROM.test(sentence) &&
      message === translate("en", taken.wording.key, taken.wording.values)) ||
      (error instanceof InvalidInputError && error.wording !== null));
  const stack = programError && error instanceof Error && error.stack ? `\n${error.stack}` : "";
  return {
    message,
    wording,
    reason,
    path,
    className,
    call,
    log: (wrapped?.[1] ? `${wrapped[1]}\n${said}` : said) + stack + cause,
    programError,
    stale,
    directInvalidInput,
  };
}

/** What an error from the core says, in the interface language, for a line that has no room for more. */
export function errorMessage(
  error: unknown,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  const { message, wording, reason, programError } = describeError(error);
  if (programError) return t("error.action.plain");
  if (wording) return t(wording.key, wording.values);
  return reason ? t(reason) : message;
}

/**
 * Why a file couldn't be saved, opened, or revealed, in the few words a line after
 * "Couldn't save:" has room for: the short save reason for a system failure, else `errorMessage`.
 */
export function saveErrorMessage(
  error: unknown,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  const { message, wording, programError } = describeError(error);
  if (programError) return t("error.action.plain");
  if (wording) return t(wording.key, wording.values);
  const reason = saveFailureReason(message);
  return reason ? t(reason.key, reason.values) : message;
}

const SETTING_SAVE_PATH_KEYS: Partial<Record<MessageKey, MessageKey>> = {
  "error.system.notAllowed": "settings.saveFailed.notAllowed",
  "error.system.full": "settings.saveFailed.full",
  "error.system.busy": "settings.saveFailed.busy",
  "error.system.fileBusy": "settings.saveFailed.busy",
  "error.system.diskError": "settings.saveFailed.diskError",
  "error.system.gone": "settings.saveFailed.gone",
  "error.system.dataFolder": "settings.saveFailed.dataFolder",
  "error.system.corrupt": "settings.saveFailed.corrupt",
};

/**
 * Why a setting wasn't saved, in one plain line under its row (#2008): names the setting, and
 * the real file or folder path when the failure itself carries one (never guessed).
 */
export function settingSaveMessage(
  error: unknown,
  setting: string,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  const { message, wording, reason, path, className, programError } = describeError(error);
  if (wording) return t(wording.key, wording.values);
  if (path) {
    const key =
      (reason ? SETTING_SAVE_PATH_KEYS[reason] : undefined) ??
      (error instanceof SecretsFileDamagedError || className === "SecretsFileDamagedError"
        ? "settings.saveFailed.corrupt"
        : "settings.saveFailed.path");
    return t(key, { setting, path });
  }
  if (programError) {
    return t("settings.saveFailed.reason", { setting, reason: t("error.action.plain") });
  }
  const detail = reason ? t(reason) : message;
  return detail
    ? t("settings.saveFailed.reason", { setting, reason: detail })
    : t("settings.saveFailed.plain", { setting });
}

function providerErrorKindKey(kind: ProviderErrorKind): MessageKey {
  switch (kind) {
    case "unknown":
    case "data-retention":
      return "error.action.plain";
    case "not-signed-in":
    case "plan-limit":
    case "blocked":
      return `chatgpt.test.${kind}`;
    case "window-too-small":
      return "providers.test.too-long";
    case "cut-short-small-window":
      return "providers.test.cut-short";
    default:
      return `providers.test.${kind}`;
  }
}

/** What a provider's error says, always in the interface language. */
export function providerErrorText(
  error: ProviderError,
  t: (key: MessageKey, params?: MessageParams) => string,
): string {
  return error.wording
    ? t(error.wording.key, error.wording.values)
    : t(providerErrorKindKey(error.kind));
}

/**
 * A service's own refusal words for an unknown error, marked as theirs: first line only, secrets
 * taken out, cut to `MAX_MESSAGE_LENGTH`. Returns undefined when there is nothing to quote.
 */
export function serviceSaidText(
  message: string | null | undefined,
  t: (key: MessageKey, params?: MessageParams) => string,
): string | undefined {
  if (!message) return undefined;
  const firstLine = message.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!firstLine) return undefined;
  const safe = redactSecrets(firstLine);
  const words =
    safe.length > MAX_MESSAGE_LENGTH ? `${safe.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : safe;
  return t("error.serviceSaid", { words });
}
