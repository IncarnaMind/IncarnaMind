import {
  foldString,
  isCombiningMarkCode,
  markCodePointAt,
  segmentEndAt,
} from "../../../shared/findFold";
import type { MatchUnit } from "../../../shared/quoteMatchAt";
import { isSpaceless, normaliseText } from "../../../shared/text";

export interface PageTextItem {
  str: string;
  hasEOL?: boolean;
}

export interface PdfFindSpan {
  item: number;
  start: number;
  end: number;
}

interface PdfBmpInfo {
  space: boolean;
  spaceless: boolean;
  folded: string;
  /** True when NFKC introduces whitespace inside a non-whitespace character (e.g. U+00A8). */
  complex: boolean;
}

export interface PreparedPage {
  itemStarts: Int32Array;
  itemEnds: Int32Array;
  /** Non-null when the page has no line-end dashes and can be searched with `indexOf`. */
  folded: string | null;
  starts: Int32Array | null;
  ends: Int32Array | null;
  /** Non-null when the page has line-end dashes or complex spacing requiring `matchAt`. */
  units: readonly MatchUnit[] | null;
  unitChars: string;
}

const WHITESPACE = /\s/u;

let pdfBmpTable: (PdfBmpInfo | undefined)[] | null = null;

function bmpInfoOf(code: number): PdfBmpInfo {
  if (!pdfBmpTable) pdfBmpTable = new Array<PdfBmpInfo | undefined>(65_536);
  const cached = pdfBmpTable[code];
  if (cached) return cached;
  const ch = String.fromCharCode(code);
  let info: PdfBmpInfo;
  if (WHITESPACE.test(ch)) {
    info = { space: true, spaceless: false, folded: "", complex: false };
  } else if (WHITESPACE.test(ch.normalize("NFKC"))) {
    info = { space: false, spaceless: false, folded: "", complex: true };
  } else {
    const norm = normaliseText(ch);
    info = {
      space: false,
      spaceless: isSpaceless(ch),
      folded: norm === "" ? "" : foldString(norm),
      complex: false,
    };
  }
  pdfBmpTable[code] = info;
  return info;
}

export function prepareSimplePage(
  raw: string,
  itemStarts: Int32Array,
  itemEnds: Int32Array,
): PreparedPage | null {
  const len = raw.length;
  let starts = new Int32Array(len);
  let ends = new Int32Array(len);
  let outLen = 0;
  const parts: string[] = [];
  let sameStart = 0;
  let hasContent = false;
  let lastSpaceless = false;
  let wsStart = -1;
  let wsEnd = -1;

  const ensureCapacity = (extra: number) => {
    if (outLen + extra <= starts.length) return;
    const nextCap = Math.max(starts.length * 2, outLen + extra);
    const nextStarts = new Int32Array(nextCap);
    const nextEnds = new Int32Array(nextCap);
    nextStarts.set(starts);
    nextEnds.set(ends);
    starts = nextStarts;
    ends = nextEnds;
  };

  const flushSpace = (nextSpaceless: boolean, beforeIndex: number) => {
    if (wsStart < 0) return;
    if (hasContent && !lastSpaceless && !nextSpaceless) {
      if (
        !(
          wsEnd === beforeIndex &&
          wsEnd - wsStart === 1 &&
          raw.charCodeAt(wsStart) === 32 &&
          sameStart <= wsStart
        )
      ) {
        if (wsStart > sameStart) parts.push(raw.slice(sameStart, wsStart));
        parts.push(" ");
        sameStart = beforeIndex;
      }
      ensureCapacity(1);
      starts[outLen] = wsStart;
      ends[outLen] = wsEnd;
      outLen++;
    } else {
      if (wsStart > sameStart) parts.push(raw.slice(sameStart, wsStart));
      sameStart = beforeIndex;
    }
    wsStart = -1;
  };

  const skipAt = (at: number, next: number) => {
    if (wsStart < 0) {
      if (at > sameStart) parts.push(raw.slice(sameStart, at));
      sameStart = next;
    }
  };

  const emit = (
    out: string,
    rawStart: number,
    rawEnd: number,
    unchanged: boolean,
    spaceless: boolean,
  ) => {
    flushSpace(spaceless, rawStart);
    ensureCapacity(out.length);
    for (let k = 0; k < out.length; k++) {
      starts[outLen] = rawStart;
      ends[outLen] = rawEnd;
      outLen++;
    }
    if (!unchanged) {
      if (rawStart > sameStart) parts.push(raw.slice(sameStart, rawStart));
      parts.push(out);
      sameStart = rawEnd;
    }
    hasContent = true;
    lastSpaceless = spaceless;
  };

  for (let i = 0; i < len; ) {
    const code = raw.charCodeAt(i);
    if (code < 0x80 && (i + 1 === len || raw.charCodeAt(i + 1) < 0x0300)) {
      if (code === 32 || (code >= 9 && code <= 13)) {
        if (wsStart < 0) wsStart = i;
        wsEnd = i + 1;
      } else if (code === 0) {
        skipAt(i, i + 1);
      } else if (code >= 65 && code <= 90) {
        emit(String.fromCharCode(code + 32), i, i + 1, false, false);
      } else if (code === 96) {
        emit("'", i, i + 1, false, false);
      } else {
        flushSpace(false, i);
        ensureCapacity(1);
        starts[outLen] = i;
        ends[outLen] = i + 1;
        outLen++;
        hasContent = true;
        lastSpaceless = false;
      }
      i++;
      continue;
    }
    if (
      code >= 0x80 &&
      (code < 0xd800 || code > 0xdfff) &&
      !isCombiningMarkCode(code) &&
      (i + 1 === len || !markCodePointAt(raw, i + 1).mark)
    ) {
      const info = bmpInfoOf(code);
      if (info.complex) return null;
      if (info.space) {
        if (wsStart < 0) wsStart = i;
        wsEnd = i + 1;
      } else if (info.folded === "") {
        skipAt(i, i + 1);
      } else {
        const unchanged = info.folded.length === 1 && info.folded.charCodeAt(0) === code;
        emit(info.folded, i, i + 1, unchanged, info.spaceless);
      }
      i++;
      continue;
    }
    const end = segmentEndAt(raw, i);
    const seg = raw.slice(i, end);
    if (WHITESPACE.test(seg)) {
      if (wsStart < 0) wsStart = i;
      wsEnd = end;
    } else {
      if (WHITESPACE.test(seg.normalize("NFKC"))) return null;
      const norm = normaliseText(seg);
      const out = norm === "" ? "" : foldString(norm);
      if (out === "") skipAt(i, end);
      else emit(out, i, end, out === seg, isSpaceless(seg));
    }
    i = end;
  }

  const tailStop = wsStart >= 0 ? wsStart : len;
  if (tailStop > sameStart) parts.push(raw.slice(sameStart, tailStop));
  const folded = parts.length === 1 ? (parts[0] as string) : parts.join("");
  return {
    itemStarts,
    itemEnds,
    folded,
    starts: starts.subarray(0, outLen),
    ends: ends.subarray(0, outLen),
    units: null,
    unitChars: "",
  };
}
