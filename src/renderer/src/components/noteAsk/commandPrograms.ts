/** A program a command runs, by its name; `admin` when `sudo` or `doas` runs it. */
export interface Program {
  name: string;
  admin: boolean;
}

/**
 * What a command's words say it runs (#3942): its programs, each once, and whether some of it runs
 * code the words don't show, so the card says so rather than say less than the command does.
 */
export interface CommandRead {
  programs: Program[];
  unread: boolean;
}

/** One part of a command, between pipes, `&&`, `;` and the like. */
interface Part {
  words: string[];
  /** It reads what the part before it writes, through a pipe. */
  piped: boolean;
  /** The text of its here-documents and here-strings. */
  fed: string[];
  /** The commands inside its `$( … )` and backticks. */
  inner: string[];
}

/** Words that lead a part of a command to the program after them. */
const LEADING = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "time"]);
/** Words that run the program, or the script, after them. */
const WRAPPERS = new Set(["command", "exec", "nohup", "builtin", "source", "."]);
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
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
/** Programs that run code written on the command line, by the options that give it. */
const INLINE = new Map<string, RegExp>([
  ["python", /^-[A-Za-z]*c$/],
  ["python3", /^-[A-Za-z]*c$/],
  ["python2", /^-[A-Za-z]*c$/],
  ["node", /^(-[A-Za-z]*[ep]|--eval|--print)$/],
  ["bun", /^(-e|--eval|-p|--print)$/],
  ["perl", /^-[A-Za-z0-9]*[eE]$/],
  ["ruby", /^-[A-Za-z]*e$/],
  ["php", /^-[A-Za-z]*r$/],
  ["osascript", /^-e$/],
  ["Rscript", /^-e$/],
  ["lua", /^-e$/],
  ["pwsh", /^-(c|command|encodedcommand|e|ec)$/i],
  ["powershell", /^-(c|command|encodedcommand|e|ec)$/i],
]);
/** `sudo`'s and `doas`'s options that take the word after them. */
const SUDO_TAKES = /^-[ugpChrDRTa]$/;
const XARGS_TAKES = /^-[ILnPsdEaJRS]$/;
const TIMEOUT_TAKES = /^-[sk]$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** A program word the command's words alone don't name: a variable, a substitution, a pattern. */
const UNNAMED = /[$`*?]/;
/** How deep a command inside a command is read before the rest counts as unread. */
const DEEPEST = 8;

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

const newPart = (piped = false): Part => ({ words: [], piped, fed: [], inner: [] });

/**
 * A command's parts, as a shell splits it: at a pipe, `&&`, `||`, `;`, `&`, a new line and a
 * subshell's brackets, never inside quotes, `$(…)` or `…`. Each part's words have their quotes
 * taken off; a comment and a redirection's target are no words of it.
 */
function partsOf(command: string): Part[] {
  const parts: Part[] = [];
  let part = newPart();
  let word: string | null = null;
  let target: "file" | "text" | null = null;
  const pending: { delimiter: string; part: Part }[] = [];
  const end = () => {
    if (word !== null && target === null) part.words.push(word);
    else if (word !== null && target === "text") part.fed.push(word);
    if (word !== null) target = null;
    word = null;
  };
  const split = (piped = false) => {
    end();
    target = null;
    if (part.words.length > 0 || part.fed.length > 0 || part.inner.length > 0) parts.push(part);
    part = newPart(piped);
  };
  const substitution = (open: number): number => {
    const close = closing(command, open);
    // `$((…))` is arithmetic, not a command.
    if (command[open + 1] !== "(") part.inner.push(command.slice(open + 1, close));
    word = (word ?? "") + command.slice(open - 1, close + 1);
    return close + 1;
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
      word = word ?? "";
      at++;
      while (at < command.length && command[at] !== '"') {
        if (command[at] === "\\" && at + 1 < command.length) {
          word += command[at + 1];
          at += 2;
        } else if (command.startsWith("$(", at)) {
          at = substitution(at + 1);
        } else if (command[at] === "`") {
          const close = command.indexOf("`", at + 1);
          const stop = close === -1 ? command.length : close;
          part.inner.push(command.slice(at + 1, stop));
          word += command.slice(at, stop + 1);
          at = stop + 1;
        } else {
          word += command[at];
          at++;
        }
      }
      at++;
    } else if (char === "$" && next === "(") {
      at = substitution(at + 1);
    } else if (char === "`") {
      const close = command.indexOf("`", at + 1);
      const stop = close === -1 ? command.length : close;
      part.inner.push(command.slice(at + 1, stop));
      word = (word ?? "") + command.slice(at, stop + 1);
      at = stop + 1;
    } else if (char === "#" && word === null) {
      const line = command.indexOf("\n", at);
      at = line === -1 ? command.length : line;
    } else if (char === "\n") {
      split();
      at++;
      for (const { delimiter, part: fedTo } of pending.splice(0)) {
        const lines: string[] = [];
        while (at < command.length) {
          const line = command.indexOf("\n", at);
          const stop = line === -1 ? command.length : line;
          const text = command.slice(at, stop);
          at = stop + 1;
          if (text.trim() === delimiter) break;
          lines.push(text);
        }
        fedTo.fed.push(lines.join("\n"));
      }
    } else if (char === " " || char === "\t" || char === "\r") {
      end();
      at++;
    } else if (char === "<" && next === "<" && command[at + 2] === "<") {
      end();
      at += 3;
      target = "text";
    } else if (char === "<" && next === "<") {
      end();
      at += 2;
      if (command[at] === "-") at++;
      while (command[at] === " " || command[at] === "\t") at++;
      let delimiter = "";
      while (at < command.length && !/[\s;&|<>()]/.test(command[at] as string)) {
        if (!/["'\\]/.test(command[at] as string)) delimiter += command[at];
        at++;
      }
      pending.push({ delimiter, part });
    } else if (char === "<" || char === ">") {
      // A redirection's file descriptor ("2>") is no word of the part, nor is its target.
      if (word !== null && /^\d+$/.test(word)) word = null;
      end();
      while (command[at] === "<" || command[at] === ">" || command[at] === "&") at++;
      // `<(…)` and `>(…)` run a command of their own: the bracket opens it as a part.
      target = command[at] === "(" ? null : "file";
    } else if (char === "|") {
      const piped = next !== "|";
      split(piped);
      at += next === "|" || next === "&" ? 2 : 1;
    } else if ("&;()".includes(char)) {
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

/** What one part runs: its program, what it runs in turn, and whether some of it can't be read. */
interface PartRead {
  program: Program | null;
  /** Commands written inside it that run too: a shell's `-c`, `eval`'s words, a shell's input. */
  commands: string[];
  /** Parts of its words that run as commands of their own: `xargs`'s, `find -exec`'s. */
  runs: Part[];
  unread: boolean;
}

/** Past the options of a program that runs another, to the program it runs. */
function pastOptions(words: readonly string[], from: number, takes: RegExp): number {
  let at = from;
  while (at < words.length && (words[at] as string).startsWith("-")) {
    at += takes.test(words[at] as string) ? 2 : 1;
  }
  return at;
}

/** The program a part of a command runs, past what leads it, and what runs through it. */
function readPart(part: Part): PartRead {
  const { words } = part;
  const read: PartRead = { program: null, commands: [], runs: [], unread: false };
  let at = 0;
  let admin = false;
  while (at < words.length) {
    const word = words[at] as string;
    if (ASSIGNMENT.test(word) || LEADING.has(word) || WRAPPERS.has(word)) at++;
    else if (word === "env") {
      at++;
      while (at < words.length && /^-|^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at] as string)) at++;
    } else if (word === "sudo" || word === "doas") {
      admin = true;
      at = pastOptions(words, at + 1, SUDO_TAKES);
    } else if (word === "timeout") {
      at = pastOptions(words, at + 1, TIMEOUT_TAKES) + 1;
    } else if (word === "nice") {
      at = pastOptions(words, at + 1, /^-n$/);
    } else break;
  }
  const word = words[at];
  if (word === undefined || NO_PROGRAM.has(word)) return read;
  if (UNNAMED.test(word)) return { ...read, unread: true };
  const name = nameOf(word);
  if (name === "") return read;
  read.program = { name, admin };
  const rest = words.slice(at + 1);
  const options = rest.filter((each) => each.startsWith("-"));
  const operands = rest.filter((each) => !each.startsWith("-"));
  const inline = INLINE.get(name);
  if (SHELLS.has(name)) {
    const code = rest.findIndex((each) => /^-[A-Za-z]*c$/.test(each));
    if (code !== -1) {
      const given = rest.slice(code + 1).find((each) => !each.startsWith("-"));
      if (given !== undefined) read.commands.push(given);
    } else if (part.fed.length > 0) read.commands.push(...part.fed);
    else if (operands.length === 0 || options.includes("-s")) read.unread = true;
  } else if (name === "eval") {
    read.commands.push(rest.join(" "));
  } else if (inline !== undefined) {
    if (
      options.some((each) => inline.test(each)) ||
      rest.includes("-") ||
      part.fed.length > 0 ||
      (part.piped && operands.length === 0)
    ) {
      read.unread = true;
    }
  } else if (name === "xargs") {
    const from = pastOptions(rest, 0, XARGS_TAKES);
    if (from < rest.length) read.runs.push({ ...newPart(), words: rest.slice(from) });
  } else if (name === "find") {
    for (let each = 0; each < rest.length; each++) {
      if (!/^-(exec|execdir|ok|okdir)$/.test(rest[each] as string)) continue;
      const stop = rest.findIndex((one, index) => index > each && (one === ";" || one === "+"));
      read.runs.push({ ...newPart(), words: rest.slice(each + 1, stop === -1 ? undefined : stop) });
    }
  }
  return read;
}

/**
 * What a command runs (#3942), read from its words alone: the first word of each of its parts,
 * past variables set for it, `env`, `sudo` and the like, by the last part of its path, in the order
 * it names them, each once; and the commands written inside it, in `$( … )`, a shell's `-c`,
 * `eval`, a shell's here-document, `xargs` and `find -exec`. It is `unread` where it runs code its
 * words don't show: a program named by a variable or a pattern, code given to a language on the
 * command line or through its input, a shell reading what another program writes.
 */
export function programsOf(command: string): CommandRead {
  const found: Program[] = [];
  let unread = false;
  const read = (text: string, depth: number) => {
    if (depth > DEEPEST) {
      unread = true;
      return;
    }
    const each = (part: Part) => {
      const { program, commands, runs, unread: partUnread } = readPart(part);
      if (partUnread) unread = true;
      if (
        program &&
        !found.some(({ name, admin }) => name === program.name && admin === program.admin)
      ) {
        found.push(program);
      }
      for (const inner of part.inner) read(inner, depth + 1);
      for (const given of commands) read(given, depth + 1);
      for (const run of runs) each(run);
    };
    for (const part of partsOf(text)) each(part);
  };
  read(command, 0);
  return { programs: found, unread };
}
