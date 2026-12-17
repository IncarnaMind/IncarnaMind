/**
 * Read-only shell command allowlists for Codex `commandExecution` actions on the conversation-files
 * path (#4392): verifies every shell segment and option against positive allowlists before trusting
 * Codex's `read`, `search`, or `listFiles` classification so chained, mutating, or unknown-flag
 * commands stay raw `command` steps.
 */
import {
  FD_OPTIONS,
  GREP_OPTIONS,
  isAllowedOptions,
  isSafeFind,
  LS_OPTIONS,
  RG_OPTIONS,
  TREE_OPTIONS,
} from "./codexCommandAllowlists";

const PLAIN_READ_COMMANDS = new Set(["cat", "head", "tail", "nl", "wc"]);
const PLAIN_SEARCH_COMMANDS = new Set(["grep", "egrep", "fgrep"]);
const PLAIN_LIST_COMMANDS = new Set(["ls", "dir"]);
const COMMAND_NAME = /^(?:\/(?:usr\/)?bin\/)?([a-z]+)$/;
const SAFE_SED_SCRIPT = /^[0-9,$;pq=\s]+$/;

/**
 * True when an unwrapped shell command contains a pipe, redirection, command substitution, or
 * background operator outside quotes (meaning its output may not be the raw file read).
 */
export function hasShellTransform(command: string): boolean {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === '"') {
        quote = null;
        continue;
      }
      if (ch === "`" || (ch === "$" && command[i + 1] === "(")) return true;
      continue;
    }
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "|" || ch === ">" || ch === "<" || ch === "`") return true;
    if (ch === "$" && command[i + 1] === "(") return true;
    if (ch === "&" && command[i + 1] !== "&" && command[i - 1] !== "&") return true;
  }
  return false;
}

function splitShellSegments(command: string): string[][] | null {
  const segments: string[][] = [];
  let wordsOut: string[] = [];
  let current = "";
  let hasWord = false;
  let quote: "'" | '"' | null = null;
  const finishWord = () => {
    if (!hasWord) return;
    wordsOut.push(current);
    current = "";
    hasWord = false;
  };
  const groups: { close: ")" | "}"; from: number }[] = [];
  let afterGroup = false;
  let endedBySemicolon = false;
  const finishSegment = () => {
    finishWord();
    if (wordsOut.length === 0) return false;
    segments.push(wordsOut);
    wordsOut = [];
    return true;
  };
  const separate = (semicolon: boolean) => {
    if (afterGroup) afterGroup = false;
    else if (!finishSegment()) return false;
    endedBySemicolon = semicolon;
    return true;
  };
  const atSegmentStart = () => !hasWord && wordsOut.length === 0 && !afterGroup;
  const closeGroup = (close: ")" | "}") => {
    const group = groups.pop();
    if (group?.close !== close) return false;
    if (wordsOut.length > 0 || hasWord) {
      if (close === "}" || !finishSegment()) return false;
    } else if (!(afterGroup || endedBySemicolon) || segments.length === group.from) return false;
    afterGroup = true;
    return true;
  };
  const isWordEnd = (next: string | undefined) => next === undefined || /[\s;&|)]/.test(next);
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        if (i + 1 >= command.length) return null;
        current += command[i + 1] ?? "";
        i += 1;
        continue;
      }
      if (ch === '"') quote = null;
      else current += ch;
      continue;
    }
    if (afterGroup && !/[\s;&|)]/.test(ch)) return null;
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasWord = true;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= command.length) return null;
      current += command[i + 1] ?? "";
      hasWord = true;
      i += 1;
      continue;
    }
    if (ch === "(" && command[i + 1] !== "(" && atSegmentStart()) {
      groups.push({ close: ")", from: segments.length });
      endedBySemicolon = false;
      continue;
    }
    if (ch === "{" && atSegmentStart() && (command[i + 1] === " " || command[i + 1] === "\t")) {
      groups.push({ close: "}", from: segments.length });
      endedBySemicolon = false;
      continue;
    }
    if (
      ch === ")" ||
      (ch === "}" && !hasWord && wordsOut.length === 0 && isWordEnd(command[i + 1]))
    ) {
      if (!closeGroup(ch)) return null;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "}" || ch === "\n" || ch === "\r") return null;
    if (ch === ";") {
      if (!separate(true)) return null;
      continue;
    }
    if ((ch === "&" && command[i + 1] === "&") || (ch === "|" && command[i + 1] === "|")) {
      if (!separate(false)) return null;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t") {
      finishWord();
      continue;
    }
    current += ch;
    hasWord = true;
  }
  if (quote !== null || groups.length > 0) return null;
  if (afterGroup) return segments;
  if (!hasWord && wordsOut.length === 0 && endedBySemicolon && segments.length > 0) {
    return segments;
  }
  if (!finishSegment()) return null;
  return segments;
}

function isReadOnlySed(args: readonly string[]): boolean {
  let quiet = false;
  let endOptions = false;
  const scripts: string[] = [];
  let files = 0;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (!endOptions && arg === "--") {
      endOptions = true;
      continue;
    }
    if (!endOptions && arg.startsWith("-") && arg.length > 1) {
      if (arg === "-n" || arg === "--quiet" || arg === "--silent") {
        quiet = true;
        continue;
      }
      if (arg === "-E" || arg === "-r" || arg === "--regexp-extended") continue;
      if (arg === "-e" || arg === "--expression") {
        const script = args[i + 1];
        if (script === undefined) return false;
        scripts.push(script);
        i += 1;
        continue;
      }
      if (arg.startsWith("--expression=")) {
        scripts.push(arg.slice("--expression=".length));
        continue;
      }
      return false;
    }
    if (scripts.length === 0) scripts.push(arg);
    else files += 1;
  }
  return (
    quiet &&
    files > 0 &&
    scripts.length > 0 &&
    scripts.every((script) => script.trim() !== "" && SAFE_SED_SCRIPT.test(script))
  );
}

const checkSegments = (
  command: string,
  allowed: (words: readonly string[]) => boolean,
): boolean => {
  if (command.trim() === "" || hasShellTransform(command)) return false;
  const segments = splitShellSegments(command);
  return segments?.every(allowed) ?? false;
};

function isReadOnlySegment(wordsArg: readonly string[]): boolean {
  if (wordsArg.length < 2) return false;
  const prog = COMMAND_NAME.exec(wordsArg[0] ?? "")?.[1];
  if (!prog) return false;
  if (prog === "sed") return isReadOnlySed(wordsArg.slice(1));
  return PLAIN_READ_COMMANDS.has(prog);
}

function isReadOnlySearchSegment(wordsArg: readonly string[]): boolean {
  const prog = COMMAND_NAME.exec(wordsArg[0] ?? "")?.[1];
  if (!prog) return false;
  const args = wordsArg.slice(1);
  if (prog === "rg") return args.length > 0 && isAllowedOptions(args, RG_OPTIONS);
  if (prog === "fd") return isAllowedOptions(args, FD_OPTIONS);
  if (prog === "find") return isSafeFind(args);
  if (PLAIN_SEARCH_COMMANDS.has(prog)) {
    return args.length > 0 && isAllowedOptions(args, GREP_OPTIONS);
  }
  return false;
}

function isReadOnlyListSegment(wordsArg: readonly string[]): boolean {
  const prog = COMMAND_NAME.exec(wordsArg[0] ?? "")?.[1];
  if (!prog) return false;
  const args = wordsArg.slice(1);
  if (PLAIN_LIST_COMMANDS.has(prog)) return isAllowedOptions(args, LS_OPTIONS);
  if (prog === "tree") return isAllowedOptions(args, TREE_OPTIONS);
  if (prog === "find") return isSafeFind(args);
  if (prog === "fd") return isAllowedOptions(args, FD_OPTIONS);
  if (prog === "rg") return isAllowedOptions(args, RG_OPTIONS, "files");
  return false;
}

/** True only when every command segment is in the read-only read allowlist (cat, head, tail, nl, wc, sed -n). */
export const isReadOnlyCommand = (command: string): boolean =>
  checkSegments(command, isReadOnlySegment);

/** True only when every command segment is in the read-only search allowlist (rg, grep, egrep, fgrep, find, fd). */
export const isReadOnlySearchCommand = (command: string): boolean =>
  checkSegments(command, isReadOnlySearchSegment);

/** True only when every command segment is in the read-only listing allowlist (ls, dir, tree, find, fd, rg --files). */
export const isReadOnlyListCommand = (command: string): boolean =>
  checkSegments(command, isReadOnlyListSegment);

/** Extracts the search word from a single `rg`/`grep` command when Codex omits `action.query`. */
export function searchQueryOf(command: string, rawPath: string): string {
  const segments = splitShellSegments(command);
  if (segments?.length !== 1) return "";
  const seg = segments[0] ?? [];
  const prog = COMMAND_NAME.exec(seg[0] ?? "")?.[1];
  if (!prog || (prog !== "rg" && !PLAIN_SEARCH_COMMANDS.has(prog))) return "";
  const spec = prog === "rg" ? RG_OPTIONS : GREP_OPTIONS;
  let endOptions = false;
  for (let i = 1; i < seg.length; i += 1) {
    const arg = seg[i] ?? "";
    if (!endOptions && arg === "--") {
      endOptions = true;
      continue;
    }
    if (!endOptions && arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (name === "regexp") return eq >= 0 ? arg.slice(eq + 1) : (seg[i + 1] ?? "");
      if (eq < 0 && spec.longValue.has(name)) i += 1;
      continue;
    }
    if (!endOptions && arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg[j] ?? "";
        if (ch === "e") return j + 1 < arg.length ? arg.slice(j + 1) : (seg[i + 1] ?? "");
        if (spec.shortValue.has(ch)) {
          if (j + 1 === arg.length) i += 1;
          break;
        }
      }
      continue;
    }
    return arg === rawPath ? "" : arg;
  }
  return "";
}
