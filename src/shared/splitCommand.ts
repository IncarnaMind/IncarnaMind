/**
 * Splits a user-entered command line (e.g. `mytool acp` or `"/path/with spaces/mytool" --acp`)
 * into a program and argument list without invoking a shell (#4049).
 */
export type SplitCommandResult =
  | { ok: true; program: string; args: readonly string[] }
  | { ok: false; reason: "empty" | "unterminated-quote" | "shell-syntax" };

const SHELL_META = /[|&;<>`\n\r]/;

/**
 * Parses `raw` into `[program, ...args]` using POSIX-style quoting (`'...'`, `"..."`) without
 * shell expansion. Rejects shell control operators (`|`, `&&`, `;`, redirects, backticks, `$(`).
 */
export function splitCommand(raw: string): SplitCommandResult {
  const input = raw.trim();
  if (input === "") return { ok: false, reason: "empty" };

  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] ?? "";

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      // Treat backslashes literally inside double quotes so Windows UNC paths ("\\server\share")
      // and trailing separators ("C:\dir\") are never altered or mistaken for an escaped quote.
      if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    // Outside quotes: reject shell control syntax so commands are never mistaken for shell pipelines.
    if (SHELL_META.test(ch) || (ch === "$" && input[i + 1] === "(")) {
      return { ok: false, reason: "shell-syntax" };
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (ch === "\\" && i + 1 < input.length) {
      const next = input[i + 1] ?? "";
      // Preserve Windows path separators (e.g. C:\bin\tool.exe) while supporting escaped spaces/quotes.
      if (/\s/.test(next) || next === '"' || next === "'") {
        current += next;
        inToken = true;
        i += 1;
        continue;
      }
    }

    current += ch;
    inToken = true;
  }

  if (quote !== null) return { ok: false, reason: "unterminated-quote" };
  if (inToken) tokens.push(current);

  const [program, ...args] = tokens;
  if (!program) return { ok: false, reason: "empty" };
  return { ok: true, program, args };
}
