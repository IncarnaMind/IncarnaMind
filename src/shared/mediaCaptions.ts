/**
 * Plain-paragraph captions the User typed directly above or below a table, chart, or picture:
 * "Table 1 — Pier Settlement Readings", "表 1 桩基沉降读数", "Figure 2: Site plan". They label their
 * neighbour and state nothing to check, as an Analysis table's caption does.
 */
import { INLINE_NODE, sentenceSpans } from "./sentences";

const SENTENCE_END = new RegExp(`[.!?。！？]["'”’)）\\]】${INLINE_NODE}\\s]*$`, "u");

const EN_CAPTION = /^(?:Table|Figure|Fig\.|Chart)\s+\d+(?:[.-]\d+)*(?:\s*[：:—–-]\s*|\.\s+)(.+)$/iu;
const ZH_CAPTION = /^[表图圖]\s*\d+(?:[.-]\d+)*(\s*[：:、.—–-]\s*|\s+)(.+)$/u;
const ZH_CLAIM_VERB = /^(?:显示|表明|说明|列出|展示|反映|给出|指出|证实|证明|可见|表示|记录)/u;

/**
 * Whether a plain paragraph's text is a caption label: Table/Figure/Chart (表/图) + number +
 * a title with no other number and no sentence-ending punctuation. Sentences with extra numbers
 * ("Table 3 — Revenue rose 20% in 2024") and claim clauses ("Table 1 shows that settlement
 * stopped") return false and stay checkable.
 */
export function isCaptionLabel(rawText: string): boolean {
  if (rawText.includes(INLINE_NODE) || rawText.includes("\n")) return false;
  const text = rawText.trim();
  if (text === "") return false;
  let title: string;
  const en = EN_CAPTION.exec(text);
  if (en) {
    title = (en[1] ?? "").trim();
  } else {
    const zh = ZH_CAPTION.exec(text);
    if (!zh) return false;
    const separator = zh[1] ?? "";
    title = (zh[2] ?? "").trim();
    if (!/[：:、.—–-]/u.test(separator) && ZH_CLAIM_VERB.test(title)) return false;
  }
  if (title === "" || /\p{N}/u.test(title)) return false;
  const spans = sentenceSpans(title);
  return spans.length === 1 && !SENTENCE_END.test(title);
}

/** Whether the sibling directly before or after `index` (ignoring removed blocks) is media. */
export function hasAdjacentMedia<T>(
  siblings: readonly T[],
  index: number,
  isMedia: (node: T) => boolean,
  isIgnored: (node: T) => boolean,
): boolean {
  for (let i = index - 1; i >= 0; i--) {
    const node = siblings[i];
    if (node === undefined || isIgnored(node)) continue;
    if (isMedia(node)) return true;
    break;
  }
  for (let i = index + 1; i < siblings.length; i++) {
    const node = siblings[i];
    if (node === undefined || isIgnored(node)) continue;
    if (isMedia(node)) return true;
    break;
  }
  return false;
}
