/**
 * Streaming line-marker parser for Note reply writing (`<<note ¶0+>>`, `<<note ¶end+>>`, and
 * optional `<</note>>`). A marker line is sample text when the app's own Markdown view
 * (`markdownBlockRanges`) would draw it inside a code block, and a real marker otherwise (#4392, #4840).
 */

import { markdownBlockRanges } from "../answers/markdown";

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

/** Whether `text`, still being written, may yet turn out to be only an opening marker line. */
export function mayBeOpenMarker(text: string): boolean {
  const start = text.trimStart();
  return start !== "" && !start.includes("\n") && couldBeMarkerTarget(start, OPEN_MARKERS);
}

/** A writing Tool's text without the marker lines a program put around it, as it does in a reply. */
export function withoutMarkerLines(text: string): string {
  return text
    .replace(/^\s*<<note ¶(?:0|end)\+>>[ \t]*(?:\r?\n|$)/, "")
    .replace(/(?:^|\n)[ \t]*<<\/note>>\s*$/, "");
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
  let stretch = "";
  let atLineStart = true;
  let lineBuf = "";

  const resetLine = () => {
    atLineStart = true;
    lineBuf = "";
  };

  const resetBlock = () => {
    atLineStart = true;
    lineBuf = "";
    stretch = "";
  };

  const markerInCode = (line: string): boolean => {
    const offset = line.indexOf("<");
    if (offset < 0) return false;
    const pos = stretch.length + offset;
    const { fenced } = markdownBlockRanges(`${stretch}${line}`);
    return fenced.some((range) => range.start <= pos && pos < range.end);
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
    if (mode === "prose") {
      const place = matchOpenMarker(pending);
      if (place !== null && !markerInCode(pending)) {
        mode = "writing";
        resetBlock();
        return [{ kind: "open", place, rawLine: pending }];
      }
      if (discardIncompleteMarker) {
        resetLine();
        return [];
      }
      stretch += pending;
      atLineStart = false;
      return [{ kind: "prose", text: pending }];
    }
    if (matchCloseMarker(pending) && !markerInCode(pending)) {
      mode = "prose";
      resetBlock();
      return [{ kind: "close", rawLine: pending }];
    }
    if (discardIncompleteMarker) {
      resetLine();
      return [];
    }
    stretch += pending;
    atLineStart = false;
    return [{ kind: "write", text: pending }];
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
          stretch += chunk;
          pushContent(events, chunk);
          if (hasNl) resetLine();
          continue;
        }

        if (hasNl) {
          const rawLine = `${lineBuf}${chunk}`;
          const lineContent = rawLine.slice(0, -1);
          lineBuf = "";
          if (mode === "prose") {
            const place = matchOpenMarker(lineContent);
            if (place !== null && !markerInCode(lineContent)) {
              mode = "writing";
              resetBlock();
              events.push({ kind: "open", place, rawLine });
              continue;
            }
          } else if (matchCloseMarker(lineContent) && !markerInCode(lineContent)) {
            mode = "prose";
            resetBlock();
            events.push({ kind: "close", rawLine });
            continue;
          }
          stretch += rawLine;
          pushContent(events, rawLine);
          resetLine();
        } else {
          lineBuf += chunk;
          const targets = mode === "prose" ? OPEN_MARKERS : CLOSE_MARKERS;
          if (!couldBeMarkerTarget(lineBuf, targets)) {
            const flush = lineBuf;
            lineBuf = "";
            atLineStart = false;
            stretch += flush;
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
