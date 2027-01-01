import { Fragment, type Mark, Slice } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";

type InlineMarkName = "bold" | "italic" | "strike" | "code" | "highlight";

interface InlineRun {
  text: string;
  marks: readonly InlineMarkName[];
}

const SPACE = /\s/;
const LATIN_OR_DIGIT = /[\p{Script=Latin}\p{Nd}]/u;
const DIGIT = /\p{Nd}/u;
const OUTSIDE_SINGLE = /[\s\p{P}]/u;
const CLOSING_PUNCT = /[\p{Pe}\p{Pf}.,;:!?，。、；：！？]/u;
const OPENING_BRACKET = /[\p{Ps}\p{Pi}]/u;
const URL_SPAN = /^https?:\/\/[^\s<>()]+/;
const PATH_SPAN =
  /^(?:(?:[A-Za-z]:\\|\.{0,2}\/|~\/)[A-Za-z0-9._\-/*~=+:@\\]+|[A-Za-z0-9._-]+\/[A-Za-z0-9._\-/*~=+:@]+\/[A-Za-z0-9._\-/*~=+:@]*)/;
const LATEX_SPAN = /^(?:\$\$[^\n$]+?\$\$|\\\([^\n]+?\\\)|\\\[[^\n]+?\\\])/;
const MATH_BODY = /[_^\\*+=<>(){}]/;
const EXT_AFTER_DOT = /^[A-Za-z0-9]/;

const INLINE_DELIMS: readonly (readonly [delim: string, mark: InlineMarkName])[] = [
  ["**", "bold"],
  ["~~", "strike"],
  ["==", "highlight"],
  ["*", "italic"],
  ["_", "italic"],
];

function inlineDollarMathEnd(line: string, start: number): number {
  if (line[start] !== "$") return -1;
  const before = line[start - 1];
  if (before && (before === "$" || LATIN_OR_DIGIT.test(before))) return -1;
  const after = line[start + 1];
  if (!after || SPACE.test(after) || after === "$") return -1;
  const close = line.indexOf("$", start + 2);
  if (close < 0 || line[close + 1] === "$") return -1;
  if (SPACE.test(line[close - 1] ?? "")) return -1;
  const body = line.slice(start + 1, close);
  if (/^\d[\d,.]*(?:\s|$)/.test(body) || !MATH_BODY.test(body)) return -1;
  return close + 1;
}

function literalSpanEnd(line: string, at: number): number {
  const rest = line.slice(at);
  const before = line[at - 1];
  if (!before || !LATIN_OR_DIGIT.test(before)) {
    const url = URL_SPAN.exec(rest);
    if (url) return at + url[0].length;
    const path = PATH_SPAN.exec(rest);
    if (path) return at + path[0].length;
  }
  const latex = LATEX_SPAN.exec(rest);
  if (latex) return at + latex[0].length;
  return inlineDollarMathEnd(line, at);
}

function canOpenDelim(line: string, at: number, delim: string): boolean {
  const ch = delim[0] as string;
  const len = delim.length;
  if (!line.startsWith(delim, at)) return false;
  if (line[at - 1] === ch || line[at + len] === ch) return false;
  const inside = line[at + len];
  if (!inside || SPACE.test(inside)) return false;
  const before = line[at - 1];
  if (delim === "*" || delim === "_") {
    if (before && !OUTSIDE_SINGLE.test(before)) return false;
  } else if (delim === "**" || delim === "==") {
    if (before && LATIN_OR_DIGIT.test(before)) return false;
  } else if (delim === "~~") {
    if (before && DIGIT.test(before)) return false;
  }
  if ((delim === "*" || delim === "**" || delim === "_") && CLOSING_PUNCT.test(inside)) {
    return false;
  }
  if ((delim === "*" || delim === "**") && before === ")") return false;
  if (delim === "*" && inside === "." && EXT_AFTER_DOT.test(line[at + 2] ?? "")) return false;
  return true;
}

function canCloseDelim(line: string, at: number, delim: string): boolean {
  const ch = delim[0] as string;
  const len = delim.length;
  if (!line.startsWith(delim, at)) return false;
  if (line[at - 1] === ch || line[at + len] === ch) return false;
  const inside = line[at - 1];
  if (!inside || SPACE.test(inside)) return false;
  const after = line[at + len];
  if (delim === "*" || delim === "_") {
    if (after && !OUTSIDE_SINGLE.test(after)) return false;
  } else if (delim === "**" || delim === "==") {
    if (after && LATIN_OR_DIGIT.test(after)) return false;
  } else if (delim === "~~") {
    if (after && DIGIT.test(after)) return false;
  }
  if ((delim === "*" || delim === "**" || delim === "_") && OPENING_BRACKET.test(inside)) {
    return false;
  }
  if ((delim === "*" || delim === "**") && after === "(") return false;
  if (delim === "*" && after === "." && EXT_AFTER_DOT.test(line[at + 2] ?? "")) return false;
  return true;
}

function findCodeEnd(line: string, start: number): number {
  if (line[start] !== "`" || line[start - 1] === "`" || line[start + 1] === "`") return -1;
  const first = line[start + 1];
  if (!first || SPACE.test(first)) return -1;
  for (let j = start + 2; j < line.length; j++) {
    if (line[j] !== "`" || line[j - 1] === "`" || line[j + 1] === "`") continue;
    if (SPACE.test(line[j - 1] ?? "")) return -1;
    return j;
  }
  return -1;
}

function findDelimClose(line: string, start: number, delim: string): number {
  const len = delim.length;
  for (let j = start + len + 1; j <= line.length - len; j++) {
    if (line[j] === "`") {
      const codeEnd = findCodeEnd(line, j);
      if (codeEnd >= 0) {
        j = codeEnd;
        continue;
      }
    }
    if (canCloseDelim(line, j, delim)) return j;
  }
  return -1;
}

function parseInlineRuns(
  line: string,
  active: readonly InlineMarkName[] = [],
): { runs: InlineRun[]; marked: boolean } {
  const runs: InlineRun[] = [];
  let marked = false;
  let plain = "";
  const flush = () => {
    if (!plain) return;
    runs.push({ text: plain, marks: active });
    plain = "";
  };

  for (let i = 0; i < line.length; ) {
    const litEnd = literalSpanEnd(line, i);
    if (litEnd > i) {
      plain += line.slice(i, litEnd);
      i = litEnd;
      continue;
    }
    const codeEnd = findCodeEnd(line, i);
    if (codeEnd > i) {
      flush();
      runs.push({ text: line.slice(i + 1, codeEnd), marks: [...active, "code"] });
      marked = true;
      i = codeEnd + 1;
      continue;
    }
    let matched = false;
    for (const [delim, mark] of INLINE_DELIMS) {
      if (active.includes(mark) || !canOpenDelim(line, i, delim)) continue;
      const close = findDelimClose(line, i, delim);
      if (close < 0) continue;
      flush();
      const inner = parseInlineRuns(line.slice(i + delim.length, close), [...active, mark]);
      runs.push(...inner.runs);
      marked = true;
      i = close + delim.length;
      matched = true;
      break;
    }
    if (!matched) {
      plain += line[i] as string;
      i += 1;
    }
  }
  flush();
  return { runs, marked };
}

/**
 * Parses inline Markdown marks (`**bold**`, `*italic*`, `_italic_`, `~~strike~~`, `` `code` ``,
 * `==highlight==`) in plain-text paragraphs pasted into a Note. Returns `null` when no mark
 * applies, leaving ordinary plain text untouched.
 */
export function inlineMarkdownSlice(
  state: EditorState,
  paragraphs: readonly (readonly string[])[],
  baseMarks: readonly Mark[] = [],
): Slice | null {
  const { paragraph, hardBreak } = state.schema.nodes;
  if (!paragraph || !hardBreak) return null;
  let anyMarked = false;
  const parsed = paragraphs.map((lines) =>
    lines.map((line) => {
      const result = parseInlineRuns(line);
      if (result.marked) anyMarked = true;
      return result.runs;
    }),
  );
  if (!anyMarked) return null;

  const nodes = parsed.map((lines) =>
    paragraph.create(
      null,
      lines.flatMap((runs, at) => [
        ...(at > 0 ? [hardBreak.create()] : []),
        ...runs.map((run) => {
          let marks = baseMarks;
          for (const name of run.marks) {
            const type = state.schema.marks[name];
            if (type) marks = type.create().addToSet(marks);
          }
          return state.schema.text(run.text, marks);
        }),
      ]),
    ),
  );
  return Slice.maxOpen(Fragment.from(nodes), true);
}
