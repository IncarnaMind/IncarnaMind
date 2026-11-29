/**
 * A command's words as a POSIX shell parses them, read strictly: one with anything the shell would
 * make other words of is not read at all. Shared by what a card says a command does (#3942) and by
 * what steers the AI (#3947).
 */

/** A word of a command: where it is in it, and what the shell makes of it. */
export interface Word {
  at: number;
  to: number;
  value: string;
  /** Whether it starts with a "~" the shell takes for the home folder. */
  fromHome: boolean;
  /** Whether a redirection opens it, which may write it. */
  redirected: boolean;
  /** For a word a redirection opens: whether it may write it, as `>`, `>>` and `<>` do. */
  written: boolean;
  /**
   * For a word after `>&` or `<&`: whether it is a descriptor the redirection copies or closes, as
   * in `2>&1`, which opens no file.
   */
  copied: boolean;
}

/** What ends a word, after which a "~" that starts it is the home folder. */
const ENDS_WORD = new Set([undefined, "/", " ", "\t", "\n", ";", "|", "&", "<", ">"]);

/**
 * A command's simple commands, each its words, as a POSIX shell parses them; null for one with an
 * expansion, a substitution, a brace, a group, a here-document, a "~" naming someone's home folder
 * or an unclosed quote, which can make words of a command other than they read, or with what zsh
 * or bash alone expand: a word that starts with "=", or a "~" after "=" or ":". Comments are left
 * out, and so are the numbers of a redirection (`2>`).
 */
export function simpleCommandsOf(command: string): Word[][] | null {
  const commands: Word[][] = [[]];
  let word: Word | null = null;
  let redirecting: "in" | "out" | null = null;
  let copying = false;
  const end = (to: number) => {
    if (word !== null) {
      commands.at(-1)?.push({ ...word, to, copied: copying && /^(?:\d+|-)$/.test(word.value) });
      copying = false;
    }
    word = null;
  };
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i] ?? "";
    const before = command[i - 1] ?? "";
    // `&` in `>&`, `<&` and `&>`, and `|` in `>|`, are part of a redirection.
    const redirect =
      (c === "&" && (/[<>]/.test(before) || command[i + 1] === ">")) ||
      (c === "|" && word === null && before === ">");
    if (word === null && c === "\\" && command[i + 1] === "\n") i += 1;
    else if (word === null && c === "#") {
      const line = command.indexOf("\n", i);
      i = (line < 0 ? command.length : line) - 1;
    } else if (c === " " || c === "\t") end(i);
    else if (c === "\n" || c === ";" || ((c === "|" || c === "&") && !redirect)) {
      end(i);
      redirecting = null;
      copying = false;
      commands.push([]);
    } else if (c === "<" || c === ">" || c === "&" || c === "|") {
      if (command.startsWith("<<", i)) return null;
      // The digits just before it, as in 2>, are what it redirects, not a word.
      if (word !== null && /^\d+$/.test(command.slice(word.at, i))) word = null;
      end(i);
      if (c === ">" || redirecting === null) redirecting = c === "<" ? "in" : "out";
      if (c === "&" && /[<>]/.test(before)) copying = true;
    } else if ("$`(){}".includes(c)) return null;
    else if (c === "~" && word !== null && /[=:]/.test(before)) return null;
    else {
      if (word === null) {
        const fromHome = c === "~";
        if (c === "=" || (fromHome && !ENDS_WORD.has(command[i + 1]))) return null;
        word = {
          at: i,
          to: i,
          value: "",
          fromHome,
          redirected: redirecting !== null,
          written: redirecting === "out",
          copied: false,
        };
        redirecting = null;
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
export const READERS = new Set([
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
export const readFilesOf = ([program, ...rest]: Word[]): Word[] | null =>
  READERS.has(program?.value ?? "") ? rest.filter((word) => !word.redirected) : null;
