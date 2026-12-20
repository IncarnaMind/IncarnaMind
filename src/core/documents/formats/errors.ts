import type { ContentKind, DocumentFailureReason } from "../../api";

/** Why a file's text couldn't be extracted. */
export class ExtractionError extends Error {
  override name = "ExtractionError";
  constructor(
    readonly reason: DocumentFailureReason,
    message: string,
    /** "misnamed": what the file really is (#4032). */
    readonly contentKind?: ContentKind,
  ) {
    super(message);
  }
}

/** Why a file, or a `part` of one, over a reading limit of `megabytes` isn't read, in English. */
export function tooLargeMessage(megabytes: number, part?: string): string {
  const limit =
    megabytes >= 1024 && megabytes % 1024 === 0 ? `${megabytes / 1024} GB` : `${megabytes} MB`;
  return `Too large to open (limit ${limit})${part ? `: ${part}` : "."}`;
}

/** Why a file over a reading limit of `megabytes` isn't read. */
export const tooLargeToOpen = (megabytes: number) =>
  new ExtractionError("too-large", tooLargeMessage(megabytes));

/** The limit, in megabytes, a "too-large" failure's message names; null when it names none. */
export function tooLargeLimit(message: string): number | null {
  const named = /\(limit (\d+) (MB|GB)\)/.exec(message);
  if (!named) return null;
  return Number(named[1]) * (named[2] === "GB" ? 1024 : 1);
}
