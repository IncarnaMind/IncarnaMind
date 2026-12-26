import type { UnitComment, UnitText } from "../../shared/units";

const cleanPart = (text: string): string => text.replace(/[\]\r\n]+/g, " ").trim();

/**
 * Marks where a comment starts inside a Passage given to a model, with its author and (for an
 * Excel cell note) its cell and row/column context (#76).
 */
export function commentMark(
  comment: Pick<UnitComment, "author" | "cell" | "cellLabel"> | null,
): string {
  const author = comment?.author ? cleanPart(comment.author) : "";
  const cell = comment?.cell ? cleanPart(comment.cell) : "";
  const label = comment?.cellLabel ? cleanPart(comment.cellLabel) : "";
  const onCell = cell ? (label ? ` on ${cell}: ${label}` : ` on ${cell}`) : "";
  return author ? `[comment by ${author}${onCell}]` : `[comment${onCell}]`;
}

/** Unit/citation marks that stay before `[comment ...]` at the start of a paragraph. */
const KEEP_BEFORE_COMMENT =
  /^(?:…)?(?:\[(?:p\.\s*\d|pp\.\s*\d|slides?\s+\d|§|lines?\s+\d|:\d)[^\]\n]*\]\s*)+/i;

interface CommentSpan {
  start: number;
  end: number;
  mark: string;
}

/** Lays out `units` as `passages.ts:layOut` does, returning joined text and each comment's span. */
function laidWithComments(units: readonly UnitText[]): {
  laid: string;
  spans: CommentSpan[];
} {
  const parts: string[] = [];
  const spans: CommentSpan[] = [];
  let offset = 0;
  for (const unit of units) {
    const trimmed = unit.text.trim();
    if (!trimmed) continue;
    if (parts.length > 0) offset += 2;
    const leadTrim = unit.text.length - unit.text.trimStart().length;
    if (unit.label?.comments?.length && unit.anchors?.length) {
      for (const anchor of unit.anchors) {
        if (!anchor.target.startsWith("comment")) continue;
        const start = offset + Math.max(0, anchor.start - leadTrim);
        const end = offset + Math.min(trimmed.length, Math.max(0, anchor.end - leadTrim));
        if (start >= end) continue;
        const comment = unit.label.comments.find((each) => each.target === anchor.target);
        spans.push({ start, end, mark: commentMark(comment ?? null) });
      }
    }
    parts.push(trimmed);
    offset += trimmed.length;
  }
  return { laid: parts.join("\n\n"), spans };
}

/**
 * Adds `[comment by Author]` / `[comment by Author on D3: Row, Col]` / `[comment]` at the exact
 * anchored comment spans covered by `shown` (a slice of `passageText` from `start` on):
 * - Marks the opening of a Passage or window that starts inside a long comment (continuation).
 * - Never marks identical body text before a comment, because placement comes from anchor spans.
 * - Preserves leading unit marks (`[p. 2]`, `[§ Sheet]`) and Citation handles (`[:1.1ab]`).
 * - Adds no lines, so line numbers in mirrored copies stay intact.
 */
export function withCommentMarks(
  shown: string,
  passageText: string,
  units: readonly UnitText[],
  start = 0,
): string {
  const { laid, spans } = laidWithComments(units);
  if (spans.length === 0) return shown;
  const trimmedPassage = passageText.trim();
  const passageLead = passageText.length - passageText.trimStart().length;
  const atLaid = laid.indexOf(trimmedPassage);
  if (atLaid < 0) return shown;
  const passageOffset = atLaid - passageLead;

  const rawSlice = passageText.slice(start);
  const sliceLead = rawSlice.length - rawSlice.trimStart().length;
  const slice = rawSlice.trimStart();
  const winFrom = passageOffset + start + sliceLead;
  const sliceParagraphs = slice.split("\n\n");
  const paraStarts: number[] = [];
  const paraEnds: number[] = [];
  let cursor = winFrom;
  for (const para of sliceParagraphs) {
    paraStarts.push(cursor);
    cursor += para.length;
    paraEnds.push(cursor);
    cursor += 2;
  }

  const shownParagraphs = shown.split("\n\n");
  const markForPara = new Map<number, string>();
  for (const span of spans) {
    if (span.start < winFrom && winFrom < span.end) {
      if (!markForPara.has(0)) markForPara.set(0, span.mark);
      continue;
    }
    if (span.start < winFrom) continue;
    for (let k = 0; k < paraStarts.length && k < shownParagraphs.length; k++) {
      const pStart = paraStarts[k] ?? 0;
      const pEnd = paraEnds[k] ?? 0;
      if (pStart <= span.start && span.start < pEnd) {
        if (!markForPara.has(k)) markForPara.set(k, span.mark);
        break;
      }
    }
  }
  if (markForPara.size === 0) return shown;

  return shownParagraphs
    .map((para, index) => {
      const mark = markForPara.get(index);
      if (!mark) return para;
      const prefix = KEEP_BEFORE_COMMENT.exec(para)?.[0] ?? "";
      return `${prefix}${mark} ${para.slice(prefix.length)}`;
    })
    .join("\n\n");
}
