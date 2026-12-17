/**
 * Positive option allowlists for read-only search and directory-listing commands executed by
 * Codex (`rg`, `grep`/`egrep`/`fgrep`, `fd`, `tree`, `ls`/`dir`, `find`) (#4392).
 * Unknown options and option-value `--` bypasses (e.g. `rg -e -- --pre`, `tree -P -- -o`) return
 * false so the command stays a raw `command` step.
 */

export interface OptionAllowlist {
  readonly shortBool: ReadonlySet<string>;
  readonly shortValue: ReadonlySet<string>;
  readonly shortValueMustEndWord?: boolean;
  readonly shortValueAttachedDigits?: ReadonlySet<string>;
  readonly longBool: ReadonlySet<string>;
  readonly longValue: ReadonlySet<string>;
  readonly longOptionalValue?: ReadonlySet<string>;
}

const chars = (letters: string): ReadonlySet<string> => new Set([...letters]);
const words = (list: string): ReadonlySet<string> =>
  new Set(list.trim().split(/\s+/).filter(Boolean));

export const RG_OPTIONS: OptionAllowlist = {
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

export const GREP_OPTIONS: OptionAllowlist = {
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

export const FD_OPTIONS: OptionAllowlist = {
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

export const TREE_OPTIONS: OptionAllowlist = {
  shortBool: chars("ACDFJNQSUXacdfghilnpqrstuvx"),
  shortValue: chars("ILP"),
  shortValueMustEndWord: true,
  shortValueAttachedDigits: chars("L"),
  longBool: words(`
    ascii device dirsfirst du filesfirst gitignore ignore-case info inodes matchdirs metafirst
    noindent noreport prune si
  `),
  longValue: words("charset filelimit sort timefmt"),
};

export const LS_OPTIONS: OptionAllowlist = {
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
 * Verifies every option before end-of-options (`--`) is in `spec`, stepping over option values so
 * `--` given as an option value never terminates option checking.
 */
export function isAllowedOptions(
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
        if (j + 1 < arg.length) {
          if (!spec.shortValueMustEndWord) break;
          if (spec.shortValueAttachedDigits?.has(ch) && /^\d+$/.test(arg.slice(j + 1))) break;
          return false;
        }
        if (i + 1 >= args.length) return false;
        i += 1;
        break;
      }
      return false;
    }
  }
  return sawRequired;
}

/** Verifies every `find` primary is in the positive read-only allowlist. */
export function isSafeFind(args: readonly string[]): boolean {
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
