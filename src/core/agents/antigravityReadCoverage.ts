import type { RunCallReadPart, RunReadTracker } from "./readCoverage";

export type AntigravityReadHeader =
  | {
      readonly kind: "lines";
      readonly startLine: number;
      readonly endLine: number;
      readonly totalLines: number;
    }
  | {
      readonly kind: "bytes";
      readonly startLine: number;
      readonly endLine: number;
      readonly totalLines: number;
      readonly byteStart: number;
      readonly byteEnd: number;
      readonly rangeBytes: number;
    };

export type AntigravityReadUnit = "bytes" | "lf-bytes" | "lines";

export type AntigravityResolvedRead =
  | { readonly kind: "whole" }
  | { readonly kind: "part"; readonly part: RunCallReadPart; readonly unit: AntigravityReadUnit }
  | { readonly kind: "unknown" };

export interface LaidOutLineBytes {
  readonly offsets: readonly number[];
  /** Number of trailing line-ending bytes (`0`, `1` for `\n`, or `2` for `\r\n`) on each 1-based line. */
  readonly eolBytes: readonly number[];
}

export interface AntigravityDocLayout {
  readonly raw: LaidOutLineBytes;
  readonly lf: LaidOutLineBytes | null;
}

const LINES_HEADER = /^Showing lines (\d+)-(\d+) of (\d+)$/;
const BYTES_HEADER =
  /^Partial read \(lines (\d+)-(\d+) of (\d+)\)\. Showing bytes (\d+)-(\d+) of (\d+) in this line range(?:$|[,.\s].*)/;

function nonNegativeInt(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Parses the first line of an Antigravity `read_file` tool output (#4883).
 * Returns null for missing, malformed, or unrecognised headers so callers fail closed to `"unknown"`.
 */
export function parseAntigravityReadHeader(
  output: string | undefined,
): AntigravityReadHeader | null {
  if (output === undefined || output === "") return null;
  const nl = output.indexOf("\n");
  const firstLine = (nl === -1 ? output : output.slice(0, nl)).replace(/\r$/, "");

  const linesMatch = LINES_HEADER.exec(firstLine);
  if (linesMatch) {
    const startLine = nonNegativeInt(linesMatch[1]);
    const endLine = nonNegativeInt(linesMatch[2]);
    const totalLines = nonNegativeInt(linesMatch[3]);
    if (
      startLine === null ||
      endLine === null ||
      totalLines === null ||
      totalLines < 1 ||
      startLine < 1 ||
      endLine < startLine ||
      endLine > totalLines
    ) {
      return null;
    }
    return { kind: "lines", startLine, endLine, totalLines };
  }

  const bytesMatch = BYTES_HEADER.exec(firstLine);
  if (bytesMatch) {
    const startLine = nonNegativeInt(bytesMatch[1]);
    const endLine = nonNegativeInt(bytesMatch[2]);
    const totalLines = nonNegativeInt(bytesMatch[3]);
    const byteStart = nonNegativeInt(bytesMatch[4]);
    const byteEnd = nonNegativeInt(bytesMatch[5]);
    const rangeBytes = nonNegativeInt(bytesMatch[6]);
    if (
      startLine === null ||
      endLine === null ||
      totalLines === null ||
      byteStart === null ||
      byteEnd === null ||
      rangeBytes === null ||
      totalLines < 1 ||
      startLine < 1 ||
      endLine < startLine ||
      endLine > totalLines ||
      rangeBytes < 1 ||
      byteEnd < byteStart ||
      byteEnd > rangeBytes
    ) {
      return null;
    }
    return { kind: "bytes", startLine, endLine, totalLines, byteStart, byteEnd, rangeBytes };
  }

  return null;
}

/**
 * Computes UTF-8 byte offsets of each 1-based line in `text`: `offsets[i - 1]` starts line `i`,
 * `offsets[i]` ends it (including its line ending), and a trailing `\n` terminates the last line
 * rather than adding an empty extra line.
 */
export function lineByteOffsets(text: string): LaidOutLineBytes {
  const offsets: number[] = [0];
  const eolBytes: number[] = [];
  if (text === "") return { offsets, eolBytes };
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x0a) {
      bytes += 1;
      offsets.push(bytes);
      eolBytes.push(i > 0 && text.charCodeAt(i - 1) === 0x0d ? 2 : 1);
    } else if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  if (!text.endsWith("\n")) {
    offsets.push(bytes);
    eolBytes.push(0);
  }
  return { offsets, eolBytes };
}

export function antigravityDocLayout(text: string): AntigravityDocLayout {
  return {
    raw: lineByteOffsets(text),
    lf: text.includes("\r\n") ? lineByteOffsets(text.replaceAll("\r\n", "\n")) : null,
  };
}

function resolveBytesInLayout(
  header: Extract<AntigravityReadHeader, { kind: "bytes" }>,
  layout: LaidOutLineBytes,
  unit: "bytes" | "lf-bytes",
): AntigravityResolvedRead | null {
  const lineCount = layout.offsets.length - 1;
  const totalBytes = layout.offsets[lineCount] ?? 0;
  if (lineCount !== header.totalLines || totalBytes < 1) return null;
  const rangeBase = layout.offsets[header.startLine - 1];
  const rangeEnd = layout.offsets[header.endLine];
  if (rangeBase === undefined || rangeEnd === undefined) return null;
  const rangeLen = rangeEnd - rangeBase;
  const eol = layout.eolBytes[header.endLine - 1] ?? 0;
  const matchesRange =
    header.rangeBytes === rangeLen || (eol > 0 && header.rangeBytes === rangeLen - eol);
  if (!matchesRange) return null;
  const start =
    header.byteStart === 0 ? rangeBase : Math.min(rangeBase + header.byteStart, rangeEnd);
  const end =
    header.byteEnd === header.rangeBytes
      ? rangeEnd
      : Math.min(rangeBase + header.byteEnd, rangeEnd);
  return {
    kind: "part",
    unit,
    part: { position: 0, start, end, requiredStart: 0, requiredEnd: totalBytes },
  };
}

/**
 * Turns a parsed Antigravity `read_file` header into whole-file coverage or a `RunCallReadPart`
 * span on the laid-out file (#4883). Never mixes coordinate units on the same Document and fails
 * closed to `"unknown"` when header bounds do not match the laid-out file.
 */
export function resolveAntigravityRead(
  header: AntigravityReadHeader | null,
  layout: AntigravityDocLayout | null | undefined,
  priorUnit: AntigravityReadUnit | undefined,
): AntigravityResolvedRead {
  if (!header) return { kind: "unknown" };
  if (header.kind === "lines" && header.startLine === 1 && header.endLine === header.totalLines) {
    return { kind: "whole" };
  }

  if (layout) {
    if (header.kind === "lines") {
      const unit: "bytes" | "lf-bytes" =
        priorUnit === "lf-bytes" && layout.lf ? "lf-bytes" : "bytes";
      if (priorUnit !== undefined && priorUnit !== unit) return { kind: "unknown" };
      const chosen = unit === "lf-bytes" && layout.lf ? layout.lf : layout.raw;
      const lineCount = chosen.offsets.length - 1;
      const totalBytes = chosen.offsets[lineCount] ?? 0;
      if (lineCount !== header.totalLines || totalBytes < 1) return { kind: "unknown" };
      const start = chosen.offsets[header.startLine - 1];
      const end = chosen.offsets[header.endLine];
      if (start === undefined || end === undefined) return { kind: "unknown" };
      return {
        kind: "part",
        unit,
        part: { position: 0, start, end, requiredStart: 0, requiredEnd: totalBytes },
      };
    }

    if (priorUnit === undefined || priorUnit === "bytes") {
      const rawMatch = resolveBytesInLayout(header, layout.raw, "bytes");
      if (rawMatch) return rawMatch;
    }
    if (layout.lf && (priorUnit === undefined || priorUnit === "lf-bytes")) {
      const lfMatch = resolveBytesInLayout(header, layout.lf, "lf-bytes");
      if (lfMatch) return lfMatch;
    }
    return { kind: "unknown" };
  }

  if (header.kind === "lines") {
    if (priorUnit !== undefined && priorUnit !== "lines") return { kind: "unknown" };
    return {
      kind: "part",
      unit: "lines",
      part: {
        position: 0,
        start: header.startLine - 1,
        end: header.endLine,
        requiredStart: 0,
        requiredEnd: header.totalLines,
      },
    };
  }

  if (header.startLine === 1 && header.endLine === header.totalLines) {
    if (priorUnit !== undefined && priorUnit !== "bytes") return { kind: "unknown" };
    return {
      kind: "part",
      unit: "bytes",
      part: {
        position: 0,
        start: header.byteStart,
        end: header.byteEnd,
        requiredStart: 0,
        requiredEnd: header.rangeBytes,
      },
    };
  }

  return { kind: "unknown" };
}

export interface AntigravityTurnReadCache {
  readonly units: Map<string, { readonly unit: AntigravityReadUnit; readonly requiredEnd: number }>;
  readonly layouts: Map<string, AntigravityDocLayout | null>;
}

export function createAntigravityTurnReadCache(): AntigravityTurnReadCache {
  return { units: new Map(), layouts: new Map() };
}

/**
 * Records a completed Antigravity `read_file` step on a mirrored Document into `tracker` (#4883).
 * Returns false when the output header is missing, unrecognised, or inconsistent with the laid-out
 * file, signalling the caller to mark turn reading coverage `"unknown"`.
 */
export function recordAntigravityDocumentRead(input: {
  readonly tracker: RunReadTracker;
  readonly cache: AntigravityTurnReadCache;
  readonly documentId: string;
  readonly contentHash: string;
  readonly incomplete?: boolean;
  readonly output: string | undefined;
  readonly readDocumentText?: () => string | null;
}): boolean {
  const header = parseAntigravityReadHeader(input.output);
  const key = `${input.documentId}:${input.contentHash}`;
  let layout: AntigravityDocLayout | null | undefined;
  if (
    header &&
    !(header.kind === "lines" && header.startLine === 1 && header.endLine === header.totalLines)
  ) {
    if (input.cache.layouts.has(key)) {
      layout = input.cache.layouts.get(key);
    } else if (input.readDocumentText) {
      const text = input.readDocumentText();
      layout = text !== null ? antigravityDocLayout(text) : null;
      input.cache.layouts.set(key, layout);
    }
  }
  const prior = input.cache.units.get(key);
  const resolved = resolveAntigravityRead(header, layout, prior?.unit);
  if (resolved.kind === "unknown") {
    input.tracker.recordDocumentTool();
    return false;
  }
  if (resolved.kind === "whole") {
    input.tracker.recordRead({
      documentId: input.documentId,
      contentHash: input.contentHash,
      totalParts: 1,
      whole: input.incomplete !== true,
      ...(input.incomplete === true && { incomplete: true }),
    });
    return true;
  }
  if (prior && prior.requiredEnd !== resolved.part.requiredEnd) {
    input.tracker.recordDocumentTool();
    return false;
  }
  input.cache.units.set(key, { unit: resolved.unit, requiredEnd: resolved.part.requiredEnd });
  input.tracker.recordRead({
    documentId: input.documentId,
    contentHash: input.contentHash,
    totalParts: 1,
    parts: [resolved.part],
    ...(input.incomplete === true && { incomplete: true }),
  });
  return true;
}
