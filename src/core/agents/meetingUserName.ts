/**
 * Replaces the meeting-notes User placeholder (`USER_TOKEN`) with the name in Settings › General
 * on this computer for own-AI meeting-notes requests (#4864): both streaming (holding partial
 * braces so no half-placeholder is ever drawn) and whole-string, while keeping inline code and
 * fenced code blocks untouched and escaping Markdown-special characters in the name.
 */
import { gapBetweenName, isUserToken, isUserTokenPrefix } from "../meetings/userName";
import type { NoteRequestPurpose } from "./noteAskPurpose";
import { isMeetingNotesPurpose } from "./noteAskPurpose";
import type { OwnAiLiveMeeting } from "./noteRequestPrompt";
import type { AskedChange } from "./noteWritePlace";

const OPEN_BRACE = /[{｛]/;

/** Trims a configured author name, returning null when unset or blank. */
export function cleanMeetingUserName(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/** Whether a request asks for meeting notes from a stopped recorded meeting (not a voice memo). */
export function meetingUserNameFor(
  purpose: NoteRequestPurpose | undefined,
  meeting: Pick<OwnAiLiveMeeting, "stopped" | "kind"> | null | undefined,
  authorName: string | null | undefined,
): string | null {
  if (!isMeetingNotesPurpose(purpose)) return null;
  if (!meeting?.stopped || meeting.kind === "memo") return null;
  return cleanMeetingUserName(authorName);
}

/** Escapes characters that Markdown parses as formatting, links, code, tables, math or headings. */
export const escapeMarkdownName = (name: string): string =>
  name.replace(/[\\*_~`[\]$|<>#]/g, "\\$&");

export interface MeetingUserNameStream {
  push(chunk: string): string;
  flush(): string;
}

/**
 * Streaming Markdown-aware replacer for `name` (#4864): holds partial placeholder prefixes across
 * chunks, preserves inline code spans and fenced code blocks verbatim, and matches
 * `replaceMeetingUserNameInMarkdown` identically across any chunk boundary.
 */
export function createMeetingUserNameStream(name: string): MeetingUserNameStream {
  const escaped = escapeMarkdownName(name);
  let mode: "normal" | "fence-info" | "fence-body" | "inline-code" = "normal";
  let atLineStart = true;
  let lineIndent = 0;
  let escapeNext = false;
  let pendingToken = "";
  let pendingTicks = "";
  let pendingTicksAtLineStart = false;
  let lastLogicalChar = "";
  let pendingRightGap = false;
  let fenceChar = "";
  let fenceLen = 0;
  let closeIndent = 0;
  let closeCount = 0;
  let closeTrail = false;
  let closeValid = true;
  let inlineCodeLen = 0;
  let inlineCodeTicks = 0;
  let inlineCodeSawNewline = false;

  const out: string[] = [];

  const emitRaw = (text: string) => {
    if (text === "") return;
    if (pendingRightGap) {
      out.push(gapBetweenName(name, text));
      pendingRightGap = false;
    }
    out.push(text);
    lastLogicalChar = text.at(-1) ?? lastLogicalChar;
  };

  const emitName = () => {
    pendingRightGap = false;
    out.push(`${gapBetweenName(lastLogicalChar, name)}${escaped}`);
    lastLogicalChar = name.at(-1) ?? lastLogicalChar;
    pendingRightGap = true;
    atLineStart = false;
  };

  const resetCloseFence = () => {
    closeIndent = 0;
    closeCount = 0;
    closeTrail = false;
    closeValid = true;
  };

  const finalizeTicks = () => {
    if (pendingTicks === "") return;
    const ticks = pendingTicks;
    const lineStart = pendingTicksAtLineStart;
    pendingTicks = "";
    pendingTicksAtLineStart = false;
    emitRaw(ticks);
    atLineStart = false;
    if (lineStart && ticks.length >= 3) {
      fenceChar = ticks[0] ?? "`";
      fenceLen = ticks.length;
      mode = "fence-info";
    } else if (ticks[0] === "`") {
      mode = "inline-code";
      inlineCodeLen = ticks.length;
      inlineCodeTicks = 0;
      inlineCodeSawNewline = false;
    }
  };

  const flushToken = () => {
    if (pendingToken === "") return;
    const tok = pendingToken;
    pendingToken = "";
    if (isUserToken(tok)) emitName();
    else {
      emitRaw(tok);
      atLineStart = false;
    }
  };

  const advanceLineState = (ch: string) => {
    if (ch === "\n") {
      atLineStart = true;
      lineIndent = 0;
    } else if (atLineStart && ch === " " && lineIndent < 3) {
      lineIndent += 1;
    } else if (ch !== "\r") {
      atLineStart = false;
    }
  };

  const processNormal = (ch: string) => {
    if (pendingTicks !== "") {
      if (ch === pendingTicks[0]) {
        pendingTicks += ch;
        return;
      }
      finalizeTicks();
      processChar(ch);
      return;
    }
    if (pendingToken !== "") {
      const next = pendingToken + ch;
      if (isUserTokenPrefix(next)) {
        pendingToken = next;
        return;
      }
      if (isUserToken(pendingToken)) {
        pendingToken = "";
        emitName();
        processNormal(ch);
        return;
      }
      const rest = pendingToken.slice(1);
      const nextOpen = rest.search(OPEN_BRACE);
      if (nextOpen >= 0) {
        emitRaw(pendingToken.slice(0, nextOpen + 1));
        atLineStart = false;
        pendingToken = rest.slice(nextOpen);
        processNormal(ch);
        return;
      }
      emitRaw(pendingToken);
      atLineStart = false;
      pendingToken = "";
    }
    if (escapeNext) {
      escapeNext = false;
      emitRaw(ch);
      advanceLineState(ch);
      return;
    }
    if (ch === "\\") {
      escapeNext = true;
      emitRaw(ch);
      atLineStart = false;
      return;
    }
    if (ch === "`" || (ch === "~" && atLineStart)) {
      pendingTicks = ch;
      pendingTicksAtLineStart = atLineStart;
      return;
    }
    if (OPEN_BRACE.test(ch)) {
      pendingToken = ch;
      atLineStart = false;
      return;
    }
    emitRaw(ch);
    advanceLineState(ch);
  };

  const processChar = (ch: string) => {
    if (mode === "normal") {
      processNormal(ch);
      return;
    }
    if (mode === "fence-info") {
      emitRaw(ch);
      if (fenceChar === "`" && ch === "`") {
        // Backtick on the info line means inline code, not a fenced block.
        mode = "inline-code";
        inlineCodeLen = fenceLen;
        inlineCodeTicks = 1;
        inlineCodeSawNewline = false;
      } else if (ch === "\n") {
        mode = "fence-body";
        resetCloseFence();
      }
      return;
    }
    if (mode === "fence-body") {
      emitRaw(ch);
      if (ch === "\n") {
        if (closeValid && closeCount >= fenceLen) {
          mode = "normal";
          atLineStart = true;
          lineIndent = 0;
        } else {
          resetCloseFence();
        }
      } else if (ch !== "\r" && closeValid) {
        if (closeCount === 0 && ch === " " && closeIndent < 3) closeIndent += 1;
        else if (!closeTrail && ch === fenceChar) closeCount += 1;
        else if (closeCount >= fenceLen && (ch === " " || ch === "\t")) closeTrail = true;
        else closeValid = false;
      }
      return;
    }
    if (ch === "`") {
      inlineCodeTicks += 1;
      inlineCodeSawNewline = false;
      emitRaw(ch);
      return;
    }
    if (inlineCodeTicks === inlineCodeLen) {
      mode = "normal";
      inlineCodeTicks = 0;
      processNormal(ch);
      return;
    }
    inlineCodeTicks = 0;
    if (ch === "\n") {
      if (inlineCodeSawNewline) {
        mode = "normal";
        emitRaw(ch);
        atLineStart = true;
        lineIndent = 0;
        return;
      }
      inlineCodeSawNewline = true;
    } else if (ch !== "\r") {
      inlineCodeSawNewline = false;
    }
    emitRaw(ch);
  };

  return {
    push(chunk: string): string {
      if (chunk === "") return "";
      out.length = 0;
      for (const ch of chunk) processChar(ch);
      return out.join("");
    },
    flush(): string {
      out.length = 0;
      if (pendingTicks !== "") {
        emitRaw(pendingTicks);
        pendingTicks = "";
        pendingTicksAtLineStart = false;
      }
      flushToken();
      return out.join("");
    },
  };
}

/** Replaces every User placeholder in Markdown `text` with `name`, leaving code untouched (#4864). */
export function replaceMeetingUserNameInMarkdown(text: string, name: string): string {
  const stream = createMeetingUserNameStream(name);
  return stream.push(text) + stream.flush();
}

/** Replaces User placeholders in each non-remove `propose_changes` entry (#4864). */
export function replaceChangesUserName(
  changes: readonly AskedChange[],
  name: string,
): AskedChange[] {
  return changes.map((change) =>
    change.kind === "remove"
      ? change
      : { ...change, text: replaceMeetingUserNameInMarkdown(change.text, name) },
  );
}
