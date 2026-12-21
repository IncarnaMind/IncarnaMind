/**
 * O(1)-memory streaming CommonMark code-fence tracker for Note reply writing (#4392, #4840):
 * tracks arbitrary fence run lengths across deltas, closes only on the same character with a run
 * at least as long, and follows CommonMark 0.31.2 list-container, lazy-continuation, and
 * paragraph-interruption rules for fenced code blocks nested inside list items.
 */

import {
  type Fence,
  freshLine,
  isDigit,
  isEmptyListItemLine,
  isValidClosingFence,
  isValidOpeningFence,
  type ListItem,
  startBlockOnLine,
  tabWidth,
  updateLineCandidates,
} from "./replyWritingFenceLine";

export interface ReplyFenceTracker {
  readonly inFence: boolean;
  readonly containerIndent: number;
  feed(text: string): void;
  finishLine(): void;
  resetLine(): void;
  resetAll(): void;
}

export function createReplyFenceTracker(): ReplyFenceTracker {
  let fence: Fence | null = null;
  let listStack: ListItem[] = [];
  let inParagraph = false;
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

  const resetLine = () => {
    line = freshLine();
  };

  const feedChar = (ch: string): void => {
    if (ch === "\r") return;
    updateLineCandidates(line, ch);
    if (line.phase === "text" || line.phase === "invalid") return;
    if (line.phase === "atx-hash") {
      if (ch === "#" && line.atxHashes < 6) {
        line.atxHashes += 1;
        return;
      }
      if (ch === " " || ch === "\t") line.isAtxHeading = true;
      line.phase = "text";
      return;
    }
    if (line.phase === "fence-after") {
      if (fence !== null) {
        if (ch !== " " && ch !== "\t") line.phase = "invalid";
      } else if (line.runChar === "`" && ch === "`") {
        line.infoHasBacktick = true;
      }
      return;
    }
    if (line.phase === "fence-run") {
      if (ch === line.runChar) {
        line.runLen += 1;
        return;
      }
      if (line.runLen < 3) {
        line.phase = fence !== null ? "invalid" : "text";
        return;
      }
      line.phase = "fence-after";
      feedChar(ch);
      return;
    }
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
      if (line.markerKind === "ordered") {
        if (isDigit(ch) && line.markerDigits < 9) {
          line.markerDigits += 1;
          line.orderedNumber = line.orderedNumber * 10 + (ch.charCodeAt(0) - 48);
          line.markerWidth += 1;
          return;
        }
        if (ch === "." || ch === ")") {
          line.markerKind = "ordered-delim";
          line.markerWidth += 1;
          return;
        }
        line.phase = "text";
        return;
      }
      if (ch === " " || ch === "\t") {
        line.listMarkerCol = line.markerIndent + line.markerWidth;
        line.spaceAfterMarker = ch === "\t" ? tabWidth(line.listMarkerCol) : 1;
        line.phase = "list-space";
        return;
      }
      line.phase = "text";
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
    startBlockOnLine(line, ch, contentCol, inFenceRange);
  };

  return {
    get inFence() {
      return fence !== null;
    },
    get containerIndent() {
      return fence?.containerIndent ?? 0;
    },
    feed(text: string) {
      for (let i = 0; i < text.length; i += 1) {
        feedChar(text[i] ?? "");
      }
    },
    finishLine() {
      if (fence === null) {
        if (line.phase === "indent") {
          inParagraph = false;
          if (listStack.at(-1)?.empty) listStack.pop();
        } else if (line.tbChar !== null && line.tbCount >= 3) {
          popListIndents(line.tbIndent);
          if (line.tbIndent >= currentListIndent()) markTopNonEmpty();
          inParagraph = false;
        } else if (line.setextChar !== null && line.setextCount >= 1) {
          inParagraph = false;
        } else if (isEmptyListItemLine(line)) {
          const interruptsParagraph = inParagraph && line.markerIndent >= currentListIndent();
          if (!interruptsParagraph) {
            popListIndents(line.markerIndent);
            markTopNonEmpty();
            listStack.push({ indent: line.markerIndent + line.markerWidth + 1, empty: true });
            inParagraph = false;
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
        } else if (line.isAtxHeading || line.phase === "atx-hash" || line.isBlockquote) {
          if (!line.pushedList) popListIndents(line.col);
          markTopNonEmpty();
          inParagraph = false;
        } else if (line.pushedList) {
          inParagraph = !line.indentedCode;
        } else if (!inParagraph) {
          popListIndents(line.col);
          markTopNonEmpty();
          inParagraph = line.col < currentListIndent() + 4;
        }
      } else {
        inParagraph = false;
        if (isValidClosingFence(line, fence)) fence = null;
      }
      resetLine();
    },
    resetLine,
    resetAll() {
      fence = null;
      listStack = [];
      inParagraph = false;
      resetLine();
    },
  };
}
