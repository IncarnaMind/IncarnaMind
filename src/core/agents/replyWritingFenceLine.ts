/**
 * Per-line state and character helpers for CommonMark code-fence and list tracking (#4392, #4840).
 */

import { freshHtmlLine, type HtmlLineState, startHtmlLine } from "./replyWritingHtmlBlock";

export interface Fence {
  readonly char: "`" | "~";
  readonly len: number;
  readonly containerIndent: number;
  readonly maxCloseIndent: number;
}

export interface ListItem {
  readonly indent: number;
  empty: boolean;
}

export type LinePhase =
  | "indent"
  | "list-marker"
  | "list-space"
  | "atx-hash"
  | "fence-run"
  | "fence-after"
  | "blockquote-space"
  | "blockquote-body"
  | "text"
  | "invalid";

export interface LineState {
  phase: LinePhase;
  col: number;
  markerIndent: number;
  markerKind: "bullet" | "ordered" | "ordered-delim";
  markerDigits: number;
  orderedNumber: number;
  markerWidth: number;
  listMarkerCol: number;
  spaceAfterMarker: number;
  atxHashes: number;
  isAtxHeading: boolean;
  isBlockquote: boolean;
  blockquoteIndent: number;
  pushedList: boolean;
  indentedCode: boolean;
  runChar: "`" | "~";
  runLen: number;
  infoHasBacktick: boolean;
  tbChar: "-" | "*" | "_" | null;
  tbCount: number;
  tbIndent: number;
  setextChar: "=" | "-" | null;
  setextCount: number;
  setextSpacesOnly: boolean;
  html: HtmlLineState;
  htmlIndent: number;
}

export const freshLine = (): LineState => ({
  phase: "indent",
  col: 0,
  markerIndent: 0,
  markerKind: "bullet",
  markerDigits: 0,
  orderedNumber: 0,
  markerWidth: 0,
  listMarkerCol: 0,
  spaceAfterMarker: 0,
  atxHashes: 0,
  isAtxHeading: false,
  isBlockquote: false,
  blockquoteIndent: 0,
  pushedList: false,
  indentedCode: false,
  runChar: "`",
  runLen: 0,
  infoHasBacktick: false,
  tbChar: null,
  tbCount: 0,
  tbIndent: 0,
  setextChar: null,
  setextCount: 0,
  setextSpacesOnly: false,
  html: freshHtmlLine(),
  htmlIndent: 0,
});

export const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";
export const isBullet = (ch: string): boolean => ch === "-" || ch === "*" || ch === "+";
export const isThematicChar = (ch: string): ch is "-" | "*" | "_" =>
  ch === "-" || ch === "*" || ch === "_";
export const tabWidth = (col: number): number => 4 - (col % 4);

export function updateLineCandidates(line: LineState, ch: string): void {
  if (line.tbChar !== null) {
    if (ch === line.tbChar) line.tbCount += 1;
    else if (ch !== " " && ch !== "\t") line.tbChar = null;
  }
  if (line.setextChar !== null) {
    if (ch === line.setextChar && !line.setextSpacesOnly) line.setextCount += 1;
    else if (ch === " " || ch === "\t") line.setextSpacesOnly = true;
    else line.setextChar = null;
  }
}

export function startBlockOnLine(
  line: LineState,
  ch: string,
  atCol: number,
  inBlockRange: boolean,
): void {
  if (inBlockRange && line.tbChar === null && isThematicChar(ch)) {
    line.tbChar = ch;
    line.tbCount = 1;
    line.tbIndent = atCol;
  }
  if (inBlockRange && (isBullet(ch) || isDigit(ch))) {
    line.markerIndent = atCol;
    line.markerKind = isDigit(ch) ? "ordered" : "bullet";
    line.markerDigits = isDigit(ch) ? 1 : 0;
    line.orderedNumber = isDigit(ch) ? ch.charCodeAt(0) - 48 : 0;
    line.markerWidth = 1;
    line.phase = "list-marker";
    return;
  }
  if (inBlockRange && (ch === "`" || ch === "~")) {
    line.runChar = ch;
    line.runLen = 1;
    line.phase = "fence-run";
    return;
  }
  if (inBlockRange && ch === "#") {
    line.atxHashes = 1;
    line.phase = "atx-hash";
    return;
  }
  if (inBlockRange && ch === ">") {
    line.isBlockquote = true;
    line.blockquoteIndent = atCol;
    line.phase = "blockquote-space";
    return;
  }
  if (inBlockRange && ch === "<") {
    line.htmlIndent = atCol;
    startHtmlLine(line.html);
  }
  line.phase = "text";
}

export function isValidOpeningFence(line: LineState): boolean {
  return (
    (line.phase === "fence-run" || line.phase === "fence-after") &&
    line.runLen >= 3 &&
    !(line.runChar === "`" && line.infoHasBacktick)
  );
}

export function isValidClosingFence(line: LineState, fence: Fence): boolean {
  return (
    (line.phase === "fence-run" || line.phase === "fence-after") &&
    line.runChar === fence.char &&
    line.runLen >= fence.len
  );
}

export function isEmptyListItemLine(line: LineState): boolean {
  return (
    (line.phase === "list-marker" &&
      (line.markerKind === "bullet" || line.markerKind === "ordered-delim")) ||
    line.phase === "list-space"
  );
}

export function stepAtxOrFencePhase(line: LineState, ch: string, fence: Fence | null): boolean {
  if (line.phase === "atx-hash") {
    if (ch === "#" && line.atxHashes < 6) {
      line.atxHashes += 1;
      return true;
    }
    if (ch === " " || ch === "\t") line.isAtxHeading = true;
    line.phase = "text";
    return true;
  }
  if (line.phase === "fence-after") {
    if (fence !== null) {
      if (ch !== " " && ch !== "\t") line.phase = "invalid";
    } else if (line.runChar === "`" && ch === "`") {
      line.infoHasBacktick = true;
    }
    return true;
  }
  if (line.phase === "fence-run") {
    if (ch === line.runChar) {
      line.runLen += 1;
      return true;
    }
    if (line.runLen < 3) {
      line.phase = fence !== null ? "invalid" : "text";
      return true;
    }
    line.phase = "fence-after";
    return stepAtxOrFencePhase(line, ch, fence);
  }
  return false;
}

export function stepListMarkerChar(line: LineState, ch: string): void {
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
}
