/**
 * Per-line state and character helpers for CommonMark code-fence and list tracking (#4392, #4840).
 */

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
  if (inBlockRange && ch === ">") line.isBlockquote = true;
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
