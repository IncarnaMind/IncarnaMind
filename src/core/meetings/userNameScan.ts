/**
 * Single-pass linear Markdown scanner for replacing User placeholders (#4893), stepping over
 * code, math and link addresses with no regex backtracking, and recording top-level `\n\n`
 * boundaries so streamed replies scan only the active paragraph.
 */

export interface TokenMatch {
  token: string;
  length: number;
}

export interface ReplacedToken {
  text: string;
  consumeAfter: number;
}

export interface MarkdownScanCallbacks {
  matchToken(text: string, at: number): TokenMatch | null;
  replaceToken(
    text: string,
    token: string,
    fullStart: number,
    fullEnd: number,
    wrap: string | null,
    prevNonDecor: string,
  ): ReplacedToken | null;
  trimTail(tail: string): string;
}

export interface MarkdownScanResult {
  text: string;
  safeSealOffset: number;
  safeSealShownLen: number;
  safeSealPrevNonDecor: string;
}

const TRAILING_DECOR = /[\s*_~`'"]+$/u;
const BLOCK_BREAK_LINE = /[ \t]*(?:[-*+] |\d+\. |[|｜]|#|>)/y;
const REF_DEF_LINE = /[ \t]{0,3}\[[^\]]+\]:[ \t]*\S+/y;
const AUTO_LINK = /<(?:https?:\/\/|mailto:)[^<>\s]+>/iy;
const BARE_URL = /https?:\/\/[^\s<>"'`]+/iy;
const EMPHASIS_MARK = /(?:\*{1,3}|_{1,2}|~~)/y;

const execAt = (pattern: RegExp, text: string, at: number): RegExpExecArray | null => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};

const isEscaped = (text: string, at: number): boolean => {
  let backslashes = 0;
  for (let i = at - 1; i >= 0 && text[i] === "\\"; i -= 1) backslashes += 1;
  return backslashes % 2 === 1;
};

const lastNonDecorOf = (text: string, end: number, fallback: string): string =>
  text
    .slice(Math.max(0, end - 64), end)
    .replace(TRAILING_DECOR, "")
    .slice(-1) || fallback;

type Span = { end: number; closed: boolean };

function matchFenceAt(text: string, at: number): Span | null {
  if (at > 0 && text[at - 1] !== "\n") return null;
  let i = at;
  for (let n = 0; n < 3 && (text[i] === " " || text[i] === "\t"); n += 1) i += 1;
  const ch = text[i];
  if (ch !== "`" && ch !== "~") return null;
  let run = 0;
  while (text[i + run] === ch) run += 1;
  if (run < 3) return null;
  const lineEnd = text.indexOf("\n", i + run);
  if (lineEnd === -1) return { end: text.length, closed: false };
  if (ch === "`" && text.slice(i + run, lineEnd).includes("`")) return null;
  for (let pos = lineEnd + 1; pos < text.length; ) {
    const nextNl = text.indexOf("\n", pos);
    const eol = nextNl === -1 ? text.length : nextNl;
    let c = pos;
    for (let n = 0; n < 3 && (text[c] === " " || text[c] === "\t"); n += 1) c += 1;
    let closeRun = 0;
    while (c + closeRun < eol && text[c + closeRun] === ch) closeRun += 1;
    if (closeRun >= run) {
      let rest = c + closeRun;
      while (rest < eol && (text[rest] === " " || text[rest] === "\t")) rest += 1;
      if (rest === eol) return { end: eol, closed: true };
    }
    pos = eol + 1;
  }
  return { end: text.length, closed: false };
}

function matchInlineCodeAt(text: string, at: number, trimPartial: boolean): Span | null {
  if (text[at] !== "`" || (at > 0 && text[at - 1] === "`")) return null;
  let run = 0;
  while (text[at + run] === "`") run += 1;
  let i = at + run;
  let sawNewline = false;
  while (i < text.length) {
    if (text[i] === "\n") {
      sawNewline = true;
      if (text[i + 1] === "\n" || execAt(BLOCK_BREAK_LINE, text, i + 1)) return null;
      i += 1;
      continue;
    }
    if (text[i] === "`") {
      let closeRun = 0;
      while (text[i + closeRun] === "`") closeRun += 1;
      if (closeRun === run) return { end: i + closeRun, closed: true };
      i += closeRun;
      continue;
    }
    i += 1;
  }
  return trimPartial && !sawNewline ? { end: text.length, closed: false } : null;
}

function matchMathAt(text: string, at: number, trimPartial: boolean): Span | null {
  if (isEscaped(text, at)) return null;
  const ch = text[at];
  if (ch === "$") {
    if (text[at + 1] === "$") {
      for (let i = at + 2; i < text.length - 1; i += 1) {
        if (text[i] === "$" && text[i + 1] === "$" && !isEscaped(text, i)) {
          return { end: i + 2, closed: true };
        }
      }
      return trimPartial ? { end: text.length, closed: false } : null;
    }
    if (at > 0 && text[at - 1] === "$") return null;
    const afterOpen = text[at + 1];
    if (!afterOpen || /\s/.test(afterOpen) || afterOpen === "$") return null;
    let sawNewline = false;
    for (let i = at + 1; i < text.length; i += 1) {
      if (text[i] === "\\") {
        i += 1;
        continue;
      }
      if (text[i] === "\n") {
        sawNewline = true;
        if (text[i + 1] === "\n") return null;
        continue;
      }
      if (
        text[i] === "$" &&
        !/\s/.test(text[i - 1] ?? "") &&
        text[i + 1] !== "$" &&
        !/\d/.test(text[i + 1] ?? "")
      ) {
        return { end: i + 1, closed: true };
      }
    }
    return trimPartial && !sawNewline ? { end: text.length, closed: false } : null;
  }
  if (ch === "\\" && (text[at + 1] === "(" || text[at + 1] === "[")) {
    const isBlock = text[at + 1] === "[";
    const closer = isBlock ? "]" : ")";
    let sawNewline = false;
    for (let i = at + 2; i < text.length - 1; i += 1) {
      if (text[i] === "\n") {
        sawNewline = true;
        if (text[i + 1] === "\n") return null;
      }
      if (text[i] === "\\" && text[i + 1] === closer && !isEscaped(text, i)) {
        return { end: i + 2, closed: true };
      }
    }
    return trimPartial && (isBlock || !sawNewline) ? { end: text.length, closed: false } : null;
  }
  return null;
}

function matchLinkDestAt(text: string, at: number, trimPartial: boolean): Span | null {
  let i = at + 2;
  if (text[i] === "<") {
    const close = text.indexOf(">", i + 1);
    const nl = text.indexOf("\n", i + 1);
    return close !== -1 && (nl === -1 || close < nl) && text[close + 1] === ")"
      ? { end: close + 2, closed: true }
      : null;
  }
  let depth = 0;
  for (; i < text.length; i += 1) {
    const c = text[i];
    if (c === "\n") return null;
    if (c === "\\") {
      i += 1;
      continue;
    }
    if (c === "(") depth += 1;
    else if (c === ")") {
      if (depth === 0) return { end: i + 1, closed: true };
      depth -= 1;
    }
  }
  return trimPartial ? { end: text.length, closed: false } : null;
}

export function scanMarkdownUserName(
  text: string,
  trimPartial: boolean,
  cb: MarkdownScanCallbacks,
  prevNonDecor = "",
): MarkdownScanResult {
  let out = "";
  let i = 0;
  let plainStart = 0;
  let safeSealOffset = 0;
  let safeSealShownLen = 0;
  let safeSealPrevNonDecor = prevNonDecor;
  let inProtectedEnd = false;
  let lastProtectedEnd = 0;

  const flushUpTo = (end: number) => {
    if (end > plainStart) {
      out += text.slice(plainStart, end);
      plainStart = end;
    }
  };
  const skip = (end: number, closed = true) => {
    if (!closed) inProtectedEnd = true;
    lastProtectedEnd = end;
    i = end;
  };

  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n" && text[i + 1] === "\n") {
      let endNl = i + 2;
      while (text[endNl] === "\n") endNl += 1;
      flushUpTo(endNl);
      safeSealOffset = endNl;
      safeSealShownLen = out.length;
      safeSealPrevNonDecor = lastNonDecorOf(text, i, prevNonDecor);
      i = endNl;
      continue;
    }
    if (i === 0 || text[i - 1] === "\n") {
      const fence = matchFenceAt(text, i);
      if (fence) {
        skip(fence.end, fence.closed);
        continue;
      }
      const refMatch = execAt(REF_DEF_LINE, text, i);
      if (refMatch) {
        skip(i + refMatch[0].length);
        continue;
      }
    }
    if (ch === "`") {
      const code = matchInlineCodeAt(text, i, trimPartial);
      if (code) skip(code.end, code.closed);
      else while (text[i] === "`") i += 1;
      continue;
    }
    const protectedSpan =
      ch === "$" || (ch === "\\" && (text[i + 1] === "(" || text[i + 1] === "["))
        ? matchMathAt(text, i, trimPartial)
        : ch === "]" && text[i + 1] === "("
          ? matchLinkDestAt(text, i, trimPartial)
          : null;
    if (protectedSpan) {
      skip(protectedSpan.end, protectedSpan.closed);
      continue;
    }
    const urlMatch =
      ch === "<"
        ? execAt(AUTO_LINK, text, i)
        : ch === "h" || ch === "H"
          ? execAt(BARE_URL, text, i)
          : null;
    if (urlMatch) {
      skip(i + urlMatch[0].length);
      continue;
    }
    if ((ch === "*" || ch === "_" || ch === "~") && !isEscaped(text, i)) {
      const wrap = execAt(EMPHASIS_MARK, text, i)?.[0];
      const tokStart = wrap ? i + wrap.length : 0;
      const tok = wrap ? cb.matchToken(text, tokStart) : null;
      if (wrap && tok && text.startsWith(wrap, tokStart + tok.length)) {
        const fullEnd = tokStart + tok.length + wrap.length;
        const replaced = cb.replaceToken(text, tok.token, i, fullEnd, wrap, prevNonDecor);
        if (replaced) {
          flushUpTo(i);
          out += replaced.text;
          plainStart = i = fullEnd + replaced.consumeAfter;
        } else i = fullEnd;
        continue;
      }
    }
    if (ch === "{" || ch === "｛") {
      const tok = cb.matchToken(text, i);
      if (tok) {
        const fullEnd = i + tok.length;
        const replaced = cb.replaceToken(text, tok.token, i, fullEnd, null, prevNonDecor);
        if (replaced) {
          flushUpTo(i);
          out += replaced.text;
          plainStart = i = fullEnd + replaced.consumeAfter;
        } else i = fullEnd;
        continue;
      }
    }
    i += 1;
  }

  flushUpTo(text.length);
  if (trimPartial && !inProtectedEnd && lastProtectedEnd !== text.length) {
    return { text: cb.trimTail(out), safeSealOffset, safeSealShownLen, safeSealPrevNonDecor };
  }
  return { text: out, safeSealOffset, safeSealShownLen, safeSealPrevNonDecor };
}
