import type { LogFields } from "./adapters";
import { WordRefusedError } from "./documents/formats/docxPackage";
import { ExtractionError } from "./documents/formats/errors";
import { redactMessage } from "./redact";

/**
 * What the log keeps of an error met reading a Word file or writing what it read into a Note.
 * A file refused as unreadable keeps only its reason: its message names the package's parts and
 * the tags it broke on as the file wrote them, unquoted, and in a damaged part such a "tag" is
 * the Document's own words. Any other message is the code's or a library's, kept as
 * `redactMessage` leaves it.
 */
export function wordErrorFields(error: unknown): LogFields {
  if (error instanceof WordRefusedError || error instanceof ExtractionError) {
    return { error: error.name, reason: error.reason };
  }
  if (!(error instanceof Error)) return { error: "unknown" };
  return { error: error.name, message: redactMessage(error.message) };
}
