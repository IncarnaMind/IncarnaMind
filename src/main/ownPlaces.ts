/**
 * Where a file a command-line AI names really is, as a Note's conversation shows it (#3653): from the
 * conversation's folder when it is in it, else from home, links followed as the system follows them;
 * and whether it is one of the files the AI reads as its own, which steer every later request of the
 * conversation, and whose. Shared by Claude Code's questions (./claudeCodeAsks) and Codex's
 * (./codexAsks), with what each reads as its own, since each can write the other's.
 */
import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  posix,
  relative,
  resolve,
  sep,
  win32,
} from "node:path";
import type { NoteAction } from "../core/api";

/** Where a file is: from the conversation's folder when it is in it, else from home as "~". */
export interface Places {
  /** The conversation's folder, and the same folder as the system names it once links are followed. */
  folders: readonly string[];
  home: string;
  /** Codex's own home, as the login shell gives it to Codex; absent: ~/.codex. */
  codexHome?: string;
  /** OpenCode's config folder (`OPENCODE_CONFIG_DIR`, else `${XDG_CONFIG_HOME:-~/.config}/opencode`). */
  opencodeConfig?: string;
  /** OpenCode's data folder (`${XDG_DATA_HOME:-~/.local/share}/opencode`), which holds `opencode.db`. */
  opencodeData?: string;
  /** OpenCode's explicit config file (`OPENCODE_CONFIG`), if set in the login shell environment. */
  opencodeConfigFile?: string;
  /** OpenCode's explicit database path (`OPENCODE_DB`), if set in the login shell environment. */
  opencodeDb?: string;
  /** Kimi Code's home folder (`KIMI_CODE_HOME`, else `~/.kimi-code`). */
  kimiHome?: string;
}

// On Windows the system's own resolver also gives a short 8.3 name (CLAUDE~1) its long one.
const realpath = process.platform === "win32" ? realpathSync.native : realpathSync;

/** Where `path` really is, links followed: its nearest folder that is there, resolved, and the rest. */
export function realOf(path: string): string | null {
  for (let at = path, rest = ""; ; ) {
    try {
      return join(realpath(at), rest);
    } catch {
      const up = dirname(at);
      if (up === at) return null;
      rest = join(basename(at), rest);
      at = up;
    }
  }
}

// Paths compared as the disk compares them: macOS's and Windows's in any case.
const asCompared = (path: string) => (process.platform === "linux" ? path : path.toLowerCase());

// A path, or a place a walk reaches, longer than this asks: the hook walks in the main process.
export const LONGEST_PATH = 4096;

// Steps past this ask: links whose targets fold back on themselves can make a walk long.
const LONGEST_WALK = 8192;

// A path's parts as the system splits it: on macOS and Linux a backslash is a letter of a name.
const SEPARATORS = process.platform === "win32" ? /[\\/]/ : /\//;
const partsOf = (path: string) => path.split(SEPARATORS).filter((part) => part !== "");

/**
 * /proc or /dev/fd at the start of a place, after its root (a drive, or Windows's `\\?\` form of
 * one), which show each process its own view: where a path through them leads for Claude Code
 * can't be told from IncarnaMind's own process.
 */
const PROCESS_VIEW =
  process.platform === "win32"
    ? /^(?:[\\/]{2}[?.][\\/])?(?:[a-z]:)?[\\/]+(?:proc|dev[\\/]+fd)(?:[\\/]|$)/i
    : new RegExp(
        String.raw`^\/+(?:proc|dev\/+fd)(?:\/|$)`,
        process.platform === "linux" ? "" : "i",
      );
const inProcessView = (at: string) => PROCESS_VIEW.test(at);

/**
 * Whether `path` is on another computer or names a device by other than its drive letter
 * (`\\server\share`, `\\?\UNC\…`), on Windows: touching it could reach that computer, and send it
 * the User's Windows sign-in, before the User answers. `\\?\C:\…`, as Windows writes a link to a
 * folder on a drive, is that drive.
 */
export const elsewhereOnWindows = (path: string) =>
  process.platform === "win32" &&
  /^[\\/]{2}/.test(path) &&
  !/^[\\/]{2}[?.][\\/][a-z]:([\\/]|$)/i.test(path);

/**
 * Where `path` leads, walked as the system walks it: each part in turn, a link replaced by the
 * parts of its target and ".." the folder above the one reached, so it goes where a link took it,
 * even to a folder or file that isn't there yet, since a write through it can make that. With
 * `asText`, a link's target is read as text from the link's own folder instead, as Windows may read
 * it. Null when the walk gives up: more links than a system follows, a loop, more steps than a
 * path needs, a place or a rest of parts longer than a path can be, a step into /proc or /dev/fd,
 * or a link to another computer.
 */
export function leadsTo(path: string, asText = false): string | null {
  let at = parse(path).root;
  const parts = partsOf(path.slice(at.length));
  for (let hops = 0, steps = 0; parts.length > 0; steps += 1) {
    if (steps > LONGEST_WALK || at.length > LONGEST_PATH || parts.length > LONGEST_PATH) {
      return null;
    }
    if (inProcessView(at)) return null;
    const part = parts.shift() ?? "";
    if (part === ".") continue;
    if (part === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, part);
    let target: string;
    try {
      target = readlinkSync(next);
    } catch {
      at = next;
      continue;
    }
    hops += 1;
    if (hops > 40) return null;
    const led = asText ? resolve(at, target) : isAbsolute(target) ? target : null;
    if (led === null) {
      parts.unshift(...partsOf(target));
      continue;
    }
    if (elsewhereOnWindows(led)) return null;
    at = parse(led).root;
    parts.unshift(...partsOf(led.slice(at.length)));
  }
  if (inProcessView(at) || at.length > LONGEST_PATH) return null;
  const real = realOf(at);
  if (real !== null) return real;
  // A drive with nothing on it resolves nowhere: the place reached is where it leads. But on such a
  // drive (a RAM disk, say) Windows can't give a short 8.3 name (CLAUDE~1) its long one.
  if (process.platform === "win32" && partsOf(at).some((part) => /~\d/.test(part))) return null;
  return at;
}

/** `path` from `folder`, when it is inside it; null when it isn't. */
export function within(folder: string, path: string): string | null {
  const from = relative(folder, path);
  return from !== "" && !from.startsWith("..") && !isAbsolute(from) ? from : null;
}

export function placeOf(
  path: string,
  { folders, home }: Places,
): { value: string; inFolder: boolean } {
  // The AI names files by their whole path; one it didn't is from where it works.
  const whole = resolve(folders[0] ?? "", path);
  // A place in the home folder, or the home folder itself, is named from "~", in whatever case the
  // AI wrote it where the disk ignores case: its whole path names the User's account (#3942).
  const root = home === "" ? "" : resolve(home);
  const outside = (where: string) => {
    const fromHome =
      root !== "" && asCompared(where.slice(0, root.length)) === asCompared(root)
        ? where.slice(root.length)
        : null;
    if (fromHome === "") return { value: "~", inFolder: false };
    return { value: fromHome?.startsWith(sep) ? `~${fromHome}` : where, inFolder: false };
  };
  for (const folder of folders) {
    const from = within(folder, whole);
    if (from === null) continue;
    // A link inside the folder can lead out of it: there it is named where it really goes.
    const real = leadsTo(whole) ?? whole;
    const really = folders.some((each) => within(realOf(each) ?? each, real) !== null);
    return really ? { value: from, inFolder: true } : outside(real);
  }
  return outside(whole);
}

export function shortenPlaces(places: Places): (text: string) => string {
  let shorten: ((text: string) => string) | undefined;
  return (text) => {
    if (text === "") return text;
    shorten ??= pathShortener(places);
    return shorten(text);
  };
}

function pathShortener({ folders, home }: Places): (text: string) => string {
  const roots = new Map<string, string>();
  const add = (root: string, label: string) => {
    if (!isAbsolute(root) || root === parse(root).root) return;
    const spellings = [root];
    if (process.platform === "win32") {
      spellings.push(root.replaceAll("\\", "/"), root.replaceAll("\\", "\\\\"));
    }
    for (const spelling of spellings) roots.set(asCompared(spelling), label);
  };
  for (const path of new Set([home, homedir()])) {
    if (path === "") continue;
    add(resolve(path), "~");
    if (elsewhereOnWindows(path)) continue;
    const real = realOf(path);
    if (real !== null) add(real, "~");
  }
  for (const folder of folders) add(folder, ".");

  const alternatives = [...roots.keys()]
    .sort((a, b) => b.length - a.length)
    .map((root) => root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (alternatives.length === 0) return (text) => text;
  const separator = process.platform === "win32" ? String.raw`\\\\|[\\/]` : "/";
  const paths = new RegExp(
    String.raw`(${alternatives.join("|")})(?:(${separator})|(?![\p{L}\p{N}_.~-]))`,
    process.platform === "linux" ? "gu" : "giu",
  );
  return (text) =>
    text.replace(paths, (match: string, root: string, slash?: string) => {
      const label = roots.get(asCompared(root));
      if (label === ".") return slash ? "" : ".";
      return label === "~" ? `~${slash ?? ""}` : match;
    });
}

/**
 * Characters that draw nothing, which an older Mac disk (HFS+), and folders some Linux kernels fold
 * the case of, leave out when they compare names, so that CLAUDE.md with one inside is CLAUDE.md.
 */
export const UNSEEN_IN_NAMES = /\p{Default_Ignorable_Code_Point}/gu;

/**
 * A part of a path as the disk finds it: letters a disk takes as others folded (the long s, U+017F,
 * is an s) and characters it leaves out taken out, and, as Windows opens a file, without the dots and
 * spaces that end it or a stream named after a colon (CLAUDE.md::$DATA is CLAUDE.md).
 */
const asFound = (part: string) =>
  part
    .normalize("NFKC")
    .replace(UNSEEN_IN_NAMES, "")
    .toLowerCase()
    .replace(/:.*$/, "")
    .replace(/[. ]+$/, "");

/**
 * The file at `path` by its disk and number, when it has other names (a hard link), as its device
 * and inode; null for one with no other name, a folder, or nothing there.
 */
function linkedHard(path: string): string | null {
  try {
    const stat = statSync(path, { bigint: true });
    return stat.isFile() && stat.nlink > 1n ? `${stat.dev}:${stat.ino}` : null;
  } catch {
    return null;
  }
}

/** The file at `path` by its device and inode; null for nothing there or not a file. */
function fileId(path: string): string | null {
  try {
    const stat = statSync(path, { bigint: true });
    return stat.isFile() ? `${stat.dev}:${stat.ino}` : null;
  } catch {
    return null;
  }
}

/**
 * Every place `path` may lead: walked as the system walks it and with a link's target read as
 * text, on Windows, which may read it either way. Null in it where a walk gave up.
 */
const readingsOf = (path: string) =>
  process.platform === "win32" ? [leadsTo(path), leadsTo(path, true)] : [leadsTo(path)];

/** Whether something is at `path` itself, a link to nothing there yet too. */
function there(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The files and folders a command-line AI reads as its own (#3653), by name in lower case, since
 * macOS's and Windows's disks open a file by its name in any case; where it looks for them, in the
 * folder it works in and each above it, and in its own folders; and a command that names one.
 */
export interface SteeringNames {
  files: ReadonlySet<string>;
  folders: ReadonlySet<string>;
  /** What it reads in the folder it works in and in each folder above it, by name. */
  near: readonly string[];
  /** Its own files and folders, wherever its own home is. */
  own(): readonly string[];
  /** A command's words that name one of them. */
  named: RegExp;
  /**
   * Where it saves a Tool result to read back, which steers nothing (#3947): `below`, the path of
   * one from `home`, its parts joined by "/".
   */
  readBack?: { home: string; below: RegExp };
}

// The AI's own home, which may not be the one IncarnaMind's process has.
const FROM_HOME = /^~/;

/** A word of a command: where it is in it, and what the shell makes of it. */
interface Word {
  at: number;
  to: number;
  value: string;
  /** Whether it starts with a "~" the shell takes for the home folder. */
  fromHome: boolean;
  /** Whether a redirection opens it, which may write it. */
  redirected: boolean;
}

/**
 * A command's simple commands, each its words, as a POSIX shell parses them; null for one with an
 * expansion, a substitution, a brace, a group, a here-document or an unclosed quote, which can
 * make words of a command other than they read.
 */
function simpleCommandsOf(command: string): Word[][] | null {
  const commands: Word[][] = [[]];
  let word: Word | null = null;
  let redirecting = false;
  const end = (to: number) => {
    if (word !== null) commands.at(-1)?.push({ ...word, to });
    word = null;
  };
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i] ?? "";
    const redirect = c === "&" && (/[<>]/.test(command[i - 1] ?? "") || command[i + 1] === ">");
    if (c === " " || c === "\t") end(i);
    else if (c === "\n" || c === ";" || c === "|" || (c === "&" && !redirect)) {
      end(i);
      commands.push([]);
    } else if (c === "<" || c === ">" || c === "&") {
      if (command.startsWith("<<", i)) return null;
      end(i);
      redirecting = true;
    } else if ("$`(){}".includes(c)) return null;
    else {
      if (word === null) {
        word = {
          at: i,
          to: i,
          value: "",
          fromHome: command.startsWith("~/", i),
          redirected: redirecting,
        };
        redirecting = false;
      }
      if (c === "\\") {
        i += 1;
        if (command[i] !== "\n") word.value += command[i] ?? "";
      } else if (c === "'") {
        const close = command.indexOf("'", i + 1);
        if (close < 0) return null;
        word.value += command.slice(i + 1, close);
        i = close;
      } else if (c === '"') {
        for (i += 1; command[i] !== '"'; i += 1) {
          const d = command[i];
          if (d === undefined || d === "$" || d === "`") return null;
          const next = command[i + 1] ?? "";
          if (d === "\\" && '$`"\\\n'.includes(next)) {
            i += 1;
            if (next !== "\n") word.value += next;
          } else word.value += d;
        }
      } else word.value += c;
    }
  }
  end(command.length);
  return commands.filter((each) => each.length > 0);
}

/**
 * Programs that read the files they are given and write only to standard output, whatever their
 * options, by their names as a shell runs them. None runs a script or a command, or writes a file
 * an option names, as sed's e and w, awk, find, xargs, sort -o, uniq's second file, xxd's, base64
 * -o and file -C do (#3947).
 */
const READERS = new Set([
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "egrep",
  "fgrep",
  "jq",
  "nl",
  "cut",
  "od",
  "hexdump",
  "strings",
  "tac",
  "rev",
  "cmp",
  "diff",
  "ls",
  "stat",
  "md5",
  "md5sum",
  "shasum",
  "sha1sum",
  "sha256sum",
  "cksum",
  "echo",
  "printf",
]);

/**
 * The words of a simple command that name files it only reads: every word after a reader's name
 * but one a redirection opens; null for any other command.
 */
const readFilesOf = ([program, ...rest]: Word[]): Word[] | null =>
  READERS.has(program?.value ?? "") ? rest.filter((word) => !word.redirected) : null;

/**
 * The parts below `home` of a word that names a file whole from it, as the shell finds the file;
 * null for any other word. On Windows, Claude Code runs a command in Git Bash, which finds
 * C:\…\ (in quotes), C:/… and /c/…; a backslash out of quotes is an escape that never reaches the
 * word, so a path written so isn't one.
 */
function partsBelow({ value, fromHome }: Word, home: string): string[] | null {
  if (/[$`{},*?[\]]/.test(value)) return null;
  if (fromHome)
    return value.startsWith("~/") && !value.includes("\\") ? value.slice(2).split("/") : null;
  if (process.platform !== "win32") {
    const posixed = !value.includes("\\") && value.startsWith(`${home}/`);
    return posixed ? value.slice(home.length + 1).split("/") : null;
  }
  const own = /^([a-z]):[\\/](.+)$/i.exec(home);
  const msys = /^\/([a-z])\/(.*)$/.exec(value);
  const drive = msys ?? /^([a-z]):[\\/](.*)$/i.exec(value);
  if (!own?.[1] || !own[2] || !drive?.[1] || drive[2] === undefined) return null;
  if (drive[1].toLowerCase() !== own[1].toLowerCase()) return null;
  const parts = drive[2].split(msys ? "/" : /[\\/]/);
  const homeParts = own[2].split(/[\\/]/);
  return homeParts.every((part, at) => parts[at] === part) ? parts.slice(homeParts.length) : null;
}

/**
 * Whether files and commands reach what an AI reads as its own, by its `names`: a file of them
 * written in the conversation's folder, or in its own home, steers every later request there.
 */
export function steeringOf(names: SteeringNames) {
  /**
   * Whether a word of a command is a Tool result the AI saved, named whole from its home: there, a
   * file with no other name, and every folder on the way from the home a folder, not a link. Each
   * folder is looked at before anything below it, so no lookup goes through a link, which on
   * Windows may lead to another computer before the User answers.
   */
  const savedResult = (word: Word): boolean => {
    const back = names.readBack;
    const parts = back ? partsBelow(word, back.home) : null;
    if (!back || !parts || !back.below.test(parts.join("/"))) return false;
    if (parts.some((part) => part === "" || part === "." || part === "..")) return false;
    const paths = process.platform === "win32" ? win32 : posix;
    try {
      for (let at = 1; at < parts.length; at += 1) {
        if (!lstatSync(paths.join(back.home, ...parts.slice(0, at))).isDirectory()) return false;
      }
      const file = lstatSync(paths.join(back.home, ...parts));
      return file.isFile() && file.nlink === 1;
    } catch {
      return false;
    }
  };

  /**
   * A command a POSIX shell runs with each word of it taken out that is a Tool result the AI saved,
   * where every simple command of it only reads the files it names; any other command as it is
   * (#3947).
   */
  const withoutReadBack = (command: string, posixShell: boolean): string => {
    const files = (names.readBack && posixShell ? simpleCommandsOf(command) : null)?.map(
      readFilesOf,
    );
    if (!files || files.some((each) => each === null)) return command;
    return files
      .flatMap((each) => each ?? [])
      .filter(savedResult)
      .reduceRight((rest, word) => `${rest.slice(0, word.at)} ${rest.slice(word.to)}`, command);
  };

  const asNamed = (path: string) => {
    const parts = path.split(/[\\/]/).map(asFound);
    return names.files.has(parts.at(-1) ?? "") || parts.some((part) => names.folders.has(part));
  };

  /**
   * Where the steering files the AI reads for `cwd` really are: its names in `cwd` and in each
   * folder above it, and its own, each walked where it is a link, as CLAUDE.md to an AGENTS.md, or
   * to one not written yet, or ~/.claude to a folder of dotfiles is.
   */
  const places = (cwd: string): string[] => {
    const near: string[] = [];
    for (let at = resolve(cwd); ; at = dirname(at)) {
      for (const name of names.near) near.push(join(at, name));
      if (dirname(at) === at) break;
    }
    // Its own home may be on another computer (a CODEX_HOME on a share): it isn't looked at, since
    // looking would reach that computer before the User answers. Own folders are resolved even
    // before they exist on disk, so a first write into them still flags as steering.
    const found = [
      ...near.filter((place) => !elsewhereOnWindows(place) && there(place)),
      ...names.own().filter((place) => !elsewhereOnWindows(place)),
    ];
    return found.flatMap(readingsOf).flatMap((real) => (real === null ? [] : [real]));
  };

  /**
   * A file the AI reads as its own: its instructions, settings, hooks, commands, agents, skills and
   * memory, and its servers. Checked as named, where it really is from `cwd` (a symbolic link by
   * another name can lead to one), against where the steering files for `cwd` really are, and, for
   * a file with other names (a hard link), as one of them when its disk and number are one's, and as
   * one that may be when they aren't, since a file under one of its folders can't be found cheaply.
   * The path is walked as given, its own ".." taken by the walk, and folded as text, since the AI may
   * hand it on either way. "known" when a reading reaches one; "unknown" where that can't be told: a
   * walk gave up, a hard link to no steering file, a path from the AI's own home, one too long to
   * walk, or one on another computer.
   */
  const steering = (path: string, cwd: string): "known" | "unknown" | null => {
    if (asNamed(path)) return "known";
    if (FROM_HOME.test(path) || path.length > LONGEST_PATH) return "unknown";
    const given = isAbsolute(path) ? path : `${resolve(cwd)}${sep}${path}`;
    const folded = resolve(cwd, path);
    if (elsewhereOnWindows(given) || elsewhereOnWindows(folded)) return "unknown";
    const readings = [...new Set([given, folded])].flatMap(readingsOf);
    if (readings.some((real) => real === null)) return "unknown";
    const found = places(cwd);
    const compared = found.map(asCompared);
    const reached = readings.some((real) => {
      if (real === null || asNamed(real)) return true;
      const at = asCompared(real);
      return compared.some((place) => at === place || at.startsWith(`${place}${sep}`));
    });
    if (reached) return "known";
    const linked = readings.flatMap((real) => {
      const id = real === null ? null : linkedHard(real);
      return id === null ? [] : [id];
    });
    if (linked.length === 0) return null;
    const ids = new Set(found.map(fileId).filter((id): id is string => id !== null));
    return linked.some((id) => ids.has(id)) ? "known" : "unknown";
  };

  return {
    steering,
    /**
     * What a file's card says of it: that it steers the AI, where that is known, or that
     * IncarnaMind can't tell where it leads.
     */
    mark(path: string, cwd: string): { steers?: true; unsure?: true } {
      const found = steering(path, cwd);
      return found === "known" ? { steers: true } : found === "unknown" ? { unsure: true } : {};
    },
    /**
     * A command that names one of those files or folders, in any case, its letters folded as a disk
     * does, with the quotes, backslashes and PowerShell's backticks a shell takes out of a name
     * taken out too: it may write one. A command that writes one without naming it, as a script, a
     * pattern, a name it builds or an archive it unpacks, is not seen. A Tool result the AI saved,
     * in a command a POSIX shell runs that only reads, isn't one of them.
     */
    names(command: string, posixShell = false): boolean {
      const folded = withoutReadBack(command, posixShell)
        .normalize("NFKC")
        .replace(UNSEEN_IN_NAMES, "");
      return names.named.test(folded) || names.named.test(folded.replace(/["'`\\]/g, ""));
    },
  };
}

/** Codex's own home: its CODEX_HOME, as the login shell gives it, else ~/.codex. */
export const codexHomeOf = (environment: Readonly<Record<string, string | undefined>>) =>
  environment.CODEX_HOME || join(environment.HOME || homedir(), ".codex");

/** OpenCode's config folder: `OPENCODE_CONFIG_DIR`, else `${XDG_CONFIG_HOME:-~/.config}/opencode`. */
export const opencodeConfigOf = (environment: Readonly<Record<string, string | undefined>>) =>
  environment.OPENCODE_CONFIG_DIR ||
  join(environment.XDG_CONFIG_HOME || join(environment.HOME || homedir(), ".config"), "opencode");

/** OpenCode's data folder: `${XDG_DATA_HOME:-~/.local/share}/opencode`. */
export const opencodeDataOf = (environment: Readonly<Record<string, string | undefined>>) =>
  join(
    environment.XDG_DATA_HOME || join(environment.HOME || homedir(), ".local", "share"),
    "opencode",
  );

/** OpenCode's explicit config file (`OPENCODE_CONFIG`), if set in the login shell environment. */
export const opencodeConfigFileOf = (
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined => environment.OPENCODE_CONFIG?.trim() || undefined;

/** OpenCode's explicit database path (`OPENCODE_DB`), if set in the login shell environment. */
export const opencodeDbOf = (
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined => environment.OPENCODE_DB?.trim() || undefined;

/** Kimi Code's home folder: `KIMI_CODE_HOME`, else `~/.kimi-code`. */
export const kimiHomeOf = (environment: Readonly<Record<string, string | undefined>>) =>
  environment.KIMI_CODE_HOME || join(environment.HOME || homedir(), ".kimi-code");

export const expandHome = (value: string, home: string): string =>
  value === "~"
    ? home
    : value.startsWith("~/") || value.startsWith("~\\")
      ? join(home, value.slice(2))
      : value;

const asPattern = (text: string) => {
  const windows = process.platform === "win32" || /^[A-Za-z]:[\\/]|^\\\\/.test(text);
  return text
    .split(windows ? /[/\\]/ : "/")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(windows ? "[/\\\\]" : "/");
};

type Steered = NonNullable<NoteAction["steers"]>;

const kept = new Map<string, ReturnType<typeof allSteering>>();

/**
 * What each command-line AI reads as its own, each list saying whose it is, since a request on one
 * can write another's (#3653). Claude Code's: CLAUDE.md, CLAUDE.local.md, a folder's servers
 * (.mcp.json) and the User's own (.claude.json in their home folder), each a command started next
 * time, and anything under a .claude folder; in the conversation's folder and each above it, and in
 * the User's own ~/.claude and ~/.claude.json. Codex's: anything in its home (its global AGENTS.md,
 * config, rules, skills), and a folder's .codex (project config) and .agents (skills). OpenCode's:
 * opencode.json, opencode.jsonc, .opencode/, its config folder (`OPENCODE_CONFIG_DIR` or
 * `${XDG_CONFIG_HOME:-~/.config}/opencode`) and its database (`opencode.db`). A command steers too
 * where it names any of them by path or variable, or runs a config-writing subcommand. `.claude`
 * may follow a short option's letter with nothing between, as in -C.claude. A Tool result Claude
 * Code saved to read back, ~/.claude/projects/<folder>/<session>/tool-results/<file>, steers nothing.
 */
const steeringLists = (
  home: string,
  codexHome: string,
  opencodeConfig: string,
  opencodeData: string,
  opencodeConfigFile: string | undefined,
  opencodeDb: string | undefined,
  kimiHome: string,
): [Steered, SteeringNames][] => [
  [
    "claude-code",
    {
      files: new Set(["claude.md", "claude.local.md", ".mcp.json", ".claude.json"]),
      folders: new Set([".claude"]),
      near: ["CLAUDE.md", "CLAUDE.local.md", ".mcp.json", ".claude"],
      own: () => [join(home, ".claude"), join(home, ".claude.json")],
      named: new RegExp(
        [
          String.raw`claude(?:\.local)?\.md|\.mcp\.json|\.claude\.json|\.claude(?:$|[^\w.-])`,
          "CLAUDE_CONFIG_DIR",
          String.raw`\bclaude\s+(?:mcp|plugins?|features|config|login|logout)\b`,
        ].join("|"),
        "i",
      ),
      readBack: {
        home,
        below:
          /^\.claude\/projects\/[\w-]+\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/tool-results\/[\w-]+(?:\.\w+)?$/,
      },
    },
  ],
  [
    "codex",
    {
      files: new Set(),
      folders: new Set([".codex", ".agents"]),
      near: [".codex", ".agents"],
      own: () => [codexHome],
      named: new RegExp(
        [
          String.raw`\.codex(?:$|[^\w.-])|\.agents(?:$|[^\w.-])`,
          "CODEX_HOME",
          String.raw`\bcodex\s+(?:mcp|plugins?|features|config|login|logout)\b`,
          asPattern(codexHome),
        ].join("|"),
        "i",
      ),
    },
  ],
  [
    "opencode",
    {
      files: new Set(["opencode.json", "opencode.jsonc", "opencode.db"]),
      folders: new Set([".opencode"]),
      near: ["opencode.json", "opencode.jsonc", ".opencode"],
      own: () => [
        ...new Set([
          opencodeConfig,
          join(opencodeData, "opencode.db"),
          join(home, ".config", "opencode"),
          join(home, ".local", "share", "opencode", "opencode.db"),
          ...(opencodeConfigFile ? [expandHome(opencodeConfigFile, home)] : []),
          ...(opencodeDb ? [expandHome(opencodeDb, home)] : []),
        ]),
      ],
      named: new RegExp(
        [
          String.raw`opencode\.jsonc?|opencode\.db|\.opencode(?:$|[^\w.-])`,
          String.raw`\.config[\\/]opencode(?:$|[^\w.-])`,
          String.raw`\.local[\\/]share[\\/]opencode[\\/]opencode\.db`,
          String.raw`\bXDG_CONFIG_HOME\b[^\s;|&]*[\\/]opencode(?:$|[^\w.-])`,
          String.raw`\bXDG_DATA_HOME\b[^\s;|&]*[\\/]opencode(?:$|[^\w.-])`,
          "OPENCODE_CONFIG_DIR",
          String.raw`\bOPENCODE_CONFIG\b`,
          String.raw`\bOPENCODE_DB\b`,
          String.raw`\bopencode\s+(?:mcp|plugins?|auth|service)\b`,
          asPattern(opencodeConfig),
          asPattern(join(opencodeData, "opencode.db")),
          ...(opencodeConfigFile ? [asPattern(expandHome(opencodeConfigFile, home))] : []),
          ...(opencodeDb ? [asPattern(expandHome(opencodeDb, home))] : []),
        ].join("|"),
        "i",
      ),
    },
  ],
  [
    "qwen-code",
    {
      files: new Set(["qwen.md"]),
      folders: new Set([".qwen"]),
      near: ["QWEN.md", ".qwen"],
      own: () => [join(home, ".qwen")],
      named: new RegExp(
        [
          String.raw`qwen\.md|\.qwen(?:$|[^\w.-])`,
          "QWEN_HOME",
          "QWEN_CODE_SYSTEM_SETTINGS_PATH",
          "QWEN_CODE_SYSTEM_DEFAULTS_PATH",
          String.raw`\bqwen\s+(?:mcp|extensions?|skills?)\b`,
        ].join("|"),
        "i",
      ),
    },
  ],
  [
    "kimi-code",
    {
      files: new Set(["agents.md"]),
      folders: new Set([".kimi-code"]),
      near: ["AGENTS.md", ".kimi-code"],
      own: () => [...new Set([kimiHome, join(home, ".kimi-code")])],
      named: new RegExp(
        [
          String.raw`agents\.md|\.kimi-code(?:$|[^\w.-])`,
          "KIMI_CODE_HOME",
          String.raw`\bkimi\s+(?:provider|login|migrate)\b`,
          asPattern(kimiHome),
        ].join("|"),
        "i",
      ),
    },
  ],
];

function allSteering(
  home: string,
  codexHome: string,
  opencodeConfig: string,
  opencodeData: string,
  opencodeConfigFile: string | undefined,
  opencodeDb: string | undefined,
  kimiHome: string,
) {
  const lists = steeringLists(
    home,
    codexHome,
    opencodeConfig,
    opencodeData,
    opencodeConfigFile,
    opencodeDb,
    kimiHome,
  ).map(([agent, names]) => [agent, steeringOf(names)] as const);
  const steering = (path: string, cwd: string) => {
    const found = lists.map(([agent, each]) => [agent, each.steering(path, cwd)] as const);
    return (
      found.find(([, said]) => said === "known") ?? found.find(([, said]) => said === "unknown")
    );
  };
  const names = (command: string, posixShell = false): Steered | null =>
    lists.find(([, each]) => each.names(command, posixShell))?.[0] ?? null;
  return {
    /** Whether a file is any AI's own: "known", "unknown" where that can't be told, or null. */
    steering: (path: string, cwd: string) => steering(path, cwd)?.[1] ?? null,
    /** What a file's card says of it: whose own file it is, or that where it leads can't be told. */
    mark(path: string, cwd: string): { steers?: Steered; unsure?: true } {
      const found = steering(path, cwd);
      if (!found) return {};
      return found[1] === "known" ? { steers: found[0] } : { unsure: true };
    },
    /** Whose own files a command names, if anyone's; `posixShell` where a POSIX shell runs it. */
    names,
    /** What a command's card says of it: whose own files it names. */
    commandMark(command: string, posixShell = false): { steers?: Steered } {
      const agent = names(command, posixShell);
      return agent ? { steers: agent } : {};
    },
  };
}

/** What Claude Code, Codex and OpenCode read as their own, for the User's homes as `places` gives them. */
export function agentSteering(places: Places) {
  const home = places.home || homedir();
  const codexHome = places.codexHome || join(home, ".codex");
  const opencodeConfig = places.opencodeConfig || join(home, ".config", "opencode");
  const opencodeData = places.opencodeData || join(home, ".local", "share", "opencode");
  const opencodeConfigFile = places.opencodeConfigFile?.trim() || undefined;
  const opencodeDb = places.opencodeDb?.trim() || undefined;
  const kimiHome = places.kimiHome || join(home, ".kimi-code");
  const at = [
    home,
    codexHome,
    opencodeConfig,
    opencodeData,
    opencodeConfigFile ?? "",
    opencodeDb ?? "",
    kimiHome,
  ].join("\u0000");
  const found = kept.get(at);
  if (found) return found;
  const steering = allSteering(
    home,
    codexHome,
    opencodeConfig,
    opencodeData,
    opencodeConfigFile,
    opencodeDb,
    kimiHome,
  );
  kept.set(at, steering);
  return steering;
}
