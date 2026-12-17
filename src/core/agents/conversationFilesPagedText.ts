import type { UnitText } from "../../shared/units";
import type { TranscriptSpeakers } from "../api";
import type { UnitsInPages, UnitsReadPace } from "../documents/unitsInPages";
import { NotFoundError } from "../errors";
import { formatDocumentUnitsText } from "./conversationFilesFormat";

/** Where a Document's copy takes its text from, besides its Units. */
export interface DocumentTextSource {
  speakersOf?(documentId: string): TranscriptSpeakers | null;
  readFallbackPassages?(documentId: string): readonly { page?: number | null; text: string }[];
}

/** A Document's text as its copy holds it, from its Units as read (see `documentTextOf`). */
export function copyTextOf(
  source: DocumentTextSource,
  documentId: string,
  units: readonly UnitText[],
  notRead?: string,
): string {
  const text =
    units.length > 0
      ? formatDocumentUnitsText(units, source.speakersOf?.(documentId))
      : (source.readFallbackPassages?.(documentId) ?? [])
          .map((each) =>
            each.page !== null && each.page !== undefined
              ? `[Page ${each.page}]\n${each.text}`
              : each.text,
          )
          .join("\n\n");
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

/**
 * `documentTextOf`, its Units read a part at a time with a yield between parts (#4392): the same
 * text, read again from the start when another version was kept meanwhile, and null when the
 * Document went, the reading was stopped, or it kept changing: then no copy of it is written.
 * Undefined when all of it fits one part, for `documentTextOf` to read it at once. Given the
 * version `planned`, a read of any other is `ANOTHER_VERSION`: a copy's path names its version.
 */
export function documentTextInPages(
  source: PagedSource,
  documentId: string,
  notRead: string | undefined,
  pace: UnitsReadPace,
): Promise<string | null | undefined>;
export function documentTextInPages(
  source: PagedSource,
  documentId: string,
  notRead: string | undefined,
  pace: UnitsReadPace,
  planned: string,
): Promise<string | null | undefined | typeof ANOTHER_VERSION>;
export async function documentTextInPages(
  source: PagedSource,
  documentId: string,
  notRead: string | undefined,
  pace: UnitsReadPace,
  planned?: string,
): Promise<string | null | undefined | typeof ANOTHER_VERSION> {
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
    if (units.kind === "one part") return undefined;
    return copyTextOf(source, documentId, units.units, notRead);
  }
  return null;
}

/**
 * A copy's text a part at a time, for `syncItemsOf`: undefined where it is read at once as before,
 * because it fits one part or the source reads no Units in parts. A Document whose kept version is
 * no longer the one planned has no copy written: `anotherVersion` is told, to plan it again.
 */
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
