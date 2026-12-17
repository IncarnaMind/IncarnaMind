import { isRecord } from "../errors";
import type { ConversationFileLookup } from "./conversationFilesPlan";
import { parseReportFileQuote } from "./reportFileQuoteMatch";

function quotedFilesOf(value: unknown, allowInline: boolean, into: Set<string>): void {
  if (typeof value === "string") {
    const ref = parseReportFileQuote(value, allowInline);
    if (ref) into.add(ref.file);
    return;
  }
  if (Array.isArray(value)) {
    for (const each of value) quotedFilesOf(each, allowInline, into);
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value.file === "string" && typeof value.quote === "string") {
    const ref = parseReportFileQuote({ file: value.file, quote: value.quote }, allowInline);
    if (ref) into.add(ref.file);
    return;
  }
  for (const each of Object.values(value)) quotedFilesOf(each, allowInline, into);
}

/**
 * Indexes again, once for the whole report, each recording Meeting's Transcript that a `{ file,
 * quote }` in `results` names, as read_passages does: its file holds every confirmed line, the
 * index only those up to its last pass (#4392). Returns the Documents so indexed, whose quotes are
 * then confirmed against the Transcript as it is now rather than as it was laid out.
 */
export async function refreshQuotedLiveTranscripts(
  results: unknown,
  allowInline: boolean,
  lookupFile: (rawPath: string) => ConversationFileLookup | null,
  refreshLiveTranscripts: (
    documentIds: readonly string[],
  ) => Promise<readonly string[] | undefined> | undefined,
): Promise<ReadonlySet<string>> {
  const files = new Set<string>();
  quotedFilesOf(results, allowInline, files);
  const documentIds = new Set<string>();
  for (const file of files) {
    const entry = lookupFile(file);
    if (entry?.kind === "document") documentIds.add(entry.documentId);
  }
  const refreshed = await Promise.all(
    [...documentIds].map(async (documentId) => {
      const refresh = refreshLiveTranscripts([documentId]);
      if (!refresh) return null;
      await refresh;
      return documentId;
    }),
  );
  return new Set(refreshed.filter((each): each is string => each !== null));
}
