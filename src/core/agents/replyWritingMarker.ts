/**
 * Streaming line-marker parser for Note reply writing (`<<note ¶0+>>`, `<<note ¶end+>>`, and
 * optional `<</note>>`), with CommonMark code-fence tracking (#4392).
 */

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

const FENCE_OPEN = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/;
const FENCE_TRACK_LIMIT = 128;

interface Fence {
  readonly char: "`" | "~";
  readonly len: number;
}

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

function updateFence(current: Fence | null, line: string): Fence | null {
  const clean = line.replace(/\r$/, "");
  if (current === null) {
    const match = FENCE_OPEN.exec(clean);
    if (!match) return null;
    const marks = match[1] ?? "";
    const info = match[2] ?? "";
    const char = marks[0] as "`" | "~";
    if (char === "`" && info.includes("`")) return null;
    return { char, len: marks.length };
  }
  const match = FENCE_CLOSE.exec(clean);
  if (match && match[1]?.[0] === current.char && match[1].length >= current.len) {
    return null;
  }
  return current;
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
  let fence: Fence | null = null;
  let atLineStart = true;
  let lineBuf = "";
  let fenceLine: string | null = "";
  let fenceLineHasBacktick = false;

  const resetLineTrack = () => {
    atLineStart = true;
    lineBuf = "";
    fenceLine = "";
    fenceLineHasBacktick = false;
  };

  const appendFenceTrack = (text: string) => {
    if (fenceLine === null || text === "") return;
    if (fenceLine.length < FENCE_TRACK_LIMIT) {
      fenceLine += text;
      if (/^[ ]{4}/.test(fenceLine)) {
        fenceLine = null;
        return;
      }
      const afterLead = fenceLine.replace(/^[ ]{0,3}/, "");
      if (afterLead.length > 0 && afterLead[0] !== "`" && afterLead[0] !== "~") {
        fenceLine = null;
      }
      return;
    }
    if (text.includes("`")) fenceLineHasBacktick = true;
    if (fence !== null && /\S/.test(text)) fenceLine = null;
  };

  const finishLineFence = () => {
    if (fenceLine !== null) {
      const fullLine = fenceLineHasBacktick ? `${fenceLine}\`` : fenceLine;
      fence = updateFence(fence, fullLine);
    }
    resetLineTrack();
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
    if (fence === null && mode === "prose") {
      const place = matchOpenMarker(pending);
      if (place !== null) {
        mode = "writing";
        fence = null;
        resetLineTrack();
        return [{ kind: "open", place, rawLine: pending }];
      }
      resetLineTrack();
      return discardIncompleteMarker ? [] : [{ kind: "prose", text: pending }];
    }
    if (fence === null && mode === "writing") {
      if (matchCloseMarker(pending)) {
        mode = "prose";
        fence = null;
        resetLineTrack();
        return [{ kind: "close", rawLine: pending }];
      }
      resetLineTrack();
      return discardIncompleteMarker ? [] : [{ kind: "write", text: pending }];
    }
    resetLineTrack();
    return [];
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
          appendFenceTrack(hasNl ? chunk.slice(0, -1) : chunk);
          pushContent(events, chunk);
          if (hasNl) finishLineFence();
          continue;
        }

        if (fence !== null) {
          appendFenceTrack(hasNl ? chunk.slice(0, -1) : chunk);
          pushContent(events, chunk);
          if (hasNl) finishLineFence();
          else atLineStart = false;
          continue;
        }

        if (hasNl) {
          const rawLine = `${lineBuf}${chunk}`;
          const lineContent = rawLine.slice(0, -1);
          lineBuf = "";
          if (mode === "prose") {
            const place = matchOpenMarker(lineContent);
            if (place !== null) {
              mode = "writing";
              fence = null;
              resetLineTrack();
              events.push({ kind: "open", place, rawLine });
              continue;
            }
          } else if (matchCloseMarker(lineContent)) {
            mode = "prose";
            fence = null;
            resetLineTrack();
            events.push({ kind: "close", rawLine });
            continue;
          }
          appendFenceTrack(lineContent);
          pushContent(events, rawLine);
          finishLineFence();
        } else {
          lineBuf += chunk;
          const targets = mode === "prose" ? OPEN_MARKERS : CLOSE_MARKERS;
          if (!couldBeMarkerTarget(lineBuf, targets)) {
            const flush = lineBuf;
            lineBuf = "";
            atLineStart = false;
            appendFenceTrack(flush);
            pushContent(events, flush);
          }
        }
      }
      return events;
    },
    flush: flushPending,
    onPartBoundary(): MarkerEvent[] {
      const events = flushPending(false);
      fence = null;
      resetLineTrack();
      return events;
    },
    endWriting(discardIncompleteMarker = false): MarkerEvent[] {
      if (mode !== "writing") return [];
      const events = flushPending(discardIncompleteMarker);
      mode = "prose";
      fence = null;
      resetLineTrack();
      return events;
    },
  };
}
