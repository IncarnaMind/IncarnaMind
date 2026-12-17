/**
 * Read-only shell command allowlists for Codex `commandExecution` actions on the conversation-files
 * path (#4392): verifies every shell segment and option against positive allowlists before trusting
 * Codex's `read`, `search`, or `listFiles` classification so chained, mutating, or unknown-flag
 * commands stay raw `command` steps.
 */

const PLAIN_READ_COMMANDS = new Set(["cat", "head", "tail", "nl", "wc"]);
const PLAIN_SEARCH_COMMANDS = new Set(["grep", "egrep", "fgrep"]);
const PLAIN_LIST_COMMANDS = new Set(["ls", "dir"]);
const COMMAND_NAME = /^(?:\/(?:usr\/)?bin\/)?([a-z]+)$/;
const SAFE_SED_SCRIPT = /^[0-9,$;pq=\s]+$/;

interface OptionAllowlist {
  readonly shortBool: ReadonlySet<string>;
  readonly shortValue: ReadonlySet<string>;
  readonly longBool: ReadonlySet<string>;
  readonly longValue: ReadonlySet<string>;
  readonly longOptionalValue?: ReadonlySet<string>;
}

const chars = (letters: string): ReadonlySet<string> => new Set([...letters]);
const words = (list: string): ReadonlySet<string> =>
  new Set(list.trim().split(/\s+/).filter(Boolean));

const RG_OPTIONS: OptionAllowlist = {
  shortBool: chars(".0FHILNPSUabchilnopqsuvwx"),
  shortValue: chars("ABCEMTdefgjmrt"),
  longBool: words(`
    binary byte-offset case-sensitive column count count-matches files files-with-matches
    files-without-match fixed-strings follow glob-case-insensitive heading hidden ignore-case
    invert-match json line-number line-regexp multiline multiline-dotall no-column no-config
    no-filename no-follow no-heading no-ignore no-ignore-dot no-ignore-global no-ignore-parent
    no-ignore-vcs no-line-number no-messages no-unicode null null-data one-file-system
    only-matching passthru pcre2 quiet smart-case stats text trim unicode unrestricted vimgrep
    with-filename word-regexp
  `),
  longValue: words(`
    after-context before-context context context-separator encoding engine field-context-separator
    field-match-separator file glob iglob ignore-file max-columns max-columns-preview max-count
    max-depth max-filesize path-separator regexp replace sort sortr threads type type-not
  `),
  longOptionalValue: words("color"),
};

const GREP_OPTIONS: OptionAllowlist = {
  shortBool: chars("EFGHILPRUZabchilnoqrsuvwxz"),
  shortValue: chars("ABCDdefm"),
  longBool: words(`
    basic-regexp byte-offset count dereference-recursive extended-regexp files-with-matches
    files-without-match fixed-strings ignore-case invert-match line-buffered line-number
    line-regexp no-filename no-ignore-case no-messages null null-data only-matching perl-regexp
    quiet recursive silent text with-filename word-regexp
  `),
  longValue: words(`
    after-context before-context binary-files context devices directories exclude exclude-dir
    exclude-from file include label max-count regexp
  `),
  longOptionalValue: words("color colour"),
};

const FD_OPTIONS: OptionAllowlist = {
  shortBool: chars("01FHILagipqsu"),
  shortValue: chars("EScdetjo"),
  longBool: words(`
    absolute-path case-sensitive fixed-strings follow full-path glob hidden ignore-case no-ignore
    no-ignore-parent no-ignore-vcs one-file-system print0 prune quiet show-errors strip-cwd-prefix
    unrestricted
  `),
  longValue: words(`
    base-directory changed-before changed-within color exact-depth exclude extension format
    ignore-file max-depth max-results min-depth path-separator search-path size threads type
  `),
};

const TREE_OPTIONS: OptionAllowlist = {
  shortBool: chars("ACDFJNQSUXacdfghilnpqrstuvx"),
  shortValue: chars("ILP"),
  longBool: words(`
    ascii device dirsfirst du filesfirst gitignore ignore-case info inodes matchdirs metafirst
    noindent noreport prune si
  `),
  longValue: words("charset filelimit sort timefmt"),
};

const LS_OPTIONS: OptionAllowlist = {
  shortBool: chars("1ABCFGHLNQRSUXabcdfghiklmnopqrstuvx"),
  shortValue: chars("Iw"),
  longBool: words(`
    all almost-all classify dereference directory full-time group-directories-first human-readable
    inode literal no-group numeric-uid-gid quote-name recursive reverse size
  `),
  longValue: words("format hide ignore indicator-style quoting-style sort time time-style width"),
  longOptionalValue: words("color hyperlink"),
};

const FIND_BOOL_PRIMARIES = words(`
  ! , -a -and -depth -E -empty -executable -false -H -ignore_readdir_race -L -ls -mount
  -noignore_readdir_race -noleaf -not -o -or -P -print -print0 -prune -quit -readable -true
  -writable -xdev
`);

const FIND_VALUE_PRIMARIES = words(`
  -amin -atime -cmin -ctime -group -ilname -iname -inum -ipath -iregex -iwholename -links -lname
  -maxdepth -mindepth -mmin -mtime -name -newer -path -perm -regex -regextype -samefile -size
  -type -user -wholename -xtype
`);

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
  const finishSegment = () => {
    finishWord();
    if (wordsOut.length === 0) return false;
    segments.push(wordsOut);
    wordsOut = [];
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

function isAllowedOptions(
  args: readonly string[],
  spec: OptionAllowlist,
  requiredLong?: string,
): boolean {
  let sawRequired = requiredLong === undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--") return sawRequired;
    if (arg === "-" || !arg.startsWith("-")) continue;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (eq >= 0) {
        if (spec.longValue.has(name) || spec.longOptionalValue?.has(name)) continue;
        return false;
      }
      if (spec.longBool.has(name) || spec.longOptionalValue?.has(name)) {
        if (name === requiredLong) sawRequired = true;
        continue;
      }
      if (spec.longValue.has(name)) {
        if (i + 1 >= args.length) return false;
        i += 1;
        continue;
      }
      return false;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j] ?? "";
      if (spec.shortBool.has(ch)) continue;
      if (spec.shortValue.has(ch)) {
        if (j + 1 < arg.length) break;
        if (i + 1 >= args.length) return false;
        i += 1;
        break;
      }
      return false;
    }
  }
  return sawRequired;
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

function isSafeFind(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-") || arg === "-") continue;
    if (FIND_BOOL_PRIMARIES.has(arg)) continue;
    if (FIND_VALUE_PRIMARIES.has(arg)) {
      if (i + 1 >= args.length) return false;
      i += 1;
      continue;
    }
    return false;
  }
  return true;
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
