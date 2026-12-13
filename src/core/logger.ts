/** A value in a log entry. */
export type LogValue = string | number | boolean | null;

/** What a log entry says about its event. Undefined fields are left out. */
export type LogFields = Readonly<Record<string, LogValue | undefined>>;

/**
 * IncarnaMind's log, for working out what went wrong on the User's computer.
 * The desktop app writes it to `logs/` in the data folder (src/main/log.ts).
 *
 * The core logs what happened, never what the User wrote or keeps secret:
 * ids, statuses, kinds and counts. Never Document text or names, Mind
 * content, Questions, Answers, API keys or tokens, nor providers' messages
 * but as `redactMessage` (./redact) leaves them.
 */
export interface Logger {
  /** `event` is a short dotted name, e.g. "document.status". */
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}
