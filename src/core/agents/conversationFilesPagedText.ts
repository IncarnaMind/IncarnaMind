import { clockTime } from "../../shared/clock";
import { ownPart, picturePart } from "../../shared/pictureText";
import type { UnitText } from "../../shared/units";
import { READ_FROM_PICTURE } from "../answers/readFromPicture";
import { sheetOutOfViewAt } from "../answers/sheetRows";
import { sheetWorkedAt } from "../answers/workedCells";
import type { TranscriptSpeakers } from "../api";
import type { UnitsInPages, UnitsReadPace } from "../documents/unitsInPages";
import { NotFoundError } from "../errors";
import { formatUnitBodyText } from "./conversationFilesMeeting";

/** A Passage a Document with no Units is laid out from, of the version it is kept for. */
export type FallbackPassage = { page?: number | null; text: string; contentHash?: string };

/** Where a Document's copy takes its text from, besides its Units. */
export interface DocumentTextSource {
  speakersOf?(documentId: string): TranscriptSpeakers | null;
  /** The live Passages of the Document's current version. */
  readFallbackPassages?(documentId: string): readonly FallbackPassage[];
}

/** One laid-out block of a Document's copy with its 1-based start lines. */
export interface LaidOutCopyBlock {
  readonly label: string | null;
  readonly prefix: string;
  readonly body: string;
  /** 1-based line where `body` begins inside the laid-out copy (including any `[Not read: ...]`). */
  readonly bodyStartLine: number;
  readonly unit?: UnitText;
  readonly fallback?: FallbackPassage;
}

export function labelForUnit(unit: UnitText, fallbackIndex: number): string {
  const page = unit.page ?? fallbackIndex + 1;
  const label = unit.label;
  switch (unit.kind) {
    case "page": {
      const printed = label?.printed?.trim();
      return printed && printed !== String(page) ? `[Page ${page} (${printed})]` : `[Page ${page}]`;
    }
    case "slide": {
      const title = label?.title?.trim();
      return title ? `[Slide ${page}: ${title}]` : `[Slide ${page}]`;
    }
    case "rows": {
      const sheet = label?.sheet?.trim() || "Table";
      const rows =
        label?.from !== undefined && label?.to !== undefined
          ? `, rows ${label.from}–${label.to}`
          : "";
      return `[Sheet: ${sheet}${rows}]`;
    }
    case "cues": {
      if (label?.from !== undefined) {
        const start = clockTime(label.from);
        const range =
          label.to !== undefined && label.to > label.from
            ? `${start}–${clockTime(label.to)}`
            : start;
        return `[${range}]`;
      }
      return `[Transcript ${page}]`;
    }
    case "section": {
      if (label?.notes) return "[Notes]";
      const heading = label?.path?.filter((each) => each.trim() !== "").join(" / ");
      if (heading) {
        const part = label?.part !== undefined ? ` (part ${label.part})` : "";
        return `[Section: ${heading}${part}]`;
      }
      return `[Section ${page}]`;
    }
    case "lines": {
      if (label?.from !== undefined && label?.to !== undefined) {
        return `[Lines ${label.from}–${label.to}]`;
      }
      return `[Part ${page}]`;
    }
    default:
      return `[Part ${page}]`;
  }
}

export const countNewlines = (text: string): number => {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
};

/** Builds the laid-out blocks for Units with exact 1-based line numbers. */
export function formatDocumentUnitBlocks(
  units: readonly UnitText[],
  speakers?: TranscriptSpeakers | null,
  notRead?: string,
): LaidOutCopyBlock[] {
  const blocks: LaidOutCopyBlock[] = [];
  let line = notRead ? 3 : 1;
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    if (!unit) continue;
    const label = labelForUnit(unit, index);
    const add = (prefix: string, body: string, part: UnitText) => {
      const bodyStartLine = line + 1 + countNewlines(prefix);
      blocks.push({ label, prefix, body, bodyStartLine, unit: part });
      line = bodyStartLine + countNewlines(body) + 2;
    };
    const own = ownPart(unit);
    const marks = `${sheetWorkedAt(units, index)}${sheetOutOfViewAt(units, index)}`;
    add(marks, formatUnitBodyText(own, speakers), own);
    const pictures = picturePart(unit)?.unit;
    if (pictures) add(`${READ_FROM_PICTURE}\n`, pictures.text, pictures);
  }
  return blocks;
}

/** Builds the laid-out blocks for a Document with no Units (fallback Passages). */
export function formatFallbackPassageBlocks(
  passages: readonly FallbackPassage[],
  notRead?: string,
): LaidOutCopyBlock[] {
  const blocks: LaidOutCopyBlock[] = [];
  let line = notRead ? 3 : 1;
  for (const fallback of passages) {
    const label =
      fallback.page !== null && fallback.page !== undefined ? `[Page ${fallback.page}]` : null;
    const bodyStartLine = line + (label !== null ? 1 : 0);
    blocks.push({ label, prefix: "", body: fallback.text, bodyStartLine, fallback });
    line = bodyStartLine + countNewlines(fallback.text) + 2;
  }
  return blocks;
}

const joinBlocks = (blocks: readonly LaidOutCopyBlock[]): string =>
  blocks
    .map((block) =>
      block.label !== null
        ? `${block.label}\n${block.prefix}${block.body}`
        : `${block.prefix}${block.body}`,
    )
    .join("\n\n");

/** Formats stored Document Units into plain text with short labels and verbatim Unit text. */
export function formatDocumentUnitsText(
  units: readonly UnitText[],
  speakers?: TranscriptSpeakers | null,
): string {
  if (units.length === 0) return "";
  return joinBlocks(formatDocumentUnitBlocks(units, speakers));
}

/** A Document's text as its copy holds it, from its Units as read (see `documentTextOf`). */
export function copyTextOf(
  source: DocumentTextSource,
  documentId: string,
  units: readonly UnitText[],
  notRead?: string,
  passages: readonly FallbackPassage[] = units.length > 0
    ? []
    : (source.readFallbackPassages?.(documentId) ?? []),
): string {
  const text =
    units.length > 0
      ? formatDocumentUnitsText(units, source.speakersOf?.(documentId))
      : joinBlocks(formatFallbackPassageBlocks(passages));
  if (!notRead) return text;
  return text !== "" ? `[Not read: ${notRead}]\n\n${text}` : `[Not read: ${notRead}]`;
}

/** How many times a Document whose kept text changed while it was read is read again. */
const READS_OF_A_CHANGING_DOCUMENT = 3;

type PagedSource = DocumentTextSource & {
  readUnitsInPages(documentId: string, pace: UnitsReadPace): Promise<UnitsInPages>;
};

/** The Document's kept text is another version than the one its copy was planned for. */
export const ANOTHER_VERSION: unique symbol = Symbol("another version");

export function documentTextInPages(
  source: PagedSource,
  documentId: string,
  notRead: string | undefined,
  pace: UnitsReadPace,
): Promise<string | null>;
export function documentTextInPages(
  source: PagedSource,
  documentId: string,
  notRead: string | undefined,
  pace: UnitsReadPace,
  planned: string,
): Promise<string | null | typeof ANOTHER_VERSION>;
export async function documentTextInPages(
  source: PagedSource,
  documentId: string,
  notRead: string | undefined,
  pace: UnitsReadPace,
  planned?: string,
): Promise<string | null | typeof ANOTHER_VERSION> {
  for (let read = 0; read < READS_OF_A_CHANGING_DOCUMENT; read += 1) {
    let units: UnitsInPages;
    try {
      units = await source.readUnitsInPages(documentId, pace);
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
    if (units.kind === "stopped") return null;
    if (units.kind === "changed") continue;
    if (planned !== undefined && units.contentHash !== planned) return ANOTHER_VERSION;
    const passages =
      units.units.length > 0 ? [] : (source.readFallbackPassages?.(documentId) ?? []);
    if (passages.some((each) => each.contentHash && each.contentHash !== units.contentHash)) {
      continue;
    }
    return copyTextOf(source, documentId, units.units, notRead, passages);
  }
  return null;
}

export async function copyTextInPages(
  source: DocumentTextSource & {
    readUnitsInPages?(documentId: string, pace: UnitsReadPace): Promise<UnitsInPages>;
  },
  entry: { readonly documentId: string; readonly contentHash: string; readonly notRead?: string },
  pace: UnitsReadPace,
  anotherVersion?: () => void,
): Promise<string | null | undefined> {
  const { readUnitsInPages } = source;
  if (!readUnitsInPages) return undefined;
  const text = await documentTextInPages(
    { ...source, readUnitsInPages },
    entry.documentId,
    entry.notRead,
    pace,
    entry.contentHash,
  );
  if (text !== ANOTHER_VERSION) return text;
  anotherVersion?.();
  return null;
}
