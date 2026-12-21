/**
 * Streaming line-marker parser for Note reply writing (`<<note ¶0+>>`, `<<note ¶end+>>`, and
 * optional `<</note>>`), with CommonMark code-fence tracking including list-item fences (#4392).
 */

import { createReplyFenceTracker } from "./replyWritingFence";

export type NoteWritePlace = "¶0+" | "¶end+";

export type MarkerEvent =
  | { kind: "prose"; text: string }
  | { kind: "open"; place: NoteWritePlace; rawLine: string }
  | { kind: "write"; text: string }
  | { kind: "close"; rawLine: string };

const OPEN_ZERO = "<<note ¶0+>>";
const OPEN_END = "<<note ¶end+>>";
const CLOSE_NOTE = "<</note>>";
const OPEN_MARKERS: readonly string[] = [OPEN_ZERO, OPEN_END];
const CLOSE_MARKERS: readonly string[] = [CLOSE_NOTE];

export function matchOpenMarker(line: string): NoteWritePlace | null {
  const trimmed = line.replace(/\r$/, "").trim();
  if (trimmed === OPEN_ZERO) return "¶0+";
  if (trimmed === OPEN_END) return "¶end+";
  return null;
}

export function matchCloseMarker(line: string): boolean {
  return line.replace(/\r$/, "").trim() === CLOSE_NOTE;
}

function leadingIndentOf(line: string): number {
  let col = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === " ") {
      col += 1;
    } else if (ch === "\t") {
      col += 4 - (col % 4);
    } else {
      break;
    }
  }
  return col;
}

function couldBeMarkerTarget(line: string, targets: readonly string[]): boolean {
  const endsCr = line.endsWith("\r");
  const clean = endsCr ? line.slice(0, -1) : line;
  const trimmedLeft = clean.replace(/^[ \t]+/, "");
  if (trimmedLeft === "") return !endsCr;
  for (const target of targets) {
    if (target.startsWith(trimmedLeft)) {
      return !endsCr || trimmedLeft === target;
    }
    if (trimmedLeft.startsWith(target)) {
      const rest = trimmedLeft.slice(target.length);
      if (/^[ \t]*$/.test(rest)) return true;
    }
  }
  return false;
}

export interface ReplyMarkerParser {
  readonly mode: "prose" | "writing";
  readonly hasBufferedLine: boolean;
  push(delta: string): MarkerEvent[];
  flush(discardIncompleteMarker?: boolean): MarkerEvent[];
  onPartBoundary(): MarkerEvent[];
  endWriting(discardIncompleteMarker?: boolean): MarkerEvent[];
}

export function createReplyMarkerParser(): ReplyMarkerParser {
  let mode: "prose" | "writing" = "prose";
  const fence = createReplyFenceTracker();
  let atLineStart = true;
  let lineBuf = "";

  const resetLine = () => {
    atLineStart = true;
    lineBuf = "";
    fence.resetLine();
  };

  const resetBlock = () => {
    atLineStart = true;
    lineBuf = "";
    fence.resetAll();
  };

  const pushContent = (events: MarkerEvent[], text: string) => {
    if (text === "") return;
    const kind = mode === "prose" ? "prose" : "write";
    const last = events.at(-1);
    if (last && last.kind === kind) {
      last.text += text;
    } else {
      events.push({ kind, text });
    }
  };

  const flushPending = (discardIncompleteMarker = false): MarkerEvent[] => {
    if (lineBuf === "") return [];
    const pending = lineBuf;
    lineBuf = "";
    atLineStart = true;
    if (mode === "prose") {
      const place = matchOpenMarker(pending);
      if (place !== null) {
        mode = "writing";
        resetBlock();
        return [{ kind: "open", place, rawLine: pending }];
      }
      resetLine();
      return discardIncompleteMarker ? [] : [{ kind: "prose", text: pending }];
    }
    if (matchCloseMarker(pending)) {
      mode = "prose";
      resetBlock();
      return [{ kind: "close", rawLine: pending }];
    }
    resetLine();
    return discardIncompleteMarker ? [] : [{ kind: "write", text: pending }];
  };

  return {
    get mode() {
      return mode;
    },
    get hasBufferedLine() {
      return lineBuf !== "";
    },
    push(delta: string): MarkerEvent[] {
      if (delta === "") return [];
      const events: MarkerEvent[] = [];
      let pos = 0;
      while (pos < delta.length) {
        const nl = delta.indexOf("\n", pos);
        const hasNl = nl !== -1;
        const end = hasNl ? nl + 1 : delta.length;
        const chunk = delta.slice(pos, end);
        pos = end;

        if (!atLineStart) {
          fence.feed(hasNl ? chunk.slice(0, -1) : chunk);
          pushContent(events, chunk);
          if (hasNl) {
            fence.finishLine();
            resetLine();
          }
          continue;
        }

        if (fence.inFence && fence.containerIndent === 0) {
          fence.feed(hasNl ? chunk.slice(0, -1) : chunk);
          pushContent(events, chunk);
          if (hasNl) {
            fence.finishLine();
            resetLine();
          } else {
            atLineStart = false;
          }
          continue;
        }

        if (hasNl) {
          const rawLine = `${lineBuf}${chunk}`;
          const lineContent = rawLine.slice(0, -1);
          lineBuf = "";
          const markerAllowed =
            !fence.inFence || leadingIndentOf(lineContent) < fence.containerIndent;
          if (markerAllowed) {
            if (mode === "prose") {
              const place = matchOpenMarker(lineContent);
              if (place !== null) {
                mode = "writing";
                resetBlock();
                events.push({ kind: "open", place, rawLine });
                continue;
              }
            } else if (matchCloseMarker(lineContent)) {
              mode = "prose";
              resetBlock();
              events.push({ kind: "close", rawLine });
              continue;
            }
          }
          fence.feed(lineContent);
          pushContent(events, rawLine);
          fence.finishLine();
          resetLine();
        } else {
          lineBuf += chunk;
          const targets = mode === "prose" ? OPEN_MARKERS : CLOSE_MARKERS;
          const mayBeMarker =
            (!fence.inFence || leadingIndentOf(lineBuf) < fence.containerIndent) &&
            couldBeMarkerTarget(lineBuf, targets);
          if (!mayBeMarker) {
            const flush = lineBuf;
            lineBuf = "";
            atLineStart = false;
            fence.feed(flush);
            pushContent(events, flush);
          }
        }
      }
      return events;
    },
    flush: flushPending,
    onPartBoundary(): MarkerEvent[] {
      const events = flushPending(false);
      resetBlock();
      return events;
    },
    endWriting(discardIncompleteMarker = false): MarkerEvent[] {
      if (mode !== "writing") return [];
      const events = flushPending(discardIncompleteMarker);
      mode = "prose";
      resetBlock();
      return events;
    },
  };
}
