/** A program a command runs, by its name; `admin` when `sudo` runs it. */
export interface Program {
  name: string;
  admin: boolean;
}

/** Words that lead a part of a command to the program after them. */
const LEADING = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "time"]);
/** Words that run the program after them, taken with their own options. */
const WRAPPERS = new Set(["command", "exec", "nohup", "builtin"]);
/** Parts that run no program of their own: a loop's or a test's head, an end, a change of folder. */
const NO_PROGRAM = new Set([
  "for",
  "select",
  "case",
  "function",
  "fi",
  "done",
  "esac",
  "}",
  "in",
  "[",
  "[[",
  "test",
  "cd",
  "pushd",
  "popd",
  "export",
  "set",
  "unset",
  "local",
  "declare",
  "true",
  "false",
  ":",
]);
/** `sudo`'s options that take the word after them. */
const SUDO_TAKES = /^-[ugpChrDRT]$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** The index of the `)` that closes the `(` at `open`, quotes inside skipped; the end if none. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    const char = text[at];
    if (char === "\\") at++;
    else if (char === "'") {
      const close = text.indexOf("'", at + 1);
      if (close === -1) return text.length - 1;
      at = close;
    } else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return at;
  }
  return text.length - 1;
}

/**
 * A command's parts, each as its words with their quotes taken off, as a shell splits it: at a pipe,
 * `&&`, `||`, `;`, `&`, a new line and a subshell's brackets, never inside quotes, `$(…)` or `…`.
 * A here-document's lines, a comment and a redirection's target are no words of a part.
 */
function partsOf(command: string): string[][] {
  const parts: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  let target = false;
  const heredocs: string[] = [];
  const end = () => {
    if (word !== null && !target) words.push(word);
    else if (word !== null) target = false;
    word = null;
  };
  const split = () => {
    end();
    target = false;
    if (words.length > 0) parts.push(words);
    words = [];
  };
  let at = 0;
  while (at < command.length) {
    const char = command[at] as string;
    const next = command[at + 1];
    if (char === "\\") {
      if (next !== "\n") word = (word ?? "") + (next ?? "");
      at += 2;
    } else if (char === "'") {
      const close = command.indexOf("'", at + 1);
      const stop = close === -1 ? command.length : close;
      word = (word ?? "") + command.slice(at + 1, stop);
      at = stop + 1;
    } else if (char === '"') {
      let inside = "";
      at++;
      while (at < command.length && command[at] !== '"') {
        if (command[at] === "\\" && at + 1 < command.length) {
          inside += command[at + 1];
          at += 2;
        } else if (command.startsWith("$(", at)) {
          const close = closing(command, at + 1);
          inside += command.slice(at, close + 1);
          at = close + 1;
        } else {
          inside += command[at];
          at++;
        }
      }
      word = (word ?? "") + inside;
      at++;
    } else if (char === "$" && next === "(") {
      const close = closing(command, at + 1);
      word = (word ?? "") + command.slice(at, close + 1);
      at = close + 1;
    } else if (char === "`") {
      const close = command.indexOf("`", at + 1);
      const stop = close === -1 ? command.length : close;
      word = (word ?? "") + command.slice(at, stop + 1);
      at = stop + 1;
    } else if (char === "#" && word === null) {
      const line = command.indexOf("\n", at);
      at = line === -1 ? command.length : line;
    } else if (char === "\n") {
      split();
      at++;
      for (const delimiter of heredocs.splice(0)) {
        while (at < command.length) {
          const line = command.indexOf("\n", at);
          const stop = line === -1 ? command.length : line;
          const text = command.slice(at, stop);
          at = stop + 1;
          if (text.trim() === delimiter) break;
        }
      }
    } else if (char === " " || char === "\t" || char === "\r") {
      end();
      at++;
    } else if (char === "<" && next === "<" && command[at + 2] !== "<") {
      end();
      at += 2;
      if (command[at] === "-") at++;
      while (command[at] === " " || command[at] === "\t") at++;
      let delimiter = "";
      while (at < command.length && !/[\s;&|<>()]/.test(command[at] as string)) {
        if (!/["'\\]/.test(command[at] as string)) delimiter += command[at];
        at++;
      }
      heredocs.push(delimiter);
    } else if (char === "<" || char === ">") {
      // A redirection's file descriptor ("2>") is no word of the part, nor is its target.
      if (word !== null && /^\d+$/.test(word)) word = null;
      end();
      while (command[at] === "<" || command[at] === ">" || command[at] === "&") at++;
      target = true;
    } else if ("|&;()".includes(char)) {
      split();
      at++;
    } else {
      word = (word ?? "") + char;
      at++;
    }
  }
  split();
  return parts;
}

/** The name a program goes by: the last part of its path. */
const nameOf = (word: string) =>
  word
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() ?? "";

/** The program a part of a command runs, past what leads it, if it runs one. */
function programOf(words: readonly string[]): Program | null {
  let at = 0;
  let admin = false;
  while (at < words.length) {
    const word = words[at] as string;
    if (ASSIGNMENT.test(word) || LEADING.has(word) || WRAPPERS.has(word)) at++;
    else if (word === "env") {
      at++;
      while (at < words.length && /^-|^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at] as string)) at++;
    } else if (word === "sudo") {
      admin = true;
      at++;
      while (at < words.length && (words[at] as string).startsWith("-")) {
        at += SUDO_TAKES.test(words[at] as string) ? 2 : 1;
      }
    } else break;
  }
  const word = words[at];
  if (word === undefined || NO_PROGRAM.has(word)) return null;
  const name = nameOf(word);
  return name === "" ? null : { name, admin };
}

/**
 * The programs a command runs, in the order it names them, each once (#3942): the first word of
 * each of its parts, past variables set for it, `env`, `sudo` and the like, by the last part of its
 * path. Read from the command's words alone, so it says nothing of what a program does.
 */
export function programsOf(command: string): Program[] {
  const found: Program[] = [];
  for (const part of partsOf(command)) {
    const program = programOf(part);
    if (!program) continue;
    if (!found.some((each) => each.name === program.name && each.admin === program.admin)) {
      found.push(program);
    }
  }
  return found;
}
