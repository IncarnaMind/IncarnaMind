/**
 * O(1)-memory streaming CommonMark code-fence tracker for Note reply writing (#4392):
 * tracks arbitrary fence run lengths across deltas, closes only on the same character with a run
 * at least as long, and recognises fenced code blocks nested inside list items.
 */

interface Fence {
  readonly char: "`" | "~";
  readonly len: number;
  readonly maxCloseIndent: number;
}

type LinePhase =
  | "indent"
  | "list-marker"
  | "list-space"
  | "fence-run"
  | "fence-after"
  | "text"
  | "invalid";

const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";
const isBullet = (ch: string): boolean => ch === "-" || ch === "*" || ch === "+";
const tabWidth = (col: number): number => 4 - (col % 4);

export interface ReplyFenceTracker {
  readonly inFence: boolean;
  feed(text: string): void;
  finishLine(): void;
  resetLine(): void;
  resetAll(): void;
}

export function createReplyFenceTracker(): ReplyFenceTracker {
  let fence: Fence | null = null;
  let listIndents: number[] = [];
  let phase: LinePhase = "indent";
  let col = 0;
  let markerIndent = 0;
  let markerKind: "bullet" | "ordered" | "ordered-delim" = "bullet";
  let markerDigits = 0;
  let markerWidth = 0;
  let listMarkerCol = 0;
  let spaceAfterMarker = 0;
  let runChar: "`" | "~" = "`";
  let runLen = 0;
  let infoHasBacktick = false;

  const currentListIndent = (): number => listIndents.at(-1) ?? 0;

  const popListIndents = (indent: number): void => {
    while (listIndents.length > 0 && (listIndents.at(-1) ?? 0) > indent) {
      listIndents.pop();
    }
  };

  const resetLine = () => {
    phase = "indent";
    col = 0;
    markerIndent = 0;
    markerKind = "bullet";
    markerDigits = 0;
    markerWidth = 0;
    listMarkerCol = 0;
    spaceAfterMarker = 0;
    runLen = 0;
    infoHasBacktick = false;
  };

  const startContentAfterList = (ch: string, contentCol: number, inFenceRange: boolean): void => {
    popListIndents(markerIndent);
    listIndents.push(contentCol);
    if (inFenceRange && (ch === "`" || ch === "~")) {
      runChar = ch;
      runLen = 1;
      phase = "fence-run";
      return;
    }
    if (inFenceRange && (isBullet(ch) || isDigit(ch))) {
      markerIndent = contentCol;
      markerKind = isDigit(ch) ? "ordered" : "bullet";
      markerDigits = isDigit(ch) ? 1 : 0;
      markerWidth = 1;
      phase = "list-marker";
      return;
    }
    phase = "text";
  };

  const feedChar = (ch: string): void => {
    if (ch === "\r") return;
    if (phase === "text" || phase === "invalid") return;
    if (phase === "fence-after") {
      if (fence !== null) {
        if (ch !== " " && ch !== "\t") phase = "invalid";
      } else if (runChar === "`" && ch === "`") {
        infoHasBacktick = true;
      }
      return;
    }
    if (phase === "fence-run") {
      if (ch === runChar) {
        runLen += 1;
        return;
      }
      if (runLen < 3) {
        phase = fence !== null ? "invalid" : "text";
        return;
      }
      phase = "fence-after";
      feedChar(ch);
      return;
    }
    if (phase === "indent") {
      if (ch === " ") {
        col += 1;
        return;
      }
      if (ch === "\t") {
        col += tabWidth(col);
        return;
      }
      if (fence !== null) {
        if (col <= fence.maxCloseIndent && ch === fence.char) {
          runChar = ch;
          runLen = 1;
          phase = "fence-run";
        } else {
          phase = "invalid";
        }
        return;
      }
      const maxIndent = currentListIndent() + 3;
      if (col <= maxIndent && (isBullet(ch) || isDigit(ch))) {
        markerIndent = col;
        markerKind = isDigit(ch) ? "ordered" : "bullet";
        markerDigits = isDigit(ch) ? 1 : 0;
        markerWidth = 1;
        phase = "list-marker";
        return;
      }
      popListIndents(col);
      if (col <= currentListIndent() + 3 && (ch === "`" || ch === "~")) {
        runChar = ch;
        runLen = 1;
        phase = "fence-run";
        return;
      }
      phase = "text";
      return;
    }
    if (phase === "list-marker") {
      if (markerKind === "ordered") {
        if (isDigit(ch) && markerDigits < 9) {
          markerDigits += 1;
          markerWidth += 1;
          return;
        }
        if (ch === "." || ch === ")") {
          markerKind = "ordered-delim";
          markerWidth += 1;
          return;
        }
        popListIndents(markerIndent);
        phase = "text";
        return;
      }
      if (ch === " " || ch === "\t") {
        listMarkerCol = markerIndent + markerWidth;
        spaceAfterMarker = ch === "\t" ? tabWidth(listMarkerCol) : 1;
        phase = "list-space";
        return;
      }
      popListIndents(markerIndent);
      phase = "text";
      return;
    }
    if (ch === " ") {
      spaceAfterMarker += 1;
      return;
    }
    if (ch === "\t") {
      spaceAfterMarker += tabWidth(listMarkerCol + spaceAfterMarker);
      return;
    }
    const contentCol = spaceAfterMarker <= 4 ? listMarkerCol + spaceAfterMarker : listMarkerCol + 1;
    startContentAfterList(ch, contentCol, spaceAfterMarker <= 4);
  };

  return {
    get inFence() {
      return fence !== null;
    },
    feed(text: string) {
      for (let i = 0; i < text.length; i += 1) {
        feedChar(text[i] ?? "");
      }
    },
    finishLine() {
      if (fence === null) {
        if (
          (phase === "list-marker" &&
            (markerKind === "bullet" || markerKind === "ordered-delim")) ||
          phase === "list-space"
        ) {
          popListIndents(markerIndent);
          listIndents.push(markerIndent + markerWidth + 1);
        } else if (
          (phase === "fence-run" || phase === "fence-after") &&
          runLen >= 3 &&
          !(runChar === "`" && infoHasBacktick)
        ) {
          fence = { char: runChar, len: runLen, maxCloseIndent: currentListIndent() + 3 };
        }
      } else if (
        (phase === "fence-run" || phase === "fence-after") &&
        runChar === fence.char &&
        runLen >= fence.len
      ) {
        fence = null;
      }
      resetLine();
    },
    resetLine,
    resetAll() {
      fence = null;
      listIndents = [];
      resetLine();
    },
  };
}
