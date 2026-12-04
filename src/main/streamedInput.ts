/**
 * What a call of IncarnaMind's server is writing, read from its input as Claude Code streams it
 * (`input_json_delta`, JSON cut anywhere): incremental forward parsing of `propose_changes` for
 * live Note streaming (#4046), plus the paragraph/Passage helpers for the line above the input
 * (#3677).
 */

/** Where each Tool that writes text into a Note keeps it in its input. */
const TEXT_FIELD: Readonly<Record<string, string>> = {
  propose_changes: "text",
  create_mind: "markdown",
};

/** The Tools whose input quotes a Passage by its id, one quote after another. */
const QUOTES: ReadonlySet<string> = new Set(["cite"]);

/** Incremental update extracted from newly arrived `propose_changes` JSON bytes. */
export interface StreamedChangeDelta {
  index: number;
  paragraph?: string;
  remove?: boolean;
  textDelta?: string;
}

export interface StreamedWriteDelta {
  mindId: string;
  version?: string;
  changes: StreamedChangeDelta[];
}

type ContainerKind = "root" | "changes" | "change" | "skip-object" | "skip-array";
type Phase = "key-or-end" | "colon" | "value" | "comma-or-end" | "value-or-end";
type StringTarget = "key" | "mindId" | "version" | "paragraph" | "text" | "skip";

interface ChangeEntry {
  index: number;
  paragraph: string;
  paragraphDone: boolean;
  announced: boolean;
  remove: boolean;
  removeSent: boolean;
  bufferedText: string;
}

interface StackFrame {
  kind: ContainerKind;
  phase: Phase;
  key: string;
  entry?: ChangeEntry;
}

const ESCAPE_MAP: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

const isWhitespace = (code: number): boolean =>
  code === 32 || code === 9 || code === 10 || code === 13;

const isHexDigit = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);

const isLiteralChar = (code: number): boolean =>
  !isWhitespace(code) && code !== 44 /* , */ && code !== 125 /* } */ && code !== 93 /* ] */;

const MAX_TRACKED_LINE = 512;

/**
 * Forward-scanning incremental JSON parser for `propose_changes` tool input (#4046).
 * Reads each newly arrived chunk strictly once from where the previous chunk stopped,
 * retaining no raw JSON buffer and flushing decoded text deltas immediately once `mindId`
 * and `paragraph` are known.
 */
export class StreamedWriteParser {
  private readonly stack: StackFrame[] = [];
  private inString = false;
  private stringTarget: StringTarget = "skip";
  private stringMode: "normal" | "escape" | "unicode" = "normal";
  private unicodeBuf = "";
  private pendingSurrogate = "";
  private stringBuf = "";

  private inLiteral = false;
  private literalTarget: "remove" | "skip" = "skip";
  private literalBuf = "";

  private mindId = "";
  private mindIdDone = false;
  private version = "";
  private versionDone = false;
  private versionEmitted = false;
  private nextChangeIndex = 0;

  private readonly pendingEntries: ChangeEntry[] = [];
  private batchChanges = new Map<number, StreamedChangeDelta>();
  private batchHasData = false;

  private currentLine = "";
  private prevNonEmptyLine = "";
  private textEntryIndex = -1;

  /** Feeds the next raw JSON fragment and returns only newly ready `propose_changes` updates. */
  feed(chunk: string): StreamedWriteDelta | null {
    if (chunk === "") return null;
    this.batchChanges = new Map();
    this.batchHasData = false;

    const len = chunk.length;
    let i = 0;
    while (i < len) {
      if (this.inString) {
        if (this.stringMode === "normal" && this.pendingSurrogate === "") {
          const start = i;
          while (i < len) {
            const code = chunk.charCodeAt(i);
            if (code === 34 /* " */ || code === 92 /* \ */ || (code >= 0xd800 && code <= 0xdbff)) {
              break;
            }
            i += 1;
          }
          if (i > start) {
            this.appendStringPiece(chunk.slice(start, i));
            if (i >= len) break;
          }
        }
        const ch = chunk[i] as string;
        const code = chunk.charCodeAt(i);
        i += 1;

        if (this.stringMode === "unicode") {
          if (isHexDigit(code)) {
            this.unicodeBuf += ch;
            if (this.unicodeBuf.length === 4) {
              const decoded = String.fromCharCode(Number.parseInt(this.unicodeBuf, 16));
              this.unicodeBuf = "";
              this.stringMode = "normal";
              this.appendDecodedChar(decoded);
            }
          } else {
            this.unicodeBuf = "";
            this.stringMode = "normal";
            // Re-handle unexpected char outside unicode escape.
            i -= 1;
          }
          continue;
        }
        if (this.stringMode === "escape") {
          if (ch === "u") {
            this.stringMode = "unicode";
            this.unicodeBuf = "";
          } else {
            this.stringMode = "normal";
            this.appendDecodedChar(ESCAPE_MAP[ch] ?? ch);
          }
          continue;
        }
        if (code === 92 /* \ */) {
          this.stringMode = "escape";
          continue;
        }
        if (code === 34 /* " */) {
          this.finishString();
          continue;
        }
        this.appendDecodedChar(ch);
        continue;
      }

      if (this.inLiteral) {
        const code = chunk.charCodeAt(i);
        if (isLiteralChar(code)) {
          if (this.literalTarget === "remove" && this.literalBuf.length < 8) {
            this.literalBuf += chunk[i] as string;
          }
          i += 1;
          continue;
        }
        this.finishLiteral();
        // Do not advance i: re-process the delimiter character.
        continue;
      }

      const code = chunk.charCodeAt(i);
      if (isWhitespace(code)) {
        i += 1;
        continue;
      }
      i += 1;
      this.consumeToken(code);
    }

    if (!this.mindIdDone || !this.batchHasData) return null;
    const changes = [...this.batchChanges.values()].sort((a, b) => a.index - b.index);
    const out: StreamedWriteDelta = {
      mindId: this.mindId,
      ...(this.versionDone && !this.versionEmitted ? { version: this.version } : {}),
      changes,
    };
    if (this.versionDone) this.versionEmitted = true;
    return out;
  }

  /** Minimal input summary (`{ mindId }`) once `mindId` has been parsed; null before then. */
  summaryInput(): Record<string, unknown> | null {
    return this.mindIdDone ? { mindId: this.mindId } : null;
  }

  /** Last meaningful line of text streamed so far, matching `writingNow`'s 12-char threshold. */
  writingLine(): string | null {
    const trimmed = this.currentLine.trim();
    if (trimmed.length >= SAYS_FROM) return trimmed;
    return this.prevNonEmptyLine !== "" ? this.prevNonEmptyLine : null;
  }

  private top(): StackFrame | undefined {
    return this.stack.at(-1);
  }

  private consumeToken(code: number): void {
    const frame = this.top();
    if (!frame) {
      if (code === 123 /* { */) {
        this.stack.push({ kind: "root", phase: "key-or-end", key: "" });
      }
      return;
    }

    if (frame.kind === "changes" || frame.kind === "skip-array") {
      if (code === 93 /* ] */) {
        this.stack.pop();
        this.valueFinished();
        return;
      }
      if (frame.phase === "comma-or-end") {
        if (code === 44 /* , */) frame.phase = "value-or-end";
        return;
      }
      this.startValue(code, frame);
      return;
    }

    if (code === 125 /* } */) {
      const popped = this.stack.pop();
      if (popped?.kind === "change" && popped.entry) {
        this.flushEntryIfReady(popped.entry);
      }
      this.valueFinished();
      return;
    }

    if (frame.phase === "key-or-end") {
      if (code === 34 /* " */) {
        this.beginString("key");
      }
      return;
    }
    if (frame.phase === "colon") {
      if (code === 58 /* : */) frame.phase = "value";
      return;
    }
    if (frame.phase === "comma-or-end") {
      if (code === 44 /* , */) frame.phase = "key-or-end";
      return;
    }
    this.startValue(code, frame);
  }

  private startValue(code: number, parent: StackFrame): void {
    if (code === 123 /* { */) {
      if (parent.kind === "changes") {
        const entry: ChangeEntry = {
          index: this.nextChangeIndex++,
          paragraph: "",
          paragraphDone: false,
          announced: false,
          remove: false,
          removeSent: false,
          bufferedText: "",
        };
        this.pendingEntries.push(entry);
        this.stack.push({ kind: "change", phase: "key-or-end", key: "", entry });
      } else {
        this.stack.push({ kind: "skip-object", phase: "key-or-end", key: "" });
      }
      return;
    }
    if (code === 91 /* [ */) {
      if (parent.kind === "root" && parent.key === "changes") {
        this.stack.push({ kind: "changes", phase: "value-or-end", key: "" });
      } else {
        this.stack.push({ kind: "skip-array", phase: "value-or-end", key: "" });
      }
      return;
    }
    if (code === 34 /* " */) {
      let target: StringTarget = "skip";
      if (parent.kind === "root") {
        if (parent.key === "mindId") target = "mindId";
        else if (parent.key === "version") target = "version";
      } else if (parent.kind === "change") {
        if (parent.key === "paragraph") target = "paragraph";
        else if (parent.key === "text") target = "text";
      }
      this.beginString(target);
      return;
    }
    this.inLiteral = true;
    this.literalTarget = parent.kind === "change" && parent.key === "remove" ? "remove" : "skip";
    this.literalBuf = this.literalTarget === "remove" ? String.fromCharCode(code) : "";
  }

  private beginString(target: StringTarget): void {
    this.inString = true;
    this.stringTarget = target;
    this.stringMode = "normal";
    this.unicodeBuf = "";
    this.pendingSurrogate = "";
    this.stringBuf = "";
  }

  private appendDecodedChar(ch: string): void {
    const code = ch.charCodeAt(0);
    if (this.pendingSurrogate !== "") {
      if (code >= 0xdc00 && code <= 0xdfff) {
        const pair = this.pendingSurrogate + ch;
        this.pendingSurrogate = "";
        this.appendStringPiece(pair);
        return;
      }
      const lone = this.pendingSurrogate;
      this.pendingSurrogate = "";
      this.appendStringPiece(lone);
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      this.pendingSurrogate = ch;
      return;
    }
    this.appendStringPiece(ch);
  }

  private appendStringPiece(piece: string): void {
    if (piece === "") return;
    switch (this.stringTarget) {
      case "key":
      case "mindId":
      case "version":
      case "paragraph":
        this.stringBuf += piece;
        return;
      case "text": {
        const entry = this.top()?.entry;
        if (!entry) return;
        this.trackLine(entry.index, piece);
        if (this.mindIdDone && entry.paragraphDone) {
          this.flushEntryIfReady(entry);
          this.recordDelta(entry.index, { textDelta: piece });
        } else {
          entry.bufferedText += piece;
        }
        return;
      }
      case "skip":
        return;
    }
  }

  private trackLine(entryIndex: number, piece: string): void {
    if (entryIndex !== this.textEntryIndex) {
      this.textEntryIndex = entryIndex;
      this.currentLine = "";
      this.prevNonEmptyLine = "";
    }
    let start = 0;
    for (;;) {
      const nl = piece.indexOf("\n", start);
      if (nl === -1) {
        if (this.currentLine.length < MAX_TRACKED_LINE) {
          this.currentLine += piece.slice(
            start,
            start + (MAX_TRACKED_LINE - this.currentLine.length),
          );
        }
        break;
      }
      const segment = this.currentLine + piece.slice(start, nl);
      const trimmed = segment.trim();
      if (trimmed !== "") this.prevNonEmptyLine = trimmed.slice(0, MAX_TRACKED_LINE);
      this.currentLine = "";
      start = nl + 1;
    }
  }

  private finishString(): void {
    if (this.pendingSurrogate !== "") {
      const lone = this.pendingSurrogate;
      this.pendingSurrogate = "";
      this.appendStringPiece(lone);
    }
    const target = this.stringTarget;
    const value = this.stringBuf;
    this.inString = false;
    this.stringTarget = "skip";
    this.stringMode = "normal";
    this.unicodeBuf = "";
    this.stringBuf = "";

    const frame = this.top();
    if (!frame) return;
    if (target === "key") {
      frame.key = value;
      frame.phase = "colon";
      return;
    }
    if (target === "mindId") {
      this.mindId = value;
      this.mindIdDone = value !== "";
      if (this.mindIdDone) {
        this.flushAllPending();
      }
    } else if (target === "version") {
      this.version = value;
      this.versionDone = value !== "";
      if (this.versionDone && this.mindIdDone && !this.versionEmitted) {
        this.batchHasData = true;
      }
    } else if (target === "paragraph" && frame.entry) {
      frame.entry.paragraph = value;
      frame.entry.paragraphDone = true;
      this.flushEntryIfReady(frame.entry);
    }
    this.valueFinished();
  }

  private finishLiteral(): void {
    const target = this.literalTarget;
    const value = this.literalBuf;
    this.inLiteral = false;
    this.literalTarget = "skip";
    this.literalBuf = "";

    const frame = this.top();
    if (target === "remove" && frame?.entry && value === "true") {
      frame.entry.remove = true;
      this.flushEntryIfReady(frame.entry);
    }
    this.valueFinished();
  }

  private valueFinished(): void {
    const frame = this.top();
    if (!frame) return;
    frame.phase = "comma-or-end";
  }

  private flushAllPending(): void {
    for (const entry of this.pendingEntries) {
      this.flushEntryIfReady(entry);
    }
  }

  private flushEntryIfReady(entry: ChangeEntry): void {
    if (!this.mindIdDone || !entry.paragraphDone) return;
    if (!entry.announced) {
      entry.announced = true;
      this.recordDelta(entry.index, {
        paragraph: entry.paragraph,
        ...(entry.remove ? { remove: true } : {}),
      });
      if (entry.remove) entry.removeSent = true;
    } else if (entry.remove && !entry.removeSent) {
      entry.removeSent = true;
      this.recordDelta(entry.index, { remove: true });
    }
    if (entry.bufferedText !== "") {
      const text = entry.bufferedText;
      entry.bufferedText = "";
      this.recordDelta(entry.index, { textDelta: text });
    }
  }

  private recordDelta(index: number, patch: Omit<StreamedChangeDelta, "index">): void {
    const existing = this.batchChanges.get(index);
    if (!existing) {
      this.batchChanges.set(index, { index, ...patch });
    } else {
      if (patch.paragraph !== undefined) existing.paragraph = patch.paragraph;
      if (patch.remove !== undefined) existing.remove = patch.remove;
      if (patch.textDelta !== undefined) {
        existing.textDelta = (existing.textDelta ?? "") + patch.textDelta;
      }
    }
    this.batchHasData = true;
  }
}

/** The text of a JSON string from just after its opening quote, as far as it has come. */
function stringSoFar(rest: string): string {
  let out = "";
  for (let at = 0; at < rest.length; at++) {
    const char = rest[at];
    if (char === '"') return out;
    if (char !== "\\") {
      out += char;
      continue;
    }
    const next = rest[at + 1];
    if (next === undefined) return out;
    if (next === "u") {
      const code = rest.slice(at + 2, at + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(code)) return out;
      out += String.fromCharCode(Number.parseInt(code, 16));
      at += 5;
      continue;
    }
    out += { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" }[next] ?? next;
    at += 1;
  }
  return out;
}

/** The value, as far as it has come, of the last `field` the JSON so far has begun; null for none. */
function lastStringField(json: string, field: string): string | null {
  // A key is a quote, its name and a closing quote: inside a string value the quotes are escaped.
  const keys = [...json.matchAll(new RegExp(`"${field}"\\s*:\\s*"`, "g"))];
  const last = keys.at(-1);
  if (!last) return null;
  return stringSoFar(json.slice(last.index + last[0].length));
}

/** Fewer characters than this of a paragraph or sentence just begun say nothing yet ("On"). */
const SAYS_FROM = 12;

/**
 * The paragraph a call that writes into a Note is writing now, as far as it has come, once it says
 * something; until then the one before it; null for none.
 */
export function writingNow(tool: string, json: string): string | null {
  const field = TEXT_FIELD[tool];
  if (!field) return null;
  const text = lastStringField(json, field);
  if (text === null) return null;
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const last = lines.at(-1);
  if (last === undefined) return null;
  return last.length >= SAYS_FROM ? last : (lines.at(-2) ?? null);
}

/**
 * Words being written, up to where they say something: all of them once the sentence or paragraph
 * being written has a few words, else up to the end of the one before; null for none yet.
 */
export function sayingNow(text: string): string | null {
  const ends = [...text.matchAll(/[.!?]["”’)）」]*\s+|[。！？]["”’)）」]*|\n\s*\n/g)];
  const last = ends.at(-1);
  const end = last ? last.index + last[0].length : 0;
  if (text.length - end >= SAYS_FROM) return text;
  return end > 0 ? text.slice(0, end).trimEnd() : null;
}

/** The Passage of the last quote a call that quotes has named whole so far; null for none. */
export function quotingNow(tool: string, json: string): string | null {
  if (!QUOTES.has(tool)) return null;
  const ids = [...json.matchAll(/"passageId"\s*:\s*"((?:[^"\\]|\\.)*)"/g)];
  const id = ids.at(-1)?.[1];
  return id === undefined ? null : stringSoFar(id);
}
