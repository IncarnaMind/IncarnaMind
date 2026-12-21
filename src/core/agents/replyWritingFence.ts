/**
 * O(1)-memory streaming CommonMark code-fence tracker for Note reply writing (#4392, #4840):
 * tracks arbitrary fence run lengths across deltas, closes only on the same character with a run
 * at least as long, and follows CommonMark 0.31.2 list-container, lazy-continuation, block-quote,
 * HTML-block (§4.6), and paragraph-interruption rules.
 */

import {
  type Fence,
  freshLine,
  isEmptyListItemLine,
  isValidClosingFence,
  isValidOpeningFence,
  type ListItem,
  startBlockOnLine,
  stepAtxOrFencePhase,
  stepListMarkerChar,
  tabWidth,
  updateLineCandidates,
} from "./replyWritingFenceLine";
import {
  type ActiveHtmlBlock,
  classifyHtmlBlockStart,
  feedHtmlChar,
  htmlBlockEndedOnLine,
} from "./replyWritingHtmlBlock";

const MAX_BLOCKQUOTE_DEPTH = 4;

export interface ReplyFenceTracker {
  readonly inFence: boolean;
  readonly containerIndent: number;
  readonly inParagraph: boolean;
  feed(text: string): void;
  finishLine(): void;
  resetLine(): void;
  resetAll(): void;
}

export function createReplyFenceTracker(depth = 0): ReplyFenceTracker {
  let fence: Fence | null = null;
  let htmlBlock: ActiveHtmlBlock | null = null;
  let listStack: ListItem[] = [];
  let inParagraph = false;
  let bqTracker: ReplyFenceTracker | null = null;
  let bqContainerIndent = 0;
  let line = freshLine();

  const currentListIndent = (): number => listStack.at(-1)?.indent ?? 0;

  const indentAt = (indent: number): number => {
    for (let i = listStack.length - 1; i >= 0; i -= 1) {
      const item = listStack[i];
      if (item && item.indent <= indent) return item.indent;
    }
    return 0;
  };

  const popListIndents = (indent: number): void => {
    while (listStack.length > 0 && (listStack.at(-1)?.indent ?? 0) > indent) {
      listStack.pop();
    }
  };

  const markTopNonEmpty = (): void => {
    const top = listStack.at(-1);
    if (top) top.empty = false;
  };

  const ensureBqTracker = (atIndent: number): ReplyFenceTracker | null => {
    if (depth >= MAX_BLOCKQUOTE_DEPTH) return null;
    if (bqTracker === null || bqContainerIndent !== atIndent) {
      bqTracker = createReplyFenceTracker(depth + 1);
      bqContainerIndent = atIndent;
    }
    return bqTracker;
  };

  const resetLine = () => {
    line = freshLine();
    bqTracker?.resetLine();
  };

  const feedChar = (ch: string): void => {
    if (ch === "\r") return;
    if (line.phase === "blockquote-space") {
      line.phase = "blockquote-body";
      const inner = ensureBqTracker(line.blockquoteIndent);
      if (ch === " ") return;
      if (ch === "\t") {
        // CommonMark §5.1: optional space after ">" takes 1 column of a tab, leaving 3 spaces.
        const rem = tabWidth(line.blockquoteIndent + 1) - 1;
        if (rem > 0) inner?.feed(" ".repeat(rem));
        return;
      }
      inner?.feed(ch);
      return;
    }
    if (line.phase === "blockquote-body") {
      ensureBqTracker(line.blockquoteIndent)?.feed(ch);
      return;
    }
    feedHtmlChar(line.html, ch);
    updateLineCandidates(line, ch);
    if (line.phase === "text" || line.phase === "invalid") return;
    if (stepAtxOrFencePhase(line, ch, fence)) return;
    if (line.phase === "indent") {
      if (ch === " ") {
        line.col += 1;
        return;
      }
      if (ch === "\t") {
        line.col += tabWidth(line.col);
        return;
      }
      if (fence !== null) {
        if (line.col < fence.containerIndent) {
          fence = null;
          popListIndents(line.col);
        } else {
          if (line.col <= fence.maxCloseIndent && ch === fence.char) {
            line.runChar = ch;
            line.runLen = 1;
            line.phase = "fence-run";
          } else {
            line.phase = "invalid";
          }
          return;
        }
      }
      if (htmlBlock !== null) {
        if (line.col < htmlBlock.containerIndent) {
          htmlBlock = null;
          popListIndents(line.col);
        } else {
          line.phase = "text";
          return;
        }
      }
      const curIndent = currentListIndent();
      if (
        inParagraph &&
        line.col >= curIndent &&
        line.col <= curIndent + 3 &&
        (ch === "=" || ch === "-")
      ) {
        line.setextChar = ch;
        line.setextCount = 1;
        line.setextSpacesOnly = false;
      }
      startBlockOnLine(line, ch, line.col, line.col <= indentAt(line.col) + 3);
      return;
    }
    if (line.phase === "list-marker") {
      stepListMarkerChar(line, ch);
      return;
    }
    if (ch === " ") {
      line.spaceAfterMarker += 1;
      return;
    }
    if (ch === "\t") {
      line.spaceAfterMarker += tabWidth(line.listMarkerCol + line.spaceAfterMarker);
      return;
    }
    const interruptsParagraph = inParagraph && line.markerIndent >= currentListIndent();
    if (interruptsParagraph && line.markerKind === "ordered-delim" && line.orderedNumber !== 1) {
      line.phase = "text";
      return;
    }
    const inFenceRange = line.spaceAfterMarker <= 4;
    const contentCol = inFenceRange
      ? line.listMarkerCol + line.spaceAfterMarker
      : line.listMarkerCol + 1;
    popListIndents(line.markerIndent);
    markTopNonEmpty();
    listStack.push({ indent: contentCol, empty: false });
    line.pushedList = true;
    line.indentedCode = !inFenceRange;
    inParagraph = false;
    bqTracker = null;
    startBlockOnLine(line, ch, contentCol, inFenceRange);
  };

  return {
    get inFence() {
      return fence !== null;
    },
    get containerIndent() {
      return fence?.containerIndent ?? 0;
    },
    get inParagraph() {
      return inParagraph || (bqTracker?.inParagraph ?? false);
    },
    feed(text: string) {
      for (let i = 0; i < text.length; i += 1) {
        feedChar(text[i] ?? "");
      }
    },
    finishLine() {
      if (fence !== null) {
        inParagraph = false;
        bqTracker = null;
        if (isValidClosingFence(line, fence)) fence = null;
      } else if (htmlBlock !== null) {
        inParagraph = false;
        bqTracker = null;
        if (line.phase === "indent") {
          if (htmlBlock.type === 6 || htmlBlock.type === 7) htmlBlock = null;
        } else if (htmlBlockEndedOnLine(line.html, htmlBlock.type)) {
          htmlBlock = null;
        }
      } else if (line.isBlockquote) {
        if (!line.pushedList) popListIndents(line.blockquoteIndent);
        markTopNonEmpty();
        inParagraph = false;
        ensureBqTracker(line.blockquoteIndent)?.finishLine();
      } else if (line.phase === "indent") {
        inParagraph = false;
        bqTracker = null;
        if (listStack.at(-1)?.empty) listStack.pop();
      } else if (line.tbChar !== null && line.tbCount >= 3) {
        popListIndents(line.tbIndent);
        if (line.tbIndent >= currentListIndent()) markTopNonEmpty();
        inParagraph = false;
        bqTracker = null;
      } else if (line.setextChar !== null && line.setextCount >= 1) {
        inParagraph = false;
        bqTracker = null;
      } else if (isEmptyListItemLine(line)) {
        const interruptsParagraph = inParagraph && line.markerIndent >= currentListIndent();
        if (!interruptsParagraph) {
          popListIndents(line.markerIndent);
          markTopNonEmpty();
          listStack.push({ indent: line.markerIndent + line.markerWidth + 1, empty: true });
          inParagraph = false;
          bqTracker = null;
        }
      } else if (isValidOpeningFence(line)) {
        if (!line.pushedList) popListIndents(line.col);
        markTopNonEmpty();
        const containerIndent = currentListIndent();
        fence = {
          char: line.runChar,
          len: line.runLen,
          containerIndent,
          maxCloseIndent: containerIndent + 3,
        };
        inParagraph = false;
        bqTracker = null;
      } else if (line.isAtxHeading || line.phase === "atx-hash") {
        if (!line.pushedList) popListIndents(line.col);
        markTopNonEmpty();
        inParagraph = false;
        bqTracker = null;
      } else {
        const htmlInterrupts = inParagraph || (bqTracker?.inParagraph ?? false);
        const htmlType = classifyHtmlBlockStart(line.html, htmlInterrupts);
        if (htmlType !== null) {
          if (!line.pushedList) popListIndents(line.htmlIndent);
          markTopNonEmpty();
          if (htmlType >= 6 || !htmlBlockEndedOnLine(line.html, htmlType)) {
            htmlBlock = { type: htmlType, containerIndent: currentListIndent() };
          }
          inParagraph = false;
          bqTracker = null;
        } else if (line.pushedList) {
          inParagraph = !line.indentedCode;
          bqTracker = null;
        } else if (bqTracker?.inParagraph) {
          // Lazy continuation of the active block quote's paragraph: outer inParagraph stays false.
        } else {
          bqTracker = null;
          if (!inParagraph) {
            popListIndents(line.col);
            markTopNonEmpty();
            inParagraph = line.col < currentListIndent() + 4;
          }
        }
      }
      resetLine();
    },
    resetLine,
    resetAll() {
      fence = null;
      htmlBlock = null;
      listStack = [];
      inParagraph = false;
      bqTracker = null;
      bqContainerIndent = 0;
      resetLine();
    },
  };
}
