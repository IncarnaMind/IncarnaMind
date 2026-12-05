/**
 * Incremental Markdown-to-DOM renderer for live streamed Note drafts (#4046).
 * Matches TipTap's exact DOM structure inside `.mind-editor` (headings, paragraphs, hanging-indent
 * lists, blockquotes, `.code-block > pre > code`, `<hr>`, and `.tableWrapper > table > tbody`)
 * so landing swaps with zero jump. Completed paragraphs, headings, code lines, and table rows are
 * appended once and never rebuilt, keeping 100K-char writes and 200-row tables well under 50 ms/frame.
 */

import { markdownToBlocks, parseTableRow } from "../../../core/answers/markdown";
import type { MarkJSON, NodeJSON } from "../../../shared/blockJson";
import { type TableAlign, tableStart } from "../../../shared/markdownTables";
import { WORD_LOOK_DOM_ATTRIBUTE } from "./wordSchema";

const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const MATH_BLOCK = /^ {0,3}(\$\$|\\\[)/;
const PIPE_ROW = /^ {0,3}\|/;

const COMPLETE_CITE = /[ \t]*\[cite:[^\]]*\]/g;
const TRAILING_PARTIAL_CITE = /[ \t]*\[(?:c(?:i(?:t(?:e(?::[^\]]*)?)?)?)?)?$/;
const TRAILING_CODE_PARTIAL_CITE = /\[(?:c(?:i(?:t(?:e(?::[^\]]*)?)?)?)?)?$/;
const MAX_PENDING_CITE = 300;
const PLAIN_TAIL_TRIGGER = /[\n*_~`[\]\\$<#>|-]/;

const isBlank = (line: string): boolean => line.trim() === "";

const startsBlock = (line: string): boolean =>
  FENCE.test(line) ||
  MATH_BLOCK.test(line) ||
  HEADING.test(line) ||
  RULE.test(line) ||
  QUOTE.test(line) ||
  LIST_ITEM.test(line);

function dedent(line: string, width: number): string {
  let removed = 0;
  let i = 0;
  while (i < line.length && removed < width) {
    const ch = line[i];
    if (ch === " ") removed += 1;
    else if (ch === "\t") removed += 4 - (removed % 4);
    else break;
    i += 1;
  }
  return line.slice(i);
}

/**
 * Strips `[cite:…]` tokens from streamed draft text so raw citation tokens never flash before
 * landing; when `open` is true, also trims an incomplete trailing `[cite:...` prefix.
 */
export function stripStreamedCitations(text: string, open: boolean): string {
  let cleaned = text.replace(COMPLETE_CITE, "");
  if (open) {
    const lastOpen = cleaned.lastIndexOf("[");
    if (lastOpen >= 0 && cleaned.length - lastOpen <= MAX_PENDING_CITE) {
      let start = lastOpen;
      while (start > 0 && (cleaned[start - 1] === " " || cleaned[start - 1] === "\t")) start--;
      if (start === 0 || cleaned[start - 1] === "\n") start = lastOpen;
      const tail = cleaned.slice(start);
      if (TRAILING_PARTIAL_CITE.test(tail)) {
        cleaned = cleaned.slice(0, cleaned.length - tail.length);
      }
    }
  }
  return cleaned;
}

/**
 * Holds back an incomplete trailing `[cite:...` prefix on a live fenced-code line while keeping
 * complete `[cite:...]` tags literal so the draft matches `propose_changes` (which leaves tags
 * inside code blocks untouched).
 */
function holdTrailingPartialCitation(text: string): string {
  const lastOpen = text.lastIndexOf("[");
  if (lastOpen < 0 || text.length - lastOpen > MAX_PENDING_CITE) return text;
  const tail = text.slice(lastOpen);
  return TRAILING_CODE_PARTIAL_CITE.test(tail) ? text.slice(0, lastOpen) : text;
}

function wrapMarks(node: Node, marks: readonly MarkJSON[] | undefined, doc: Document): Node {
  if (!marks || marks.length === 0) return node;
  let current = node;
  for (const mark of marks) {
    let el: HTMLElement | null = null;
    if (mark.type === "bold") el = doc.createElement("strong");
    else if (mark.type === "italic") el = doc.createElement("em");
    else if (mark.type === "strike") el = doc.createElement("s");
    else if (mark.type === "code") el = doc.createElement("code");
    else if (mark.type === "link") el = doc.createElement("a");
    if (el) {
      el.appendChild(current);
      current = el;
    }
  }
  return current;
}

/** Renders a TipTap `NodeJSON` node into DOM matching `.mind-editor`'s exact elements and attributes. */
export function renderNodeJson(node: NodeJSON, doc: Document, wordLookKey: string | null): Node {
  if (node.type === "text") {
    return wrapMarks(doc.createTextNode(node.text ?? ""), node.marks, doc);
  }
  if (node.type === "hardBreak") {
    return doc.createElement("br");
  }
  if (node.type === "horizontalRule") {
    return doc.createElement("hr");
  }
  if (node.type === "inlineMath") {
    const span = doc.createElement("span");
    span.className = "tiptap-mathematics-render";
    span.textContent = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
    return span;
  }
  if (node.type === "blockMath") {
    const div = doc.createElement("div");
    div.className = "tiptap-mathematics-render";
    div.textContent = typeof node.attrs?.latex === "string" ? node.attrs.latex : "";
    return div;
  }
  if (node.type === "codeBlock") {
    const wrap = doc.createElement("div");
    wrap.className = "code-block";
    const pre = doc.createElement("pre");
    const code = doc.createElement("code");
    const text = (node.content ?? []).map((child) => child.text ?? "").join("");
    code.textContent = text;
    pre.appendChild(code);
    wrap.appendChild(pre);
    return wrap;
  }
  if (node.type === "table") {
    const wrap = doc.createElement("div");
    wrap.className = "tableWrapper";
    const table = doc.createElement("table");
    const tbody = doc.createElement("tbody");
    for (const row of node.content ?? []) {
      tbody.appendChild(renderNodeJson(row, doc, null));
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }
  if (node.type === "tableRow") {
    const tr = doc.createElement("tr");
    for (const cell of node.content ?? []) {
      tr.appendChild(renderNodeJson(cell, doc, null));
    }
    return tr;
  }
  if (node.type === "tableHeader" || node.type === "tableCell") {
    const el = doc.createElement(node.type === "tableHeader" ? "th" : "td");
    const align = node.attrs?.align;
    if (align === "left" || align === "center" || align === "right") {
      el.style.textAlign = align;
    }
    for (const child of node.content ?? []) {
      el.appendChild(renderNodeJson(child, doc, null));
    }
    return el;
  }
  if (node.type === "heading") {
    const rawLevel = typeof node.attrs?.level === "number" ? node.attrs.level : 2;
    const level = Math.min(6, Math.max(1, rawLevel));
    const el = doc.createElement(`h${level}`);
    if (wordLookKey !== null) el.setAttribute(WORD_LOOK_DOM_ATTRIBUTE, wordLookKey);
    for (const child of node.content ?? []) {
      el.appendChild(renderNodeJson(child, doc, null));
    }
    return el;
  }
  if (node.type === "bulletList" || node.type === "orderedList") {
    const el = doc.createElement(node.type === "orderedList" ? "ol" : "ul");
    // Mirrors `.mind-editor ul[data-id]` / `ol[data-id]` hanging-indent and marker styling.
    el.setAttribute("data-id", "draft");
    if (
      node.type === "orderedList" &&
      typeof node.attrs?.start === "number" &&
      node.attrs.start !== 1
    ) {
      el.setAttribute("start", String(node.attrs.start));
    }
    for (const child of node.content ?? []) {
      el.appendChild(renderNodeJson(child, doc, wordLookKey));
    }
    return el;
  }
  if (node.type === "listItem") {
    const li = doc.createElement("li");
    for (const child of node.content ?? []) {
      li.appendChild(renderNodeJson(child, doc, wordLookKey));
    }
    return li;
  }
  if (node.type === "blockquote") {
    const bq = doc.createElement("blockquote");
    for (const child of node.content ?? []) {
      bq.appendChild(renderNodeJson(child, doc, wordLookKey));
    }
    return bq;
  }
  // paragraph (default)
  const p = doc.createElement("p");
  if (wordLookKey !== null) p.setAttribute(WORD_LOOK_DOM_ATTRIBUTE, wordLookKey);
  for (const child of node.content ?? []) {
    p.appendChild(renderNodeJson(child, doc, null));
  }
  return p;
}

interface ActiveTableState {
  tbody: HTMLElement;
  align: TableAlign[];
  nextLine: number;
}

interface ActiveFenceState {
  settledNode: Text;
  tailNode: Text;
  closer: RegExp;
  indent: number;
  nextLine: number;
}

export interface DraftDomOptions {
  doc: Document;
  mode: "apply" | "waiting";
  wordLookKey: string | null;
  draftId: string;
  partIndex: number;
}

let nextDraftDomInstanceId = 0;

/**
 * Owns one stable ProseMirror widget root `<div>` and updates it incrementally as text chunks
 * arrive. Completed blocks and completed table rows are appended once and never rebuilt.
 */
export class IncrementalDraftDom {
  readonly instanceId = ++nextDraftDomInstanceId;
  readonly root: HTMLElement;
  private readonly doc: Document;
  private readonly wordLookKey: string | null;
  private readonly lines: string[] = [""];
  private settledLine = 0;
  private settledDomCount = 0;
  private activeTable: ActiveTableState | null = null;
  private activeFence: ActiveFenceState | null = null;
  private fastTailText: Text | null = null;
  private minHeightPx = 0;
  private minHeightChild: HTMLElement | null = null;

  constructor(options: DraftDomOptions) {
    this.doc = options.doc;
    this.wordLookKey = options.wordLookKey;
    const root = options.doc.createElement("div");
    root.setAttribute("contenteditable", "false");
    root.setAttribute("aria-hidden", "true");
    root.dataset.testid = "streamed-draft";
    root.dataset.draftId = options.draftId;
    root.dataset.draftPart = String(options.partIndex);
    root.dataset.draftMode = options.mode;
    const classes =
      options.mode === "waiting"
        ? ["mind-streamed-draft", "proposal-node--insert", "mind-streamed-draft--waiting"]
        : ["mind-streamed-draft"];
    if (options.wordLookKey !== null) classes.push("mind-streamed-draft--word-look");
    root.className = classes.join(" ");
    this.root = root;
  }

  /** True once at least one block has been rendered into the draft container. */
  get hasContent(): boolean {
    return this.root.childNodes.length > 0;
  }

  /** Keeps the replacement at least as tall as the block it hides so content below stays still. */
  setMinHeight(px: number): void {
    const next = Number.isFinite(px) && px > 0 ? px : 0;
    if (next === this.minHeightPx) return;
    this.minHeightPx = next;
    this.syncMinHeight();
  }

  /** Marks a replacement taking the first visible block's place so no top block gap is added. */
  setFirstBlock(first: boolean): void {
    this.root.classList.toggle("mind-streamed-draft--first", first);
  }

  /** Appends newly decoded text and incrementally patches only the active tail or newly completed rows/blocks. */
  append(rawDelta: string): boolean {
    if (rawDelta === "") return false;
    const delta = rawDelta.replace(/\r\n?/g, "\n");

    // Ultra-fast O(delta) path for growing a plain-text single-line paragraph (e.g., 100K-char stream).
    if (
      this.fastTailText !== null &&
      this.activeTable === null &&
      this.activeFence === null &&
      this.settledLine === this.lines.length - 1 &&
      !PLAIN_TAIL_TRIGGER.test(delta)
    ) {
      const lastIndex = this.lines.length - 1;
      const prev = this.lines[lastIndex] ?? "";
      if (prev.length > 0 && !PLAIN_TAIL_TRIGGER.test(prev[prev.length - 1] ?? "")) {
        this.lines[lastIndex] = prev + delta;
        this.fastTailText.appendData(delta);
        return true;
      }
    }

    const segments = delta.split("\n");
    const lastIdx = this.lines.length - 1;
    this.lines[lastIdx] = (this.lines[lastIdx] ?? "") + (segments[0] ?? "");
    for (let s = 1; s < segments.length; s += 1) {
      this.lines.push(segments[s] ?? "");
    }

    this.advanceSettled();
    this.renderTail();
    this.syncLayoutClasses();
    return true;
  }

  private clearTailDom(): void {
    this.fastTailText = null;
    while (this.root.childNodes.length > this.settledDomCount) {
      const last = this.root.lastChild;
      if (last) this.root.removeChild(last);
    }
  }

  private advanceSettled(): void {
    const lastComplete = this.lines.length - 2;

    for (;;) {
      // 1. Inside an open fenced code block.
      if (this.activeFence !== null) {
        const fence = this.activeFence;
        let closed = false;
        while (fence.nextLine <= lastComplete) {
          const idx = fence.nextLine;
          const line = this.lines[idx] ?? "";
          this.lines[idx] = "";
          fence.nextLine = idx + 1;
          if (fence.closer.test(line)) {
            fence.tailNode.data = "";
            this.settledLine = idx + 1;
            this.settledDomCount = this.root.childNodes.length;
            this.activeFence = null;
            closed = true;
            break;
          }
          const dedented = dedent(line, fence.indent);
          const prefix = fence.settledNode.data === "" ? "" : "\n";
          fence.settledNode.appendData(prefix + dedented);
        }
        if (!closed) {
          const rawLive = this.lines[this.lines.length - 1] ?? "";
          const live = fence.closer.test(rawLive)
            ? ""
            : holdTrailingPartialCitation(dedent(rawLive, fence.indent));
          const prefix = fence.settledNode.data === "" || live === "" ? "" : "\n";
          fence.tailNode.data = prefix + live;
          return;
        }
        continue;
      }

      // 2. Inside an active Markdown table: append ONLY complete rows (`<= lastComplete`).
      if (this.activeTable !== null) {
        const table = this.activeTable;
        let ended = false;
        while (table.nextLine <= lastComplete) {
          const idx = table.nextLine;
          const line = this.lines[idx] ?? "";
          if (isBlank(line) || !line.includes("|") || startsBlock(line)) {
            this.settledLine = idx;
            this.settledDomCount = this.root.childNodes.length;
            this.activeTable = null;
            ended = true;
            break;
          }
          const rowNode = parseTableRow(stripStreamedCitations(line, false), table.align, false);
          table.tbody.appendChild(renderNodeJson(rowNode, this.doc, null));
          this.lines[idx] = "";
          table.nextLine = idx + 1;
        }
        if (!ended) {
          // Trailing line at `lines.length - 1` is incomplete until `\n` arrives -> hold back.
          return;
        }
        continue;
      }

      // 3. Skip completed leading blank lines.
      while (this.settledLine <= lastComplete && isBlank(this.lines[this.settledLine] ?? "")) {
        this.lines[this.settledLine] = "";
        this.settledLine += 1;
      }
      if (this.settledLine > lastComplete) return;

      const line = this.lines[this.settledLine] ?? "";

      // 4. Opening fenced code block (complete header line).
      const fence = FENCE.exec(line);
      if (fence) {
        this.clearTailDom();
        const indent = (fence[1] ?? "").length;
        const marker = fence[2] ?? "```";
        const closer = new RegExp(
          `^ {0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}[ \\t]*$`,
        );
        const wrap = this.doc.createElement("div");
        wrap.className = "code-block";
        const pre = this.doc.createElement("pre");
        const code = this.doc.createElement("code");
        const settledNode = this.doc.createTextNode("");
        const tailNode = this.doc.createTextNode("");
        code.appendChild(settledNode);
        code.appendChild(tailNode);
        pre.appendChild(code);
        wrap.appendChild(pre);
        this.root.appendChild(wrap);
        this.lines[this.settledLine] = "";
        this.activeFence = {
          settledNode,
          tailNode,
          closer,
          indent,
          nextLine: this.settledLine + 1,
        };
        continue;
      }

      // 5. Table start (both header and delimiter lines complete).
      if (this.settledLine + 1 <= lastComplete) {
        const align = tableStart(this.lines, this.settledLine);
        if (align !== null) {
          this.clearTailDom();
          const wrap = this.doc.createElement("div");
          wrap.className = "tableWrapper";
          const table = this.doc.createElement("table");
          const tbody = this.doc.createElement("tbody");
          const headerNode = parseTableRow(stripStreamedCitations(line, false), align, true);
          tbody.appendChild(renderNodeJson(headerNode, this.doc, null));
          table.appendChild(tbody);
          wrap.appendChild(table);
          this.root.appendChild(wrap);
          this.lines[this.settledLine] = "";
          this.lines[this.settledLine + 1] = "";
          this.activeTable = {
            tbody,
            align,
            nextLine: this.settledLine + 2,
          };
          continue;
        }
      }

      // 6. Single-line completed heading or horizontal rule.
      if (HEADING.test(line) || RULE.test(line)) {
        this.clearTailDom();
        this.settleSlice(this.settledLine, this.settledLine + 1);
        continue;
      }

      // 7. Math block: keep in tail until blank line or closer settles.
      if (MATH_BLOCK.test(line)) {
        let end = this.settledLine + 1;
        while (end <= lastComplete && !isBlank(this.lines[end] ?? "")) end += 1;
        if (end <= lastComplete) {
          this.clearTailDom();
          this.settleSlice(this.settledLine, end);
          continue;
        }
        return;
      }

      // 8. List or blockquote: settle once a completed non-blank line after it starts another block.
      if (LIST_ITEM.test(line) || QUOTE.test(line)) {
        const isList = LIST_ITEM.test(line);
        let end = this.settledLine + 1;
        let splitAt = -1;
        while (end <= lastComplete) {
          const cur = this.lines[end] ?? "";
          if (isBlank(cur)) {
            let next = end + 1;
            while (next <= lastComplete && isBlank(this.lines[next] ?? "")) next += 1;
            if (next <= lastComplete) {
              const after = this.lines[next] ?? "";
              const continues = isList
                ? LIST_ITEM.test(after) || /^[ \t]{2,}/.test(after)
                : QUOTE.test(after);
              if (!continues) {
                splitAt = end;
                break;
              }
              end = next + 1;
              continue;
            }
            break;
          }
          if (isList && !LIST_ITEM.test(cur) && !/^[ \t]{2,}/.test(cur) && startsBlock(cur)) {
            splitAt = end;
            break;
          }
          if (!isList && !QUOTE.test(cur) && startsBlock(cur)) {
            splitAt = end;
            break;
          }
          end += 1;
        }
        if (splitAt > this.settledLine) {
          this.clearTailDom();
          this.settleSlice(this.settledLine, splitAt);
          continue;
        }
        return;
      }

      // 9. Normal paragraph: settles at a blank line, a block starter, or a pipe-table header.
      if (PIPE_ROW.test(line) && this.settledLine === lastComplete) {
        // Could still become a table header once the next line finishes.
        return;
      }
      let end = this.settledLine + 1;
      let splitAt = -1;
      while (end <= lastComplete) {
        const cur = this.lines[end] ?? "";
        if (
          isBlank(cur) ||
          startsBlock(cur) ||
          (end + 1 <= lastComplete && tableStart(this.lines, end) !== null)
        ) {
          splitAt = end;
          break;
        }
        if (PIPE_ROW.test(cur) && end === lastComplete) {
          // Hold back in case `cur` is a table header right after this paragraph.
          splitAt = end;
          break;
        }
        end += 1;
      }
      if (splitAt > this.settledLine) {
        this.clearTailDom();
        this.settleSlice(this.settledLine, splitAt);
        continue;
      }
      return;
    }
  }

  private settleSlice(from: number, to: number): void {
    const chunk = this.lines.slice(from, to).join("\n");
    for (let i = from; i < to; i += 1) this.lines[i] = "";
    this.settledLine = to;
    const cleaned = stripStreamedCitations(chunk, false);
    if (cleaned.trim() === "") return;
    const blocks = markdownToBlocks(cleaned, { streaming: false });
    for (const block of blocks) {
      this.root.appendChild(renderNodeJson(block, this.doc, this.wordLookKey));
    }
    this.settledDomCount = this.root.childNodes.length;
  }

  private renderTail(): void {
    if (this.activeTable !== null || this.activeFence !== null) return;
    this.clearTailDom();
    const rawTail = this.lines.slice(this.settledLine).join("\n");
    const cleaned = stripStreamedCitations(rawTail, true);
    if (cleaned.trim() === "") return;

    const blocks = markdownToBlocks(cleaned, { streaming: true, completeTableRows: true });
    for (const block of blocks) {
      if (
        block.type === "paragraph" &&
        (!block.content || block.content.length === 0) &&
        this.root.childNodes.length > 0
      ) {
        continue;
      }
      this.root.appendChild(renderNodeJson(block, this.doc, this.wordLookKey));
    }

    // Arm fast-append path when tail is a single plain-text `<p>` on the last line.
    if (
      this.settledLine === this.lines.length - 1 &&
      this.root.childNodes.length === this.settledDomCount + 1
    ) {
      const only = this.root.lastChild;
      if (
        only !== null &&
        only.nodeType === 1 &&
        (only as Element).tagName === "P" &&
        only.childNodes.length === 1 &&
        only.firstChild?.nodeType === 3
      ) {
        const textNode = only.firstChild as Text;
        if (textNode.data === rawTail) {
          this.fastTailText = textNode;
        } else if (
          rawTail.startsWith(textNode.data) &&
          /^[ \t]+$/.test(rawTail.slice(textNode.data.length)) &&
          !PLAIN_TAIL_TRIGGER.test(rawTail)
        ) {
          textNode.appendData(rawTail.slice(textNode.data.length));
          this.fastTailText = textNode;
        }
      }
    }
  }

  private syncLayoutClasses(): void {
    const first = this.root.firstElementChild;
    const isHeading = this.wordLookKey === null && first !== null && /^H[1-6]$/.test(first.tagName);
    this.root.classList.toggle("mind-streamed-draft--heading-first", isHeading);
    this.syncMinHeight();
  }

  private syncMinHeight(): void {
    const first = this.root.firstElementChild;
    if (this.minHeightChild && this.minHeightChild !== first) {
      this.minHeightChild.style.minHeight = "";
      this.minHeightChild = null;
    }
    if (this.minHeightPx <= 0) {
      this.root.style.minHeight = "";
      if (this.minHeightChild) {
        this.minHeightChild.style.minHeight = "";
        this.minHeightChild = null;
      }
      return;
    }
    const px = `${this.minHeightPx}px`;
    // A single Word-look block carries its own top/bottom margins; putting min-height on it keeps
    // margin collapsing with neighbours identical to the hidden block.
    if (
      this.wordLookKey !== null &&
      this.root.childElementCount === 1 &&
      first instanceof HTMLElement
    ) {
      this.root.style.minHeight = "";
      first.style.minHeight = px;
      this.minHeightChild = first;
      return;
    }
    if (this.minHeightChild) {
      this.minHeightChild.style.minHeight = "";
      this.minHeightChild = null;
    }
    this.root.style.minHeight = px;
  }
}
