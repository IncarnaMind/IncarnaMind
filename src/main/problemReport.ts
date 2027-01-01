/**
 * The text of a problem report: what the User attaches to the feedback form when something went
 * wrong. It promises to hold none of their text and no file names, and an error's message can
 * quote either without a mark around it, so nothing is searched for and taken out: a line keeps
 * only what the app itself could have written. That is numbers, ids, error codes, places in its
 * own code, and words its own code holds.
 */
import { clientDefinition } from "../core/agents/clients";
import type { Language } from "../core/language";
import { redactSecrets } from "../core/redact";
import { formatFullDateTime } from "../shared/dates";
import { type MessageKey, translate } from "../shared/i18n";
import { unitsOf } from "../shared/i18n/join";
import type { Scrubber } from "./crashScrubber";
import type { ProgramSeen } from "./programsSeen";

/** Stands for whatever isn't provably the app's own. */
export const LEFT_OUT = "[…]";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LOG_BYTES = 1024 * 1024;

const LINE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) (INFO |WARN |ERROR) ([A-Za-z][\w.-]*)(.*)$/;
const FIELD = / ([A-Za-z][\w.-]{0,39})=(?:("(?:[^"\\]|\\.)*")|(\S*))/gy;
const PLAIN_VALUE =
  /^(?:-?\d+(?:\.\d+)?|v?\d+(?:\.\d+){1,2}(?:-[a-z]+\.\d+)?|true|false|null|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/;
const PLAIN_VERSION = /^v?\d+(?:\.\d+)+(?:-[a-z]+\.\d+)?$/;
/** An error as the log writes it: its type, its code, its message and its cause's code. */
const ERROR = /^([A-Z]\w*)(?: \[([A-Z][A-Z0-9_]*)\])?: (.*?)(?: \(cause: ([A-Z][A-Z0-9_]*)\))?$/;
/** How a failed request ends in the log (./claudeFailures): its HTTP status and its error's code. */
const REQUEST_ENDED = / status (?:none|\d{3}), code (?:none|[A-Z][A-Z0-9_]+)$/;
const FRAME = /^\s+at (?:[\w$.<>[\] ]+ \()?(?:app:\/\/\/[\w./@-]+|node:[\w/.-]+)(?::\d+){0,2}\)?$/;
const ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}[:.,]?$/;
const COMPONENTS = /^\s+component stack:$/;

/** What Electron, Node.js and SQLite say in words of their own. */
const SYSTEM_WORDS = new Set([
  ...["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "AggregateError"],
  ...["AbortError", "TimeoutError"],
  ...["darwin", "win32", "linux", "arm64", "x64"],
  ...["abnormal-exit", "killed", "crashed", "oom", "launch-failed", "integrity-failure"],
  ...["Utility", "GPU"],
  // The console's lines, whose event is made from the level.
  ...["console.warn", "console.error", "log.repeated"],
  "fetch failed",
  "database is locked",
  "database or disk is full",
  "database disk image is malformed",
  "database schema has changed",
  "disk I/O error",
  "unable to open database file",
  "attempt to write a readonly database",
  "file is not a database",
]);

/** Fewer words in a row than these can be anyone's. */
const OWN_RUN = 4;
const PHRASE = /(?<![\w’'.,:;()/-])[A-Za-z][\w’'.,:;()/-]*(?: [\w’'.,:;()/-]+)+/g;
/** Where the code words a line of the log or an error: not its prompts or its interface, which can read like a User's sentence. */
const SAYS = /(?:\bconsole\.(?:warn|error)|Error)\(/g;
const SAID_WITHIN = 400;
const QUOTED_WORD = /(["'`])([\w.:/@+-]{1,80})\1/g;

/** Keeps the app's own words, by the code they are written in, and leaves anyone else's out. */
export function ownWords(code: Iterable<string>): (text: string) => string {
  const single = new Set(SYSTEM_WORDS);
  let phrases = "";
  for (const file of code) {
    for (const match of file.matchAll(QUOTED_WORD)) single.add(match[2] as string);
    for (const { index } of file.matchAll(SAYS)) {
      const said = file.slice(index, index + SAID_WITHIN).match(PHRASE) ?? [];
      phrases += ` \n ${said.join(" \n ")} \n `;
    }
  }
  const seen = new Map<string, string>();
  const holds = (words: string) => phrases.includes(` ${words} `);

  const kept = (text: string): string => {
    if (single.has(text)) return text;
    const words = text.split(" ");
    if (words.length > 1 && holds(text)) return text;
    const out: string[] = [];
    for (let from = 0; from < words.length; ) {
      let to = from + OWN_RUN;
      while (to <= words.length && holds(words.slice(from, to).join(" "))) to += 1;
      to -= 1;
      if (to >= from + OWN_RUN) {
        out.push(...words.slice(from, to));
        from = to;
      } else if (ID.test(words[from] ?? "")) {
        out.push(words[from] as string);
        from += 1;
      } else {
        if (out.at(-1) !== LEFT_OUT) out.push(LEFT_OUT);
        from += 1;
      }
    }
    return out.join(" ");
  };
  return (text: string): string => {
    const known = seen.get(text) ?? kept(text);
    seen.set(text, known);
    return known;
  };
}

interface Entry {
  text: string;
  /** An AI program as it was found: the log says so each time that changes. */
  program?: ProgramSeen;
}

/** One entry of the log with only the app's own words, or null when it isn't one the log writes. */
function cleanEntry(lines: readonly string[], own: (text: string) => string): Entry | null {
  const [, time, level, event, rest = ""] = LINE.exec(lines[0] ?? "") ?? [];
  if (!time || !level || !event) return null;
  const word = (value: string) => (PLAIN_VALUE.test(value) ? value : own(value));
  const said = (value: string) => {
    const [, type, code, message, cause] = ERROR.exec(value) ?? [];
    if (!type || message === undefined) {
      const ended = REQUEST_ENDED.exec(value)?.[0] ?? "";
      return word(value.slice(0, value.length - ended.length)) + ended;
    }
    return `${own(type)}${code ? ` [${code}]` : ""}: ${own(message)}${cause ? ` (cause: ${cause})` : ""}`;
  };
  const fields = new Map<string, string>();
  let text = `${time} ${level} ${own(event)}`;
  for (const [, name, quoted, bare] of rest.matchAll(FIELD)) {
    const value = quoted ? said(unquoted(quoted)) : word(bare ?? "");
    fields.set(name as string, value);
    text += ` ${name}=${quoted ? JSON.stringify(value) : value}`;
  }
  for (const line of lines.slice(1)) {
    if (FRAME.test(line) || COMPONENTS.test(line)) text += `\n${line}`;
  }
  const program = fields.get("program");
  const state = fields.get("state");
  return {
    text,
    ...(event === "ownAi.program" &&
      program &&
      state && { program: { program, state, version: fields.get("version") ?? null } }),
  };
}

function unquoted(value: string): string {
  try {
    return String(JSON.parse(value));
  } catch {
    // Cut short by the log's own limit: nothing says where its words end.
    return LEFT_OUT;
  }
}

/** The log's entries, each with the lines of its stack. */
function entriesOf(log: string): string[][] {
  const entries: string[][] = [];
  for (const line of log.split(/\r?\n/)) {
    if (/^\s/.test(line)) entries.at(-1)?.push(line);
    else if (line) entries.push([line]);
  }
  return entries;
}

const timeOf = (lines: readonly string[]) => Date.parse(lines[0]?.split(" ", 1)[0] ?? "") || 0;

export interface ReportFacts {
  version: string;
  system: string;
  systemVersion: string;
  arch: string;
  /** The computer's own language. */
  locale: string;
  memoryMb: number;
  freeDiskMb: number;
  desktopInOneDrive: boolean | null;
  /** This run's AI programs, as last found. */
  programs: readonly ProgramSeen[];
}

const SYSTEMS: Readonly<Record<string, string>> = {
  darwin: "macOS",
  win32: "Windows",
  linux: "Linux",
};

const STATES: Readonly<Record<string, MessageKey>> = {
  ready: "problemReport.program.ready",
  "signed-out": "problemReport.program.signedOut",
  "too-old": "problemReport.program.tooOld",
};

const inGb = (mb: number) => (Number.isFinite(mb) ? `${(mb / 1024).toFixed(1)} GB` : "?");

export interface ReportSources {
  facts: ReportFacts;
  /** The log's text, oldest entry first; null when it can't be read. */
  log: string | null;
  own: (text: string) => string;
  scrubber: Pick<Scrubber, "text">;
  language: Language;
  now?: Date;
}

export function problemReport({ facts, log, own, scrubber, language, now }: ReportSources): string {
  const t = (key: MessageKey, params?: Record<string, string>) => translate(language, key, params);
  const entries = entriesOf(log ?? "");
  const since = entries.reduce((newest, lines) => Math.max(newest, timeOf(lines)), 0) - DAY_MS;
  const all = entries
    .filter((lines) => timeOf(lines) >= since)
    .flatMap((lines) => cleanEntry(lines, own) ?? []);

  const kept: string[] = [];
  let bytes = 0;
  for (const { text } of all.toReversed()) {
    const line = redactSecrets(scrubber.text(text));
    bytes += Buffer.byteLength(line) + 1;
    if (bytes > MAX_LOG_BYTES) break;
    kept.push(line);
  }

  const programs = new Map<string, ProgramSeen>();
  for (const { program } of all) if (program) programs.set(program.program, program);
  for (const each of facts.programs) programs.set(each.program, each);
  const nameOf = ({ program }: ProgramSeen) => clientDefinition(program)?.name ?? own(program);
  const missing = [...programs.values()].filter(({ state }) => state === "missing");

  return `${[
    t("problemReport.title"),
    "",
    t("problemReport.saved", { time: formatFullDateTime(now ?? new Date(), language) }),
    t("problemReport.version", { version: facts.version }),
    t("problemReport.system", {
      system: `${SYSTEMS[facts.system] ?? facts.system} ${facts.systemVersion} (${facts.arch})`,
      language: facts.locale,
    }),
    t("problemReport.computer", { memory: inGb(facts.memoryMb), free: inGb(facts.freeDiskMb) }),
    ...(facts.desktopInOneDrive ? [t("problemReport.oneDrive")] : []),
    ...(programs.size === 0 ? [t("problemReport.noProgram")] : []),
    ...[...programs.values()].flatMap((seen) => {
      const { state, version } = seen;
      if (missing.includes(seen)) return [];
      return t("problemReport.program", {
        program:
          version && PLAIN_VERSION.test(version) ? `${nameOf(seen)} ${version}` : nameOf(seen),
        state: t(STATES[state] ?? "problemReport.program.other"),
      });
    }),
    ...(missing.length > 0
      ? [t("problemReport.notInstalled", { programs: unitsOf(missing.map(nameOf), language) })]
      : []),
    "",
    log === null ? t("problemReport.noLog") : t("problemReport.log", { mark: LEFT_OUT }),
    "",
    ...kept.reverse(),
  ].join("\n")}\n`;
}
