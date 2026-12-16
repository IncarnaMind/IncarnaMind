/**
 * Read-only shell command allowlists for Codex `commandExecution` actions on the conversation-files
 * path (#4392): verifies every shell segment before trusting Codex's `read`, `search`, or
 * `listFiles` classification so chained or mutating commands stay raw `command` steps.
 */

const PLAIN_READ_COMMANDS = new Set(["cat", "head", "tail", "nl", "wc"]);
const PLAIN_SEARCH_COMMANDS = new Set(["grep", "egrep", "fgrep"]);
const PLAIN_LIST_COMMANDS = new Set(["ls", "dir"]);
const COMMAND_NAME = /^(?:\/(?:usr\/)?bin\/)?([a-z]+)$/;
const SAFE_SED_SCRIPT = /^[0-9,$;pq=\s]+$/;
const UNSAFE_FIND_FLAGS = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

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
  let words: string[] = [];
  let current = "";
  let hasWord = false;
  let quote: "'" | '"' | null = null;
  const finishWord = () => {
    if (!hasWord) return;
    words.push(current);
    current = "";
    hasWord = false;
  };
  const finishSegment = () => {
    finishWord();
    if (words.length === 0) return false;
    segments.push(words);
    words = [];
    return true;
  };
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
    if (ch === "(" || ch === ")" || ch === "{" || ch === "}" || ch === "\n" || ch === "\r") {
      return null;
    }
    if (ch === ";") {
      if (!finishSegment()) return null;
      continue;
    }
    if ((ch === "&" && command[i + 1] === "&") || (ch === "|" && command[i + 1] === "|")) {
      if (!finishSegment()) return null;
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
  if (quote !== null) return null;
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
      if (arg === "-E" || arg === "-r" || arg === "--regexp-extended") {
        continue;
      }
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

const isSafeRg = (args: readonly string[]): boolean => {
  for (const arg of args) {
    if (arg === "--") return true;
    if (
      arg === "--pre" ||
      arg.startsWith("--pre=") ||
      arg === "--pre-glob" ||
      arg.startsWith("--pre-glob=")
    ) {
      return false;
    }
  }
  return true;
};

const isSafeFd = (args: readonly string[]): boolean => {
  for (const arg of args) {
    if (arg === "--") return true;
    if (
      (arg.startsWith("-") && !arg.startsWith("--") && /[xX]/.test(arg)) ||
      arg === "--exec" ||
      arg.startsWith("--exec=") ||
      arg === "--exec-batch" ||
      arg.startsWith("--exec-batch=")
    ) {
      return false;
    }
  }
  return true;
};

const isSafeFind = (args: readonly string[]): boolean =>
  args.every((arg) => !UNSAFE_FIND_FLAGS.has(arg));

const isSafeTree = (args: readonly string[]): boolean => {
  for (const arg of args) {
    if (arg === "--") return true;
    if (
      (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("o")) ||
      arg === "--output" ||
      arg.startsWith("--output=")
    ) {
      return false;
    }
  }
  return true;
};

const checkSegments = (
  command: string,
  allowed: (words: readonly string[]) => boolean,
): boolean => {
  if (command.trim() === "" || hasShellTransform(command)) return false;
  const segments = splitShellSegments(command);
  return segments?.every(allowed) ?? false;
};

function isReadOnlySegment(words: readonly string[]): boolean {
  if (words.length < 2) return false;
  const prog = COMMAND_NAME.exec(words[0] ?? "")?.[1];
  if (!prog) return false;
  if (prog === "sed") return isReadOnlySed(words.slice(1));
  return PLAIN_READ_COMMANDS.has(prog);
}

function isReadOnlySearchSegment(words: readonly string[]): boolean {
  const prog = COMMAND_NAME.exec(words[0] ?? "")?.[1];
  if (!prog) return false;
  const args = words.slice(1);
  if (prog === "rg") return args.length > 0 && isSafeRg(args);
  if (prog === "fd") return isSafeFd(args);
  if (prog === "find") return isSafeFind(args);
  return args.length > 0 && PLAIN_SEARCH_COMMANDS.has(prog);
}

function isReadOnlyListSegment(words: readonly string[]): boolean {
  const prog = COMMAND_NAME.exec(words[0] ?? "")?.[1];
  if (!prog) return false;
  const args = words.slice(1);
  if (PLAIN_LIST_COMMANDS.has(prog)) return true;
  if (prog === "tree") return isSafeTree(args);
  if (prog === "find") return isSafeFind(args);
  if (prog === "fd") return isSafeFd(args);
  if (prog === "rg") return args.includes("--files") && isSafeRg(args);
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

const SEARCH_VALUE_FLAGS = new Set(["-A", "-B", "-C", "-g", "--glob", "-t", "--type", "-m", "-f"]);

/** Extracts the search word from a single `rg`/`grep` command when Codex omits `action.query`. */
export function searchQueryOf(command: string, rawPath: string): string {
  const segments = splitShellSegments(command);
  if (segments?.length !== 1) return "";
  const words = segments[0] ?? [];
  const prog = COMMAND_NAME.exec(words[0] ?? "")?.[1];
  if (!prog || (prog !== "rg" && !PLAIN_SEARCH_COMMANDS.has(prog))) return "";
  let endOptions = false;
  for (let i = 1; i < words.length; i += 1) {
    const arg = words[i] ?? "";
    if (!endOptions && arg === "--") {
      endOptions = true;
      continue;
    }
    if (!endOptions && (arg === "-e" || arg === "--regexp")) return words[i + 1] ?? "";
    if (!endOptions && arg.startsWith("--regexp=")) return arg.slice("--regexp=".length);
    if (!endOptions && SEARCH_VALUE_FLAGS.has(arg)) {
      i += 1;
      continue;
    }
    if (!endOptions && arg.startsWith("-") && arg.length > 1) continue;
    return arg === rawPath ? "" : arg;
  }
  return "";
}
