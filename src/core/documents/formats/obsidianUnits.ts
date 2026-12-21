/**
 * Obsidian vault Markdown → Units (Rule 1, #576): keeps main's `markdownUnits(raw)` Unit count,
 * numbering and raw line boundaries while filling each Unit with the vault-readable text from
 * `parseObsidianNote`. Shared by core extraction (`formats/index.ts`) and the viewer (`TextView`).
 * Pure.
 */
import { type ObsidianNote, parseObsidianNote } from "../../../shared/obsidian";
import { headingText, markdownUnits, type SourceUnit } from "./text";

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;

interface RawLineBounds {
  start: number;
  end: number;
}

function rawLineBounds(source: string): RawLineBounds[] {
  const lines: RawLineBounds[] = [];
  let start = 0;
  while (start <= source.length) {
    const newline = source.indexOf("\n", start);
    const end = newline < 0 ? source.length : newline;
    lines.push({ start, end });
    if (newline < 0) break;
    start = newline + 1;
  }
  return lines;
}

function lineIndexAt(lines: readonly RawLineBounds[], offset: number, hint: number): number {
  let i = hint;
  while (i + 1 < lines.length && (lines[i] as RawLineBounds).end < offset) i++;
  return i;
}

/**
 * Splits an Obsidian vault Markdown note into Units matching `markdownUnits(rawSource)` in count
 * and Unit numbers, with each Unit's text and `start`/`end` offsets pointing into `parsed.body`.
 * Units left empty (front matter before the first heading, commented-out sections) keep their Unit
 * number as blank Units (producing no Passage and drawing nothing).
 */
export function obsidianUnits(
  rawSource: string,
  parsed: ObsidianNote = parseObsidianNote(rawSource),
): SourceUnit[] {
  const rawUnits = markdownUnits(rawSource);
  if (rawUnits.length === 0) return [];
  const rawLines = rawLineBounds(rawSource);
  const { body, lineOffsets, codeLines } = parsed;

  // Locate each raw Unit's [firstLine, lastLine] and detect visible section headings up front.
  const mapped = rawUnits.map((rawUnit) => {
    const firstLine = lineIndexAt(rawLines, rawUnit.start, 0);
    const lastLine = lineIndexAt(rawLines, rawUnit.end, firstLine);
    const firstOff = lineOffsets[firstLine];
    let visibleHeading: { level: number; text: string } | null = null;
    if (firstOff && firstOff.end > firstOff.start && !codeLines.has(firstLine)) {
      const firstText = body.slice(firstOff.start, firstOff.end);
      const match = HEADING.exec(firstText);
      if (match) {
        visibleHeading = {
          level: (match[1] as string).length,
          text: headingText(firstText),
        };
      }
    }
    return { rawUnit, firstLine, lastLine, visibleHeading };
  });

  const headed = mapped.some((entry) => entry.visibleHeading !== null);
  const visiblePath: string[] = [];
  let sectionPart = 0;

  return mapped.map(({ rawUnit, firstLine, lastLine, visibleHeading }) => {
    if (visibleHeading) {
      visiblePath.length = visibleHeading.level - 1;
      visiblePath[visibleHeading.level - 1] = visibleHeading.text;
      sectionPart = 1;
    }

    let lo = firstLine;
    while (lo <= lastLine) {
      const off = lineOffsets[lo];
      if (off && off.end > off.start && body.slice(off.start, off.end).trim() !== "") break;
      lo++;
    }
    let hi = lastLine;
    while (hi >= lo) {
      const off = lineOffsets[hi];
      if (off && off.end > off.start && body.slice(off.start, off.end).trim() !== "") break;
      hi--;
    }

    const cleanPath = visiblePath.filter(Boolean);
    if (lo > hi) {
      const anchor = lineOffsets[firstLine]?.start ?? 0;
      return {
        page: rawUnit.page,
        kind: "section",
        label: {
          path: [],
          ...(headed && cleanPath.length === 0 ? { beforeHeading: true } : {}),
        },
        text: "",
        anchors: [],
        start: anchor,
        end: anchor,
      };
    }

    const start = (lineOffsets[lo] as { start: number; end: number }).start;
    const end = (lineOffsets[hi] as { start: number; end: number }).end;
    const text = body.slice(start, end);

    let label: SourceUnit["label"];
    if (visibleHeading) {
      label = { path: cleanPath };
    } else if (cleanPath.length > 0) {
      sectionPart = Math.max(2, sectionPart + 1);
      label = { path: cleanPath, part: sectionPart };
    } else {
      label = {
        path: [],
        ...(rawUnit.label?.part ? { part: rawUnit.label.part } : {}),
        ...(headed ? { beforeHeading: true } : {}),
      };
    }

    return {
      page: rawUnit.page,
      kind: "section",
      label,
      text,
      anchors: [],
      start,
      end,
    };
  });
}
