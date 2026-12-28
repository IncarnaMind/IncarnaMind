/**
 * Splits shared quotation marks, ellipses and em-dashes (`‘ ’ “ ” … —`) into Chinese-context spans
 * so English text draws them from the Latin font and Chinese text from the Chinese font, including
 * inside a paragraph that mixes both scripts.
 */

export interface PunctuationSpan {
  start: number;
  end: number;
}

const AMBIGUOUS_PUNCT = /[‘’“”…—]/u;
/** Han ideographs (including supplementary planes) and CJK-specific punctuation/fullwidth characters. */
const CJK_CHAR = /[\p{Script=Han}\u3000-\u303F\uFF00-\uFFEF]/u;
const LATIN_WORD = /[A-Za-z0-9\u00C0-\u024F]/u;

const isCjkAt = (text: string, index: number): boolean => {
  if (index < 0 || index >= text.length) return false;
  const code = text.charCodeAt(index);
  const at = code >= 0xdc00 && code <= 0xdfff && index > 0 ? index - 1 : index;
  const cp = text.codePointAt(at);
  return cp !== undefined && CJK_CHAR.test(String.fromCodePoint(cp));
};
const isLatin = (char: string | undefined): boolean => char !== undefined && LATIN_WORD.test(char);

function prevNonSpaceIndex(text: string, from: number): number {
  for (let i = from - 1; i >= 0; i--) {
    if (!/\s/u.test(text[i] ?? "")) return i;
  }
  return -1;
}

function nextNonSpaceIndex(text: string, from: number): number {
  for (let i = from + 1; i < text.length; i++) {
    if (!/\s/u.test(text[i] ?? "")) return i;
  }
  return -1;
}

function hasCjkBetween(text: string, start: number, end: number): boolean {
  return CJK_CHAR.test(text.slice(start, end));
}

function isLatinApostrophe(text: string, index: number): boolean {
  if (text[index] !== "’") return false;
  const before = text[index - 1];
  const after = text[index + 1];
  // Contractions and possessives: "don’t", "author’s", "students’ ".
  if (isLatin(before) && isLatin(after)) return true;
  if (isLatin(before) && (after === undefined || /\s|[.,;:!?)\]]/u.test(after))) return true;
  return false;
}

/**
 * UTF-16 spans of shared punctuation (`‘ ’ “ ” … —`) in `text` that belong to Chinese text.
 * Adjacent spans are merged. Returns empty when `text` has no CJK characters or none of those marks.
 */
export function cjkPunctuationSpans(text: string): PunctuationSpan[] {
  if (!AMBIGUOUS_PUNCT.test(text) || !CJK_CHAR.test(text)) return [];

  const marked = new Uint8Array(text.length);
  const openDouble: number[] = [];
  const openSingle: number[] = [];

  const markQuotePair = (open: number, close: number) => {
    if (
      hasCjkBetween(text, open + 1, close) ||
      isCjkAt(text, open - 1) ||
      isCjkAt(text, close + 1)
    ) {
      marked[open] = 1;
      marked[close] = 1;
    }
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "“") {
      openDouble.push(i);
    } else if (ch === "”") {
      const open = openDouble.pop();
      if (open !== undefined) {
        markQuotePair(open, i);
      } else {
        const prev = prevNonSpaceIndex(text, i);
        if ((prev >= 0 && isCjkAt(text, prev)) || isCjkAt(text, i + 1)) marked[i] = 1;
      }
    } else if (ch === "‘") {
      openSingle.push(i);
    } else if (ch === "’") {
      if (isLatinApostrophe(text, i)) continue;
      const open = openSingle.pop();
      if (open !== undefined) {
        markQuotePair(open, i);
      } else {
        const prev = prevNonSpaceIndex(text, i);
        if ((prev >= 0 && isCjkAt(text, prev)) || isCjkAt(text, i + 1)) marked[i] = 1;
      }
    }
  }

  for (const open of [...openDouble, ...openSingle]) {
    const next = nextNonSpaceIndex(text, open);
    if ((next >= 0 && isCjkAt(text, next)) || isCjkAt(text, open - 1)) marked[open] = 1;
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== "…" && ch !== "—") continue;
    let end = i + 1;
    while (end < text.length && text[end] === ch) end++;
    const doubled = end - i >= 2;
    const prevMarked = i > 0 && marked[i - 1] === 1;
    const nextMarked = end < text.length && marked[end] === 1;
    const chinese =
      doubled || isCjkAt(text, i - 1) || isCjkAt(text, end) || prevMarked || nextMarked;
    if (chinese) {
      for (let j = i; j < end; j++) marked[j] = 1;
    }
    i = end - 1;
  }

  const spans: PunctuationSpan[] = [];
  for (let i = 0; i < marked.length; i++) {
    if (marked[i] !== 1) continue;
    const start = i;
    while (i + 1 < marked.length && marked[i + 1] === 1) i++;
    spans.push({ start, end: i + 1 });
  }
  return spans;
}

const SKIP_TAGS = new Set(["code", "pre", "script", "style", "svg", "math"]);
const BLOCK_TAGS = new Set([
  "p",
  "div",
  "li",
  "td",
  "th",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "figcaption",
  "section",
  "article",
  "main",
  "header",
  "footer",
  "tr",
  "br",
]);

interface HtmlToken {
  kind: "tag" | "text";
  raw: string;
  skip: boolean;
}

const TAG_RE = /<[^>]+>/gu;

const ENTITY_AT_START = /^&(?:amp|lt|gt|quot|#39);/u;
const ENTITY_GLOBAL = /&(?:amp|lt|gt|quot|#39);/gu;
const ENTITY_VALUES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

function decodeMinimal(raw: string): string {
  return raw.replace(ENTITY_GLOBAL, (entity) => ENTITY_VALUES[entity] ?? entity);
}

function wrapTextSlice(raw: string, spans: readonly PunctuationSpan[]): string {
  if (spans.length === 0) return raw;
  const rawIndex: number[] = [];
  for (let i = 0; i < raw.length; ) {
    rawIndex.push(i);
    if (raw[i] === "&") {
      const entity = ENTITY_AT_START.exec(raw.slice(i));
      if (entity) {
        i += entity[0].length;
        continue;
      }
    }
    i++;
  }
  rawIndex.push(raw.length);

  let out = "";
  let cursor = 0;
  for (const { start, end } of spans) {
    const rawStart = rawIndex[start] ?? raw.length;
    const rawEnd = rawIndex[end] ?? raw.length;
    out += raw.slice(cursor, rawStart);
    out += `<span class="cjk-punct" lang="zh-CN">${raw.slice(rawStart, rawEnd)}</span>`;
    cursor = rawEnd;
  }
  out += raw.slice(cursor);
  return out;
}

/**
 * Wraps Chinese-context shared punctuation (`‘ ’ “ ” … —`) inside HTML blocks in
 * `<span class="cjk-punct" lang="zh-CN">…</span>`, leaving English punctuation, code blocks and
 * markup untouched. Sees across inline tags (`<strong>`, `<em>`, `<a>`) within each block.
 */
export function markCjkPunctuationInHtml(html: string): string {
  if (!AMBIGUOUS_PUNCT.test(html) || !CJK_CHAR.test(html)) return html;

  const tokens: HtmlToken[] = [];
  let skipDepth = 0;
  let last = 0;
  for (const match of html.matchAll(TAG_RE)) {
    const at = match.index;
    if (at > last) tokens.push({ kind: "text", raw: html.slice(last, at), skip: skipDepth > 0 });
    const raw = match[0];
    const tagMatch = /^<(\/?)([a-zA-Z0-9-]+)/u.exec(raw);
    const closing = tagMatch?.[1] === "/";
    const name = tagMatch?.[2]?.toLowerCase() ?? "";
    const selfClosing = raw.endsWith("/>");
    if (SKIP_TAGS.has(name) && !selfClosing) {
      if (closing) skipDepth = Math.max(0, skipDepth - 1);
      else skipDepth++;
    }
    const isBlock = BLOCK_TAGS.has(name) || (SKIP_TAGS.has(name) && name !== "code");
    tokens.push({ kind: "tag", raw, skip: isBlock });
    last = at + raw.length;
  }
  if (last < html.length) tokens.push({ kind: "text", raw: html.slice(last), skip: skipDepth > 0 });

  // Process contiguous text runs within each block boundary so inline tags don't hide neighbours.
  const out: string[] = [];
  let runStart = 0;
  const flushRun = (end: number) => {
    const pieces: { tokenIndex: number; start: number; end: number; decoded: string }[] = [];
    let combined = "";
    for (let i = runStart; i < end; i++) {
      const token = tokens[i];
      if (token?.kind !== "text") continue;
      if (token.skip) {
        combined += "\uFFFC";
        continue;
      }
      const decoded = decodeMinimal(token.raw);
      const start = combined.length;
      combined += decoded;
      pieces.push({ tokenIndex: i, start, end: combined.length, decoded });
    }
    const spans = cjkPunctuationSpans(combined);
    const byToken = new Map<number, PunctuationSpan[]>();
    if (spans.length > 0) {
      for (const piece of pieces) {
        const local: PunctuationSpan[] = [];
        for (const span of spans) {
          const s = Math.max(span.start, piece.start);
          const e = Math.min(span.end, piece.end);
          if (s < e) local.push({ start: s - piece.start, end: e - piece.start });
        }
        if (local.length > 0) byToken.set(piece.tokenIndex, local);
      }
    }
    for (let i = runStart; i < end; i++) {
      const token = tokens[i];
      if (!token) continue;
      const local = byToken.get(i);
      out.push(local ? wrapTextSlice(token.raw, local) : token.raw);
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token?.kind === "tag" && token.skip) {
      flushRun(i);
      out.push(token.raw);
      runStart = i + 1;
    }
  }
  flushRun(tokens.length);
  return out.join("");
}
