import type { Editor, JSONContent } from "@tiptap/core";
import type * as Y from "yjs";
import { matchShare, sentenceBefore, wordSetOf } from "../../src/core/agents/movedKeeps";
import {
  BLOCK_ID_ATTRIBUTE,
  CITATION_NODE,
  COMMENT_MARK,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  IMAGE_NODE,
  MIND_TEXT_ORIGINS_FIELD,
  type MindComment,
  PAGE_BREAK_NODE,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  TEXT_COLOR_MARK,
} from "../../src/core/api";
import { mindCommentsOf } from "../../src/shared/mindComments";
import { pendingProposals } from "../../src/shared/proposals";
import { comparableSentence, hasWords, sentenceSpans, wordsAt } from "../../src/shared/sentences";
import type { ParsedBlock, PlannedEdit } from "./aiEditWalkEdits";

export type CheckId =
  | "C1_undo_mismatch"
  | "C1_reject_mismatch"
  | "C1_reopen_mismatch"
  | "C2_untouched_block_changed"
  | "C2_anchor_block_changed"
  | "C2_comments_changed"
  | "C3_mark_lost"
  | "C3_user_word_marked_ai"
  | "C3_amount_split_ownership"
  | "C3_amount_marked_ai"
  | "C3_bold_not_removed"
  | "C4_dropped_sentence_unreported"
  | "C4_noop_claimed_applied"
  | "C4_status_waiting_mismatch"
  | "C4_wrote_names_mismatch"
  | "C4_version_mismatch"
  | "C5_special_lost"
  | "C5_special_duplicated"
  | "C5_wrong_source_attached"
  | "C6_uneven_table"
  | "C6_empty_block"
  | "C6_stray_syntax";

export interface WalkFault {
  readonly seed: number;
  readonly step: number;
  readonly editKind: string;
  readonly habits: readonly string[];
  readonly check: CheckId;
  readonly detail: string;
  readonly responseSummary?: string;
}

export interface NoteSnapshot {
  readonly doc: JSONContent;
  readonly comments: readonly MindComment[];
  readonly textOrigins: readonly [string, unknown][];
  readonly json: string;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort()) {
      const v = rec[key];
      if (v === undefined) continue;
      if (key === "marks" && Array.isArray(v)) {
        const sortedMarks = v
          .map(canonicalize)
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        if (sortedMarks.length > 0) out[key] = sortedMarks;
      } else {
        out[key] = canonicalize(v);
      }
    }
    return out;
  }
  return value;
}

/** Captures every User-visible aspect of a Note: words, marks, ids, comments, and ownership. */
export function snapshotNote(doc: Y.Doc, editor: Editor): NoteSnapshot {
  const normalizedDoc = canonicalize(editor.getJSON()) as JSONContent;
  const comments = mindCommentsOf(doc);
  const rawOrigins = doc.getMap(MIND_TEXT_ORIGINS_FIELD).toJSON() as Record<string, unknown>;
  const textOrigins = Object.entries(rawOrigins)
    .filter(([, v]) => v !== null && v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  const json = JSON.stringify({ doc: normalizedDoc, comments, textOrigins });
  return { doc: normalizedDoc, comments, textOrigins, json };
}

function proposalKindOf(node: JSONContent): "insert" | "delete" | null {
  const prop = node.attrs?.[PROPOSAL_ATTRIBUTE] as { kind?: string } | null | undefined;
  if (prop?.kind === "insert" || prop?.kind === "delete") return prop.kind;
  return null;
}

function isDeletedNode(node: JSONContent): boolean {
  if (proposalKindOf(node) === "delete") return true;
  if (node.marks?.some((m) => m.type === PROPOSAL_DELETE_MARK)) return true;
  return false;
}

function blockIdOf(node: JSONContent): string | null {
  const id = node.attrs?.[BLOCK_ID_ATTRIBUTE];
  return typeof id === "string" && id !== "" ? id : null;
}

/** Builds maps of top-level blocks and every blockId -> enclosing top-level blockId. */
export function indexBlocks(doc: JSONContent): {
  topById: Map<string, JSONContent>;
  nodeById: Map<string, JSONContent>;
  topOfId: Map<string, string>;
} {
  const topById = new Map<string, JSONContent>();
  const nodeById = new Map<string, JSONContent>();
  const topOfId = new Map<string, string>();
  const visit = (node: JSONContent, topId: string | null) => {
    const id = blockIdOf(node);
    const effectiveTop = topId ?? id;
    if (id) {
      nodeById.set(id, node);
      if (effectiveTop) topOfId.set(id, effectiveTop);
    }
    for (const child of node.content ?? []) visit(child, effectiveTop);
  };
  for (const top of doc.content ?? []) {
    const id = blockIdOf(top);
    if (id) topById.set(id, top);
    visit(top, id);
  }
  return { topById, nodeById, topOfId };
}

interface CharInfo {
  readonly ch: string;
  readonly generated: boolean;
  readonly marks: readonly { type: string; attrs?: Record<string, unknown> }[];
}

interface TextblockRuns {
  readonly blockId: string | null;
  readonly text: string;
  readonly chars: readonly CharInfo[];
}

/** Collects shown text (excluding `proposalDelete` runs/blocks) for every textblock in a subtree. */
function collectShownTextblocks(root: JSONContent): TextblockRuns[] {
  const out: TextblockRuns[] = [];
  const walk = (node: JSONContent) => {
    if (isDeletedNode(node)) return;
    if (node.type === "paragraph" || node.type === "heading") {
      const chars: CharInfo[] = [];
      let text = "";
      for (const child of node.content ?? []) {
        if (isDeletedNode(child)) continue;
        if (child.type === "text" && typeof child.text === "string") {
          const marks = (child.marks ?? []).map((m) => ({
            type: m.type,
            ...(m.attrs ? { attrs: m.attrs } : {}),
          }));
          const generated = marks.some((m) => m.type === GENERATED_MARK);
          for (const ch of child.text) {
            chars.push({ ch, generated, marks });
            text += ch;
          }
        }
      }
      out.push({ blockId: blockIdOf(node), text, chars });
      return;
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(root);
  return out;
}

const AMOUNT_RE =
  /(?:[$¥€£]\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|万元|亿元|元))?|\d[\d,]*(?:\.\d+)?(?:\s?(?:%|万元|亿元)))/g;

interface StyledSpan {
  readonly text: string;
  readonly markType: "link" | "highlight" | "underline" | "textColor" | "code" | "comment";
  readonly keyAttr: string;
}

function extractUserStyledSpans(tb: TextblockRuns): StyledSpan[] {
  const spans: StyledSpan[] = [];
  const targets: readonly (
    | "link"
    | "highlight"
    | "underline"
    | "textColor"
    | "code"
    | "comment"
  )[] = [
    "link",
    "highlight",
    "underline",
    TEXT_COLOR_MARK as "textColor",
    "code",
    COMMENT_MARK as "comment",
  ];
  for (const markType of targets) {
    let cur = "";
    let curAttr = "";
    const flush = () => {
      const trimmed = cur.trim();
      if (trimmed.length >= 2) {
        spans.push({ text: trimmed, markType, keyAttr: curAttr });
      }
      cur = "";
      curAttr = "";
    };
    for (const c of tb.chars) {
      const found = !c.generated ? c.marks.find((m) => m.type === markType) : undefined;
      const attr = found
        ? markType === "link"
          ? String(found.attrs?.href ?? "")
          : markType === "textColor"
            ? String(found.attrs?.color ?? "")
            : markType === "comment"
              ? String(found.attrs?.id ?? "")
              : "1"
        : "";
      if (found && (cur === "" || curAttr === attr)) {
        cur += c.ch;
        curAttr = attr;
      } else {
        if (cur !== "") flush();
        if (found) {
          cur = c.ch;
          curAttr = attr;
        }
      }
    }
    if (cur !== "") flush();
  }
  return spans;
}

function extractUserWords(tb: TextblockRuns): string[] {
  const words: string[] = [];
  let cur = "";
  const flush = () => {
    // Strip punctuation; keep words of >= 4 latin letters or >= 2 CJK chars
    const cleaned = cur.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (/^[A-Za-z]{4,}$/.test(cleaned) || /[\u4e00-\u9fff]{2,}/.test(cleaned)) {
      words.push(cleaned);
    }
    cur = "";
  };
  for (const c of tb.chars) {
    if (!c.generated && /[\p{L}\p{N}]/u.test(c.ch)) {
      cur += c.ch;
    } else {
      if (cur) flush();
    }
  }
  if (cur) flush();
  return words;
}

function hasExactMarkAt(
  tb: TextblockRuns,
  startIdx: number,
  length: number,
  markType: string,
  keyAttr: string,
): boolean {
  for (let i = startIdx; i < startIdx + length; i++) {
    const c = tb.chars[i];
    if (!c) return false;
    const matched = c.marks.some((m) => {
      if (m.type !== markType) return false;
      if (markType === "link") return String(m.attrs?.href ?? "") === keyAttr;
      if (markType === "textColor") return String(m.attrs?.color ?? "") === keyAttr;
      if (markType === "comment") return String(m.attrs?.id ?? "") === keyAttr;
      return true;
    });
    if (!matched) return false;
  }
  return true;
}

function isAllUserAt(tb: TextblockRuns, startIdx: number, length: number): boolean {
  for (let i = startIdx; i < startIdx + length; i++) {
    if (tb.chars[i]?.generated) return false;
  }
  return true;
}

interface SpecialCounts {
  readonly citation: number;
  readonly footnote: number;
  readonly inlineMath: number;
  readonly blockMath: number;
  readonly picture: number;
  readonly image: number;
  readonly pageBreak: number;
  readonly duplicateIds: readonly string[];
  readonly citationIds: ReadonlySet<string>;
}

interface CitationContext {
  readonly blockId: string;
  readonly sent: string;
  readonly sentWords: ReadonlySet<string>;
  readonly paraWords: ReadonlySet<string>;
}

function collectCitationContexts(doc: JSONContent): Map<string, CitationContext> {
  const out = new Map<string, CitationContext>();
  const walkBlock = (node: JSONContent, blockId: string) => {
    if (isDeletedNode(node)) return;
    if (node.type === "paragraph" || node.type === "heading") {
      const ownId = typeof node.attrs?.id === "string" ? node.attrs.id : blockId;
      let fullText = "";
      const hits: { id: string; before: string }[] = [];
      for (const child of node.content ?? []) {
        if (isDeletedNode(child)) continue;
        if (child.type === "text") {
          const isDel = (child.marks ?? []).some((m) => m.type === PROPOSAL_DELETE_MARK);
          if (!isDel) fullText += child.text ?? "";
        } else if (child.type === CITATION_NODE) {
          const id = child.attrs?.id;
          if (typeof id === "string" && id !== "") hits.push({ id, before: fullText });
        }
      }
      if (hits.length > 0) {
        const paraWords = wordSetOf(fullText);
        for (const hit of hits) {
          const sent = sentenceBefore(hit.before);
          out.set(hit.id, { blockId: ownId, sent, sentWords: wordSetOf(sent), paraWords });
        }
      }
      return;
    }
    for (const child of node.content ?? []) walkBlock(child, blockId);
  };
  walkBlock(doc, "");
  return out;
}

function countSpecialNodes(doc: JSONContent): SpecialCounts {
  let citation = 0;
  let footnote = 0;
  let inlineMath = 0;
  let blockMath = 0;
  let picture = 0;
  let image = 0;
  let pageBreak = 0;
  const seenCitIds = new Set<string>();
  const seenFnIds = new Set<string>();
  const duplicateIds: string[] = [];

  const walk = (node: JSONContent) => {
    if (isDeletedNode(node)) return;
    switch (node.type) {
      case CITATION_NODE: {
        citation += 1;
        const id = node.attrs?.id;
        if (typeof id === "string" && id !== "") {
          if (seenCitIds.has(id)) duplicateIds.push(`citation:${id}`);
          seenCitIds.add(id);
        }
        return;
      }
      case FOOTNOTE_NODE: {
        footnote += 1;
        const id = node.attrs?.id;
        if (typeof id === "string" && id !== "") {
          if (seenFnIds.has(id)) duplicateIds.push(`footnote:${id}`);
          seenFnIds.add(id);
        }
        return;
      }
      case "inlineMath":
        inlineMath += 1;
        return;
      case "blockMath":
        blockMath += 1;
        return;
      case PICTURE_NODE:
        picture += 1;
        return;
      case IMAGE_NODE:
        image += 1;
        return;
      case PAGE_BREAK_NODE:
        pageBreak += 1;
        return;
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return {
    citation,
    footnote,
    inlineMath,
    blockMath,
    picture,
    image,
    pageBreak,
    duplicateIds,
    citationIds: seenCitIds,
  };
}

function findUnevenTables(doc: JSONContent): string[] {
  const issues: string[] = [];
  const walk = (node: JSONContent) => {
    if (isDeletedNode(node)) return;
    if (node.type === "table") {
      const widths: number[] = [];
      for (const row of node.content ?? []) {
        if (isDeletedNode(row)) continue;
        if (row.type !== "tableRow") continue;
        let width = 0;
        for (const cell of row.content ?? []) {
          if (isDeletedNode(cell)) continue;
          const colspan = typeof cell.attrs?.colspan === "number" ? cell.attrs.colspan : 1;
          width += colspan;
        }
        widths.push(width);
      }
      if (widths.length === 0 || widths.some((w) => w !== widths[0] || w < 1)) {
        issues.push(`table(${blockIdOf(node) ?? "?"}) row widths=[${widths.join(",")}]`);
      }
      return;
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return issues;
}

function countEmptyBlocks(doc: JSONContent): number {
  let empty = 0;
  const walk = (node: JSONContent) => {
    if (isDeletedNode(node)) return;
    if (node.type === "paragraph" || node.type === "heading") {
      const children = (node.content ?? []).filter((c) => !isDeletedNode(c));
      const hasInlineAtom = children.some((c) => c.type !== "text");
      const text = children
        .map((c) => (c.type === "text" && typeof c.text === "string" ? c.text : ""))
        .join("");
      if (!hasInlineAtom && text.trim() === "") empty += 1;
      return;
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return empty;
}

interface SyntaxCounts {
  readonly stars: number;
  readonly backslashes: number;
  readonly pilcrows: number;
  readonly starSample: string;
  readonly backslashSample: string;
  readonly pilcrowSample: string;
}

function countStraySyntax(doc: JSONContent): SyntaxCounts {
  let stars = 0;
  let backslashes = 0;
  let pilcrows = 0;
  let starSample = "";
  let backslashSample = "";
  let pilcrowSample = "";
  const walk = (node: JSONContent) => {
    if (isDeletedNode(node)) return;
    if (node.type === "codeBlock" || node.type === "blockMath" || node.type === "inlineMath") {
      return;
    }
    if (node.type === "text" && typeof node.text === "string") {
      if (node.marks?.some((m) => m.type === "code")) return;
      const sm = node.text.match(/\*/g);
      if (sm) {
        stars += sm.length;
        if (!starSample) starSample = node.text.slice(0, 120);
      }
      const bm = node.text.match(/\\/g);
      if (bm) {
        backslashes += bm.length;
        if (!backslashSample) backslashSample = node.text.slice(0, 120);
      }
      const pm = node.text.match(/¶\d+/g);
      if (pm) {
        pilcrows += pm.length;
        if (!pilcrowSample) pilcrowSample = node.text.slice(0, 120);
      }
      return;
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return { stars, backslashes, pilcrows, starSample, backslashSample, pilcrowSample };
}

function plainDocText(doc: JSONContent): string {
  return collectShownTextblocks(doc)
    .map((tb) => tb.text)
    .join("\n");
}

function sentenceStillInDoc(sentence: string, afterText: string): boolean {
  const normSent = comparableSentence(sentence);
  if (!hasWords(normSent)) return true;
  const normAfter = comparableSentence(afterText);
  if (normAfter.includes(normSent)) return true;
  // Also check if >= 60% of distinctive words still appear
  const words = normSent.split(/\s+/).filter((w) => w.length >= 3);
  if (words.length >= 3) {
    const kept = words.filter((w) => normAfter.includes(w)).length;
    if (kept / words.length >= 0.7) return true;
  }
  return false;
}

export interface ProposeCheckContext {
  readonly seed: number;
  readonly step: number;
  readonly edit: PlannedEdit;
  readonly beforeSnap: NoteSnapshot;
  readonly afterSnap: NoteSnapshot;
  readonly beforePendingCount: number;
  readonly nameToBlockId: ReadonlyMap<string, string>;
  readonly response: Record<string, unknown>;
  readonly freshRead: { version: string; parsed: readonly ParsedBlock[] };
  readonly blocks: Y.XmlFragment;
}

/** Runs Checks 2, 3, 4, 5, and 6 after a `propose_changes` call. */
export function checkAfterPropose(ctx: ProposeCheckContext): WalkFault[] {
  const faults: WalkFault[] = [];
  const { seed, step, edit, beforeSnap, afterSnap, response, freshRead } = ctx;
  const status = String(response.status ?? "");
  const responseSummary = JSON.stringify({
    status,
    waiting: response.waiting,
    waitingInNote: response.waitingInNote,
    wrote: response.wrote,
    removed: response.removed,
    stayed: response.stayed,
    lastParagraph: response.lastParagraph,
  });

  const push = (check: CheckId, detail: string) => {
    faults.push({
      seed,
      step,
      editKind: edit.kind,
      habits: edit.habits,
      check,
      detail,
      responseSummary,
    });
  };

  const beforeIdx = indexBlocks(beforeSnap.doc);
  const afterIdx = indexBlocks(afterSnap.doc);

  // --- CHECK 2: Untouched Blocks & comments did not change ---
  const touchedTopIds = new Set<string>();
  const insertOnlyAnchorIds = new Set<string>();
  const directMutatedBlockIds = new Set<string>();

  for (const ch of edit.changes) {
    const isInsertAfter = ch.paragraph.endsWith("+");
    const baseName = isInsertAfter ? ch.paragraph.slice(0, -1) : ch.paragraph;
    if (baseName === "¶end") continue;
    const bId = ctx.nameToBlockId.get(baseName);
    if (!bId) continue;
    const topId = beforeIdx.topOfId.get(bId) ?? bId;
    if (isInsertAfter) {
      insertOnlyAnchorIds.add(bId);
      // If anchor is inside a container (list/table/blockquote), container may gain a child
      if (topId !== bId) touchedTopIds.add(topId);
    } else {
      touchedTopIds.add(topId);
      directMutatedBlockIds.add(bId);
    }
  }

  for (const [topId, beforeBlock] of beforeIdx.topById) {
    if (touchedTopIds.has(topId)) continue;
    const afterBlock = afterIdx.topById.get(topId);
    if (!afterBlock || JSON.stringify(beforeBlock) !== JSON.stringify(afterBlock)) {
      push(
        "C2_untouched_block_changed",
        `Untouched top block ${topId} changed. before=${JSON.stringify(beforeBlock).slice(0, 220)} after=${JSON.stringify(afterBlock).slice(0, 220)}`,
      );
      break;
    }
  }

  for (const anchorId of insertOnlyAnchorIds) {
    if (directMutatedBlockIds.has(anchorId)) continue;
    const beforeNode = beforeIdx.nodeById.get(anchorId);
    const afterNode = afterIdx.nodeById.get(anchorId);
    if (beforeNode && (!afterNode || JSON.stringify(beforeNode) !== JSON.stringify(afterNode))) {
      push(
        "C2_anchor_block_changed",
        `Insert-after anchor block ${anchorId} changed. before=${JSON.stringify(beforeNode).slice(0, 220)} after=${JSON.stringify(afterNode).slice(0, 220)}`,
      );
    }
  }

  if (JSON.stringify(beforeSnap.comments) !== JSON.stringify(afterSnap.comments)) {
    push(
      "C2_comments_changed",
      `MIND_COMMENTS_FIELD changed: before=${beforeSnap.comments.length} after=${afterSnap.comments.length}`,
    );
  }

  // --- CHECK 3: Unchanged User words keep marks & ownership; amounts never split User/AI ---
  const afterTbs = collectShownTextblocks(afterSnap.doc);
  const beforeTbs = collectShownTextblocks(beforeSnap.doc);

  // 3a: No amount in the Note newly acquires split User/AI ownership (checked on applied text;
  // waiting block replacements carry a temporary `generated` sentinel cleared on Accept)
  const isWaiting = status === "waiting";
  const countSplitAmounts = (tbs: readonly TextblockRuns[]): Set<string> => {
    const split = new Set<string>();
    for (const tb of tbs) {
      for (const m of tb.text.matchAll(AMOUNT_RE)) {
        const at = m.index ?? 0;
        const slice = tb.chars.slice(at, at + m[0].length);
        const hasUser = slice.some((c) => !c.generated);
        const hasAi = slice.some((c) => c.generated);
        if (hasUser && hasAi) split.add(`${m[0]}::${tb.text.trim()}`);
      }
    }
    return split;
  };
  if (!isWaiting) {
    const beforeSplitAmounts = countSplitAmounts(beforeTbs);
    for (const tb of afterTbs) {
      for (const m of tb.text.matchAll(AMOUNT_RE)) {
        const at = m.index ?? 0;
        const slice = tb.chars.slice(at, at + m[0].length);
        const hasUser = slice.some((c) => !c.generated);
        const hasAi = slice.some((c) => c.generated);
        if (hasUser && hasAi && !beforeSplitAmounts.has(`${m[0]}::${tb.text.trim()}`)) {
          push(
            "C3_amount_split_ownership",
            `Amount "${m[0]}" has split User/AI ownership in "${tb.text.slice(0, 140)}"`,
          );
          break;
        }
      }
    }
  }

  // 3b: For edited paragraphs (not heavy rewrites), unchanged User styled words & User words keep marks + ownership
  if (!edit.heavyRewrite && directMutatedBlockIds.size > 0) {
    const untouchedTopIds = new Set(
      [...beforeIdx.topById.keys()].filter((id) => !touchedTopIds.has(id)),
    );
    const editedAfterTbs = afterTbs.filter((tb) => {
      const top = tb.blockId ? afterIdx.topOfId.get(tb.blockId) : undefined;
      return !top || !untouchedTopIds.has(top);
    });
    const editedAfterAllText = editedAfterTbs.map((t) => t.text).join("\n");

    for (const bId of directMutatedBlockIds) {
      const beforeNode = beforeIdx.nodeById.get(bId);
      if (!beforeNode) continue;
      // Skip removed blocks unless it's merge_two / move_section where text moved into edited region
      const wasRemoved = edit.changes.some(
        (c) => c.remove === true && ctx.nameToBlockId.get(c.paragraph) === bId,
      );
      if (wasRemoved && edit.kind !== "merge_two" && edit.kind !== "move_section") continue;

      const beforeSubTbs = collectShownTextblocks(beforeNode);
      for (const btb of beforeSubTbs) {
        const beforeWords = extractUserWords(btb);
        if (beforeWords.length === 0) continue;
        const keptWordCount = beforeWords.filter((w) => editedAfterAllText.includes(w)).length;
        // "not mostly rewritten": at least 40% of User words still present
        if (keptWordCount / beforeWords.length < 0.4) continue;

        // Check User amounts still present stay 100% User (on applied edits)
        if (!isWaiting) {
          for (const am of btb.text.matchAll(AMOUNT_RE)) {
            const at = am.index ?? 0;
            if (!isAllUserAt(btb, at, am[0].length)) continue;
            const amountStr = am[0];
            if (btb.text.indexOf(amountStr) !== btb.text.lastIndexOf(amountStr)) continue;
            // Find unique occurrence in editedAfterTbs
            const matchingTbs = editedAfterTbs.filter((t) => t.text.includes(amountStr));
            if (matchingTbs.length === 1) {
              const targetTb = matchingTbs[0];
              if (targetTb) {
                const firstIdx = targetTb.text.indexOf(amountStr);
                const lastIdx = targetTb.text.lastIndexOf(amountStr);
                if (
                  firstIdx >= 0 &&
                  firstIdx === lastIdx &&
                  !isAllUserAt(targetTb, firstIdx, amountStr.length)
                ) {
                  push(
                    "C3_amount_marked_ai",
                    `Unchanged User amount "${amountStr}" marked as AI in "${targetTb.text.slice(0, 140)}"`,
                  );
                }
              }
            }
          }
        }

        // Check User styled spans (link, highlight, textColor, comment)
        const styledSpans = extractUserStyledSpans(btb);
        for (const sp of styledSpans) {
          // Ensure span is unique in before block to avoid ambiguity
          if (btb.text.indexOf(sp.text) !== btb.text.lastIndexOf(sp.text)) continue;
          const matchingTbs = editedAfterTbs.filter((t) => t.text.includes(sp.text));
          if (matchingTbs.length !== 1) continue;
          const targetTb = matchingTbs[0];
          if (!targetTb) continue;
          const idx = targetTb.text.indexOf(sp.text);
          if (idx < 0 || idx !== targetTb.text.lastIndexOf(sp.text)) continue;

          if (!hasExactMarkAt(targetTb, idx, sp.text.length, sp.markType, sp.keyAttr)) {
            push(
              "C3_mark_lost",
              `Unchanged User word "${sp.text}" lost ${sp.markType}(${sp.keyAttr}) in "${targetTb.text.slice(0, 140)}"`,
            );
          }
          if (!isWaiting && !isAllUserAt(targetTb, idx, sp.text.length)) {
            push(
              "C3_user_word_marked_ai",
              `Unchanged User styled word "${sp.text}" marked as AI in "${targetTb.text.slice(0, 140)}"`,
            );
          }
        }

        // Check unique plain User words stay User (skip short ambiguous words)
        if (!isWaiting) {
          const wordFreq = new Map<string, number>();
          for (const w of beforeWords) wordFreq.set(w, (wordFreq.get(w) ?? 0) + 1);
          for (const w of beforeWords) {
            if ((wordFreq.get(w) ?? 0) > 1) continue;
            if (btb.text.indexOf(w) !== btb.text.lastIndexOf(w)) continue;
            const matchingTbs = editedAfterTbs.filter((t) => t.text.includes(w));
            if (matchingTbs.length !== 1) continue;
            const targetTb = matchingTbs[0];
            if (!targetTb) continue;
            const idx = targetTb.text.indexOf(w);
            if (idx < 0 || idx !== targetTb.text.lastIndexOf(w)) continue;
            if (!isAllUserAt(targetTb, idx, w.length)) {
              push(
                "C3_user_word_marked_ai",
                `Unchanged User word "${w}" marked as AI in "${targetTb.text.slice(0, 140)}"`,
              );
              break;
            }
          }
        }
      }
    }
  }

  // 3c: When bold was intentionally removed (`remove_bold`), bold should actually come off (when applied)
  if (edit.boldRemoved && status === "applied") {
    for (const bId of directMutatedBlockIds) {
      const beforeNode = beforeIdx.nodeById.get(bId);
      const afterNode = afterIdx.nodeById.get(bId);
      if (!beforeNode || !afterNode) continue;
      const beforeBold = collectShownTextblocks(beforeNode).some((tb) =>
        tb.chars.some((c) => c.marks.some((m) => m.type === "bold")),
      );
      const afterBold = collectShownTextblocks(afterNode).some((tb) =>
        tb.chars.some((c) => c.marks.some((m) => m.type === "bold")),
      );
      if (beforeBold && afterBold) {
        push(
          "C3_bold_not_removed",
          `Bold was not removed from block ${bId} even though **...** was stripped in propose_changes`,
        );
      }
    }
  }

  // --- CHECK 4: Dropped User sentences reported; status / wrote / names agree with Note ---
  const afterPlain = plainDocText(afterSnap.doc);
  if (status === "applied" && edit.droppedSentences.length > 0) {
    // Check whether the dropped sentence was User text (not purely AI text)
    const beforeAllUserText = beforeTbs
      .map((tb) =>
        tb.chars
          .filter((c) => !c.generated)
          .map((c) => c.ch)
          .join(""),
      )
      .join("\n");
    for (const dropped of edit.droppedSentences) {
      const stripped = dropped
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\[(?:kept|note):\d+\]/g, "")
        .trim();
      if (!hasWords(comparableSentence(stripped))) continue;
      // Only require reporting if this sentence was actually User text before AND is gone now
      const wasUser = sentenceStillInDoc(stripped, beforeAllUserText);
      const stillPresent = sentenceStillInDoc(stripped, afterPlain);
      if (wasUser && !stillPresent) {
        const removedField = typeof response.removed === "string" ? response.removed.trim() : "";
        if (removedField === "") {
          push(
            "C4_dropped_sentence_unreported",
            `User sentence dropped in applied rewrite without result.removed: "${stripped.slice(0, 120)}"`,
          );
        }
      }
    }
  }

  const livePending = pendingProposals(ctx.blocks);
  if (status === "waiting") {
    if (livePending.length === 0 || Number(response.waiting ?? 0) <= 0) {
      push(
        "C4_status_waiting_mismatch",
        `status="waiting" but livePending=${livePending.length}, response.waiting=${String(response.waiting)}`,
      );
    }
  } else if (status === "applied") {
    if (ctx.beforePendingCount === 0 && livePending.length > 0) {
      push(
        "C4_status_waiting_mismatch",
        `status="applied" with no prior waiting changes, yet ${livePending.length} waiting proposals remain`,
      );
    }
    if (edit.expectedNoOp && beforeSnap.json === afterSnap.json) {
      push(
        "C4_noop_claimed_applied",
        `Exact same text sent back, Note unchanged, yet status="applied" (wrote=${JSON.stringify(response.wrote)})`,
      );
    }
  }

  // Verify `wrote`, `lastParagraph`, and `version` agree with fresh `read_mind(named: true)`
  const validNames = new Set(freshRead.parsed.map((b) => b.name));
  const wroteStr = typeof response.wrote === "string" ? response.wrote : "";
  for (const m of wroteStr.matchAll(/¶\d+/g)) {
    if (!validNames.has(m[0])) {
      push(
        "C4_wrote_names_mismatch",
        `result.wrote names ${m[0]} which does not exist in fresh read_mind (${[...validNames].join(",")})`,
      );
      break;
    }
  }
  const lastP = response.lastParagraph;
  if (typeof lastP === "string" && !validNames.has(lastP)) {
    push(
      "C4_wrote_names_mismatch",
      `result.lastParagraph=${lastP} does not exist in fresh read_mind (${[...validNames].join(",")})`,
    );
  }
  if (typeof response.version === "string" && response.version !== freshRead.version) {
    push(
      "C4_version_mismatch",
      `result.version=${response.version} !== fresh read_mind version=${freshRead.version}`,
    );
  }

  // --- CHECK 5: Citation, footnote, equation, picture, pageBreak never lost silently or duplicated ---
  const beforeSp = countSpecialNodes(beforeSnap.doc);
  const afterSp = countSpecialNodes(afterSnap.doc);
  if (afterSp.duplicateIds.length > 0) {
    push("C5_special_duplicated", `Duplicate special ids: ${afterSp.duplicateIds.join(", ")}`);
  }
  const specialKeys = [
    "citation",
    "footnote",
    "inlineMath",
    "blockMath",
    "picture",
    "image",
    "pageBreak",
  ] as const;
  const droppedJoined = edit.droppedSentences.join("\n");
  const droppedAllows = (key: (typeof specialKeys)[number]): boolean => {
    if (edit.kind !== "shorten") return false;
    const reported =
      status === "waiting" ||
      (typeof response.removed === "string" && response.removed.trim() !== "");
    if (!reported) return false;
    if (key === "citation") return /\[kept:\d+\]/.test(droppedJoined);
    if (key === "footnote") return /\[note:\d+\]/.test(droppedJoined);
    if (key === "inlineMath") return /\$[^$\n]+\$/.test(droppedJoined);
    if (key === "image" || key === "picture") return /!\[[^\]]*\]\(/.test(droppedJoined);
    return false;
  };
  for (const key of specialKeys) {
    const added = key === "citation" ? (edit.expectedAddedCitations ?? 0) : 0;
    const expected = beforeSp[key] + added;
    if (afterSp[key] > expected) {
      push(
        "C5_special_duplicated",
        `${key} count increased unexpectedly: before=${beforeSp[key]} expected=${expected} after=${afterSp[key]}`,
      );
    } else if (afterSp[key] < expected) {
      if (!droppedAllows(key)) {
        push(
          "C5_special_lost",
          `${key} lost (${beforeSp[key]} -> ${afterSp[key]}, expected=${expected}) on ${edit.kind} (status=${status}, removed=${JSON.stringify(response.removed)})`,
        );
      }
    }
  }
  if ((edit.expectedAddedCitations ?? 0) > 0) {
    for (const id of beforeSp.citationIds) {
      if (!afterSp.citationIds.has(id)) {
        push(
          "C5_special_lost",
          `Existing Citation id ${id} lost when adding fresh Citation on ${edit.kind}`,
        );
      }
    }
  }
  if (!edit.heavyRewrite) {
    const beforeBlockIds = new Set(beforeIdx.nodeById.keys());
    const removedBlockIds = new Set(
      edit.intentionalRemovals
        .map((name) => ctx.nameToBlockId.get(name))
        .filter((id): id is string => Boolean(id)),
    );
    const beforeCitCtx = collectCitationContexts(beforeSnap.doc);
    const afterCitCtx = collectCitationContexts(afterSnap.doc);
    for (const [id, prev] of beforeCitCtx) {
      const next = afterCitCtx.get(id);
      if (!next || next.blockId === prev.blockId || prev.sentWords.size === 0) continue;
      if (!beforeBlockIds.has(next.blockId) && !removedBlockIds.has(prev.blockId)) continue;
      const sentShare = matchShare(prev.sentWords, next.sentWords);
      const paraShare = matchShare(prev.paraWords, next.paraWords);
      if (sentShare < 0.5 && paraShare < 0.5) {
        push(
          "C5_wrong_source_attached",
          `Citation ${id} moved from "${prev.sent.slice(0, 60)}" to unrelated "${next.sent.slice(0, 60)}" (sentShare=${sentShare.toFixed(2)}, paraShare=${paraShare.toFixed(2)})`,
        );
      }
    }
  }

  // --- CHECK 6: No uneven tables, no empty Block left behind, no stray *, \, ¶N ---
  const uneven = findUnevenTables(afterSnap.doc);
  if (uneven.length > 0) {
    push("C6_uneven_table", uneven.join("; "));
  }
  const beforeEmpty = countEmptyBlocks(beforeSnap.doc);
  const afterEmpty = countEmptyBlocks(afterSnap.doc);
  if (afterEmpty > beforeEmpty) {
    push("C6_empty_block", `Empty block(s) left behind: before=${beforeEmpty} after=${afterEmpty}`);
  }
  const beforeSyn = countStraySyntax(beforeSnap.doc);
  const afterSyn = countStraySyntax(afterSnap.doc);
  if (afterSyn.stars > beforeSyn.stars) {
    push(
      "C6_stray_syntax",
      `Stray "*" leaked into prose: before=${beforeSyn.stars} after=${afterSyn.stars} sample=${JSON.stringify(afterSyn.starSample)}`,
    );
  }
  if (afterSyn.backslashes > beforeSyn.backslashes) {
    push(
      "C6_stray_syntax",
      `Stray "\\" leaked into prose: before=${beforeSyn.backslashes} after=${afterSyn.backslashes} sample=${JSON.stringify(afterSyn.backslashSample)}`,
    );
  }
  if (afterSyn.pilcrows > beforeSyn.pilcrows) {
    push(
      "C6_stray_syntax",
      `Stray "¶N" leaked into prose: before=${beforeSyn.pilcrows} after=${afterSyn.pilcrows} sample=${JSON.stringify(afterSyn.pilcrowSample)}`,
    );
  }

  return faults;
}

/** Counts sentences in a textblock (used for diagnostics). */
export function countSentences(text: string): number {
  let n = 0;
  for (const span of sentenceSpans(text)) {
    if (hasWords(wordsAt(text, span))) n += 1;
  }
  return n;
}
