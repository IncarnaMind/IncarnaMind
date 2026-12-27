/**
 * How Citations inside an exported User footnote stay separated from the surrounding sentence
 * across Word, PDF, and HTML: in-text styles use the same spacing as body text; note styles and
 * Numbered wrap their inline source text in parentheses (unless already enclosed).
 */
import type { StyledRun } from "../api";
import type { Language } from "../language";
import type { Inline } from "../mindText";

const FULL_WIDTH_OPEN = /^[（【《、，。；：]/u;
const NOTE_ABBREV_END = /(?:^|[\s(])(?:Id|Ibid|al|ed|eds|vol|no|p|pp|ch|sec|op|cit)\.$|\.\.$/iu;

/**
 * Strips the sentence-ending period CSL adds to a note citation when it is wrapped in parentheses
 * inside a User footnote, keeping abbreviations like `Id.` or `et al.` intact.
 */
export function stripNoteEndPeriod(runs: readonly StyledRun[]): StyledRun[] {
  const lastIndex = runs.length - 1;
  const last = runs[lastIndex];
  if (!last || !/[.。]$/u.test(last.text) || NOTE_ABBREV_END.test(last.text)) return [...runs];
  return [...runs.slice(0, lastIndex), { ...last, text: last.text.slice(0, -1) }];
}

export interface FootnoteParens {
  open: string;
  close: string;
  separator: string;
  spaceBefore: boolean;
}

export function footnoteParens(language: Language | undefined): FootnoteParens {
  return language === "zh-CN"
    ? { open: "（", close: "）", separator: "；", spaceBefore: false }
    : { open: "(", close: ")", separator: "; ", spaceBefore: true };
}

export interface SurroundingText {
  before: string;
  after: string;
}

/** Collects consecutive character tokens on either side of `index` in a wordPatch paragraph. */
export function surroundingChars(
  tokens: readonly { kind: string; char: string }[],
  index: number,
): SurroundingText {
  let before = "";
  for (let i = index - 1; i >= 0; i--) {
    const token = tokens[i];
    if (token?.kind !== "char") break;
    before = token.char + before;
  }
  let after = "";
  for (let i = index + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token?.kind !== "char") break;
    after += token.char;
  }
  return { before, after };
}

export function inlineTextBefore(
  content: readonly Inline[],
  index: number,
  around?: SurroundingText,
): string {
  let text = "";
  for (let i = index - 1; i >= 0; i--) {
    const item = content[i];
    if (item?.kind !== "text") break;
    text = item.text + text;
  }
  return text === "" && index === 0 ? (around?.before ?? "") : text;
}

export function inlineTextAfter(
  content: readonly Inline[],
  index: number,
  around?: SurroundingText,
): string {
  let text = "";
  for (let i = index + 1; i < content.length; i++) {
    const item = content[i];
    if (item?.kind !== "text") break;
    text += item.text;
  }
  return text === "" && index === content.length - 1 ? (around?.after ?? "") : text;
}

export function alreadyEnclosedInParens(before: string, after: string): boolean {
  return /[(（]\s*$/u.test(before) && /^\s*[)）]/u.test(after);
}

/** Whether an inline citation (non-raised, non-full-width) needs a separating space before it. */
export function needsSpaceBeforeInlineCite(
  before: string,
  firstText: string,
  isSup: boolean,
): boolean {
  if (isSup || FULL_WIDTH_OPEN.test(firstText)) return false;
  return /\S$/u.test(before) && !/[(（]$/u.test(before);
}

export function inlineCiteLeadingSpace(
  content: readonly Inline[],
  index: number,
  runs: readonly StyledRun[],
  around?: SurroundingText,
): string {
  const first = runs[0];
  return needsSpaceBeforeInlineCite(
    inlineTextBefore(content, index, around),
    first?.text ?? "",
    first?.script === "sup",
  )
    ? " "
    : "";
}

/** Groups consecutive `citation` items (separated only by blank text) inside a footnote. */
export function citationClusterInNote(
  content: readonly Inline[],
  start: number,
  endLimit: number,
): { items: Extract<Inline, { kind: "citation" }>[]; end: number } {
  const first = content[start];
  if (first?.kind !== "citation") return { items: [], end: start };
  const items: Extract<Inline, { kind: "citation" }>[] = [first];
  let end = start + 1;
  while (end < endLimit) {
    const next = content[end];
    if (next?.kind === "citation") {
      items.push(next);
      end++;
    } else if (
      next?.kind === "text" &&
      next.text.trim() === "" &&
      !next.text.includes("\n") &&
      end + 1 < endLimit &&
      content[end + 1]?.kind === "citation"
    ) {
      end++;
    } else {
      break;
    }
  }
  return { items, end };
}

/** Prefix and wrapper (`open` / `close`) around an inline source/note citation inside a footnote. */
export function footnoteCitationFrame(
  content: readonly Inline[],
  start: number,
  end: number,
  language: Language | undefined,
  around?: SurroundingText,
): { before: string; open: string; close: string; separator: string; enclosed: boolean } {
  const parens = footnoteParens(language);
  const prev = inlineTextBefore(content, start, around);
  const next = inlineTextAfter(content, end - 1, around);
  if (alreadyEnclosedInParens(prev, next)) {
    return { before: "", open: "", close: "", separator: parens.separator, enclosed: true };
  }
  const space =
    parens.spaceBefore && needsSpaceBeforeInlineCite(prev, parens.open, false) ? " " : "";
  return {
    before: space,
    open: parens.open,
    close: parens.close,
    separator: parens.separator,
    enclosed: true,
  };
}

/** Renders a cluster of Numbered Citations inline inside an HTML footnote. */
export function noteCitationHtml(
  content: readonly Inline[],
  index: number,
  language: Language | undefined,
  formatSource: (footnote: Extract<Inline, { kind: "citation" }>["footnote"]) => string,
  escapeText: (value: string) => string,
): { html: string; nextIndex: number } {
  const cluster = citationClusterInNote(content, index, content.length);
  const frame = footnoteCitationFrame(content, index, cluster.end, language);
  const parts = cluster.items
    .map((each) => formatSource(each.footnote))
    .join(escapeText(frame.separator));
  return {
    html: `${frame.before}${escapeText(frame.open)}${parts}${escapeText(frame.close)}`,
    nextIndex: cluster.end - 1,
  };
}

/** Renders a styled `cite` inline inside an HTML footnote. */
export function noteCiteHtml(
  content: readonly Inline[],
  index: number,
  item: Extract<Inline, { kind: "cite" }>,
  language: Language | undefined,
  renderRuns: (runs: readonly StyledRun[]) => string,
  unverified: string,
  escapeText: (value: string) => string,
): string {
  if (item.note) {
    const frame = footnoteCitationFrame(content, index, index + 1, language);
    const runs = frame.enclosed ? stripNoteEndPeriod(item.runs) : item.runs;
    const text = renderRuns(runs) + (item.unverified ? unverified : "");
    return `${frame.before}${escapeText(frame.open)}${text}${escapeText(frame.close)}`;
  }
  const text = renderRuns(item.runs) + (item.unverified ? unverified : "");
  return `${inlineCiteLeadingSpace(content, index, item.runs)}${text}`;
}
