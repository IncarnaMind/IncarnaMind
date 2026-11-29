/**
 * What a command's card says it does (#3942), read from its words as its question comes, never from
 * the AI's own: the programs it runs as it names them, the files and folders its words name, what
 * its redirections write, and whether that is all it does, so the card may keep the command behind
 * Show command. A command read strictly or not at all: what can't be read is shown whole.
 */
import { isAbsolute, resolve, sep } from "node:path";
import type { NoteCommandFacts } from "../core/api";
import { within } from "./ownPlaces";
import { READERS, simpleCommandsOf, type Word } from "./shellWords";

/** Past this many characters a command isn't read, which its card then shows whole. */
export const LONGEST_READ = 4000;

/**
 * How a program of READERS takes its words, as both GNU's and BSD's take them: options with no value
 * and options with one, which is never a file, and how many words before its files aren't files, as
 * grep's pattern, unless an option gives them. An option not here, as grep's -f or a checksum's -c,
 * which read files no word names, leaves the command shown. Where the two systems differ, as BSD's
 * `ls -T` takes no value and GNU's takes one, the option is one with none: a value read as a file
 * says more, never less.
 */
interface Reading {
  flags: string;
  /** Short options whose value, the rest of the word or else the next word, is never a file. */
  values?: string;
  /** Short options whose value, if any, is the rest of the word. */
  attached?: string;
  long?: readonly string[];
  longValues?: readonly string[];
  /** Whether it takes -NUM, as head -20. */
  counts?: true;
  /** Words before its files that aren't files, and the options that give them instead. */
  text?: { count: number; short: string; long: readonly string[] };
}

const GREP: Reading = {
  flags: "EFGHIJLMOPRSTUVZabchilnopqrsuvwxyz",
  values: "ABCDdem",
  counts: true,
  long: [
    "basic-regexp",
    "extended-regexp",
    "fixed-strings",
    "perl-regexp",
    "ignore-case",
    "no-ignore-case",
    "invert-match",
    "word-regexp",
    "line-regexp",
    "count",
    "color",
    "colour",
    "files-with-matches",
    "files-without-match",
    "only-matching",
    "quiet",
    "silent",
    "no-messages",
    "byte-offset",
    "with-filename",
    "no-filename",
    "line-number",
    "initial-tab",
    "null",
    "null-data",
    "text",
    "recursive",
    "dereference-recursive",
    "binary",
    "line-buffered",
  ],
  longValues: [
    "regexp",
    "max-count",
    "label",
    "after-context",
    "before-context",
    "context",
    "binary-files",
    "devices",
    "directories",
    "include",
    "exclude",
    "exclude-dir",
    "group-separator",
  ],
  text: { count: 1, short: "e", long: ["regexp"] },
};

const CHECKSUM: Reading = { flags: "btz", long: ["binary", "text", "tag", "zero"] };

// jq isn't here: its filter is a program of its own, which reads the environment and module files
// no word names.
const READING: Readonly<Record<string, Reading>> = {
  cat: {
    flags: "AbeEnstTuvl",
    long: [
      "show-all",
      "number-nonblank",
      "show-ends",
      "number",
      "squeeze-blank",
      "show-tabs",
      "show-nonprinting",
    ],
  },
  head: {
    flags: "qvz",
    values: "nc",
    counts: true,
    long: ["quiet", "silent", "verbose", "zero-terminated"],
    longValues: ["lines", "bytes"],
  },
  tail: {
    flags: "Ffqrvz",
    values: "bcns",
    counts: true,
    long: ["follow", "retry", "quiet", "silent", "verbose", "zero-terminated"],
    longValues: ["lines", "bytes", "pid", "sleep-interval", "max-unchanged-stats"],
  },
  wc: {
    flags: "clmwL",
    long: ["bytes", "chars", "lines", "words", "max-line-length", "total"],
  },
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  nl: {
    flags: "p",
    values: "bdfhilnsvw",
    long: ["no-renumber"],
    longValues: [
      "body-numbering",
      "section-delimiter",
      "footer-numbering",
      "header-numbering",
      "line-increment",
      "join-blank-lines",
      "number-format",
      "number-separator",
      "starting-line-number",
      "number-width",
    ],
  },
  cut: {
    flags: "nsz",
    values: "bcdf",
    long: ["complement", "only-delimited", "zero-terminated"],
    longValues: ["bytes", "characters", "delimiter", "fields", "output-delimiter"],
  },
  od: { flags: "bcDdeFfHhIiLlOosvXx", values: "AjNSt", attached: "w" },
  hexdump: { flags: "bcCdovx", values: "nes" },
  strings: { flags: "adfow", values: "eTnst", counts: true },
  tac: { flags: "br", values: "s" },
  rev: { flags: "" },
  cmp: { flags: "bhlsvxz", values: "in" },
  diff: {
    flags: "abBcdeEiNnPpqrsTtuwyZ",
    values: "CDFILUWx",
    long: [
      "brief",
      "report-identical-files",
      "recursive",
      "new-file",
      "unidirectional-new-file",
      "ignore-case",
      "ignore-tab-expansion",
      "ignore-trailing-space",
      "ignore-space-change",
      "ignore-all-space",
      "ignore-blank-lines",
      "strip-trailing-cr",
      "text",
      "expand-tabs",
      "initial-tab",
      "side-by-side",
      "suppress-common-lines",
      "left-column",
      "minimal",
      "speed-large-files",
      "color",
      "unified",
      "context",
      "show-c-function",
      "normal",
    ],
    longValues: [
      "label",
      "ignore-matching-lines",
      "width",
      "exclude",
      "show-function-line",
      "ifdef",
      "tabsize",
      "horizon-lines",
    ],
  },
  ls: {
    flags: "1@ABCDFGHILOPRSTUWXZabcdefghiklmnopqrstuvwx%,",
    long: [
      "all",
      "almost-all",
      "author",
      "escape",
      "ignore-backups",
      "directory",
      "classify",
      "file-type",
      "full-time",
      "group-directories-first",
      "no-group",
      "human-readable",
      "si",
      "dereference",
      "dereference-command-line",
      "inode",
      "kibibytes",
      "literal",
      "numeric-uid-gid",
      "hide-control-chars",
      "show-control-chars",
      "quote-name",
      "recursive",
      "reverse",
      "size",
      "context",
      "zero",
      "color",
      "hyperlink",
    ],
    longValues: [
      "sort",
      "time",
      "time-style",
      "format",
      "width",
      "tabsize",
      "block-size",
      "ignore",
      "hide",
      "indicator-style",
      "quoting-style",
    ],
  },
  stat: {
    flags: "FfLlnqrstx",
    values: "c",
    long: ["dereference", "file-system", "terse"],
    longValues: ["format", "printf", "cached"],
  },
  md5: { flags: "npqrt", values: "s" },
  md5sum: CHECKSUM,
  sha1sum: CHECKSUM,
  sha256sum: CHECKSUM,
  shasum: {
    flags: "0bptU",
    values: "a",
    long: ["binary", "text", "tag"],
    longValues: ["algorithm"],
  },
  cksum: {
    flags: "z",
    values: "alo",
    long: ["tag", "untagged", "base64", "raw", "zero"],
    longValues: ["algorithm", "length"],
  },
};

/** Readers whose every word is text, files none. */
const TEXT_ONLY = new Set(["echo", "printf"]);

/**
 * The words of a reader's simple command that name the files it reads; null where one is an option
 * not known here, or an option follows a file, which BSD's programs take as a file.
 */
function filesOf(name: string, words: readonly Word[]): Word[] | null {
  if (TEXT_ONLY.has(name)) return [];
  const reading = READING[name];
  if (reading === undefined) return null;
  const operands: Word[] = [];
  let given = false;
  let options = true;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word === undefined) break;
    const { value } = word;
    if (!options || value === "-" || !value.startsWith("-")) {
      operands.push(word);
      continue;
    }
    if (operands.length > 0) return null;
    if (value === "--") {
      options = false;
      continue;
    }
    if (value.startsWith("--")) {
      const equals = value.indexOf("=");
      const option = value.slice(2, equals < 0 ? undefined : equals);
      if (reading.long?.includes(option)) continue;
      if (!reading.longValues?.includes(option)) return null;
      if (equals < 0) i += 1;
      if (reading.text?.long.includes(option)) given = true;
      continue;
    }
    if (reading.counts && /^-\d+$/.test(value)) continue;
    for (let at = 1; at < value.length; at += 1) {
      const letter = value.charAt(at);
      if (reading.flags.includes(letter)) continue;
      if (reading.attached?.includes(letter)) break;
      if (!reading.values?.includes(letter)) return null;
      if (at === value.length - 1) i += 1;
      if (reading.text?.short.includes(letter)) given = true;
      break;
    }
  }
  const text = given ? 0 : (reading.text?.count ?? 0);
  return operands.slice(text).filter((each) => each.value !== "-");
}

/** Whether a word looks like a file or folder: a path, a file with its extension, an address. */
const PATH_LIKE = /^(?:[~/.]|\S*[/\\]\S*$|\S+\.[A-Za-z][A-Za-z0-9]{0,9}$)/;

/** A word's value as a file or folder may be in it: itself, or an option's value after its "=". */
const pathOf = (word: Word): Word | null => {
  if (!word.value.startsWith("-")) return PATH_LIKE.test(word.value) ? word : null;
  const value = word.value.slice(word.value.indexOf("=") + 1);
  return word.value.includes("=") && PATH_LIKE.test(value) ? { ...word, value } : null;
};

/** Words that start a part of a command and name no program, as `if` and `then`. */
const KEYWORDS = new Set(["!", "if", "then", "elif", "else", "fi", "while", "until", "do", "done"]);

/** Words that start code of the shell's own, which isn't read. */
const SHELL_CODE = new Set(["for", "case", "esac", "select", "function", "coproc", "in", "[["]);

const ASSIGNS = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

/**
 * A word's file or folder as a card names it: from "~" in the home folder, the home folder itself
 * "~"; one the shell takes to start with a folder named "~" from where it runs.
 */
function placeOfWord({ value, fromHome }: Word, home: string): string {
  if (fromHome) return value.replace(/^~\/+$/, "~");
  if (value.startsWith("~")) return `./${value}`;
  if (home === "" || !isAbsolute(value)) return value;
  const whole = resolve(value);
  if (whole === resolve(home)) return "~";
  const from = within(home, whole);
  return from === null ? value : `~${sep}${from}`;
}

/**
 * What a command's card says it does, from its words alone; `{}` for one not read: past
 * LONGEST_READ, or with anything the shell would make other words of, a variable set before a
 * program, or code of the shell's own, as a loop.
 */
export function commandFacts(command: string, home: string): { facts?: NoteCommandFacts } {
  if (command.length > LONGEST_READ) return {};
  const commands = simpleCommandsOf(command);
  if (commands === null) return {};
  const facts: NoteCommandFacts = { programs: [], paths: [], writes: [], whole: true };
  const add = (list: string[], word: Word) => {
    const place = placeOfWord(word, home);
    if (!list.includes(place)) list.push(place);
  };
  for (const each of commands) {
    const words = each.filter((word) => !word.redirected);
    let start = 0;
    while (KEYWORDS.has(words[start]?.value ?? "")) start += 1;
    const [program, ...rest] = words.slice(start);
    if (program && (SHELL_CODE.has(program.value) || ASSIGNS.test(program.value))) return {};
    for (const word of each) {
      if (!word.redirected || word.copied) continue;
      add(word.written ? facts.writes : facts.paths, word);
      facts.whole = false;
    }
    if (program === undefined) {
      // A redirection with no program runs zsh's own `cat`.
      if (each.some((word) => word.redirected)) facts.whole = false;
      continue;
    }
    add(facts.programs, program);
    const files = READERS.has(program.value) ? filesOf(program.value, rest) : null;
    if (files === null) facts.whole = false;
    for (const word of files ?? rest.flatMap((each) => pathOf(each) ?? [])) add(facts.paths, word);
  }
  if (facts.programs.length === 0) facts.whole = false;
  return { facts };
}
