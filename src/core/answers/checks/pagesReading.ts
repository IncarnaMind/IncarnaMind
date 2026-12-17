/**
 * A sentence no Passage backs yet, while the scanned pages of a Document it rests on are still
 * being read (#3289), is Not checked yet rather than one that needs a look: those pages may back
 * it. It is held so, and counted apart, until the User checks again; nothing checks it by itself,
 * since a run the User didn't ask for spends their plan.
 */

import type * as Y from "yjs";
import { resultFromParts } from "../../../shared/claimParts";
import type { ClaimCheckPart, ClaimCheckResult } from "../../api";
import { checkedSentences } from "./sentences";

interface ReadingDocuments {
  /** The Documents usable while their scanned pages are still read. */
  stillReading(): readonly string[];
  live(documentIds: readonly string[]): readonly { name: string }[];
}

/**
 * `result`, its unsupported parts Not checked yet while the sentence marked `checkId` rests on a
 * Document whose pages are still read: one it cites, or with no Citation, one of `scope` (null:
 * every Document), asked only then.
 */
export function heldWhileRead(
  result: ClaimCheckResult,
  documents: ReadingDocuments,
  sentence: { blocks: Y.XmlFragment; checkId: string },
  scope: () => readonly string[] | null,
): ClaimCheckResult {
  const unsupported = result.parts
    ? result.parts.some((part) => part.verdict === "unsupported")
    : result.verdict === "unsupported";
  const reading = unsupported ? documents.stillReading() : [];
  if (reading.length === 0) return result;
  const cited = checkedSentences(sentence.blocks)
    .find((each) => each.check.id === sentence.checkId)
    ?.citations.flatMap((each) => (each.documentId ? [each.documentId] : []));
  const within = cited?.length ? cited : scope();
  const names = documents
    .live(within === null ? reading : reading.filter((id) => within.includes(id)))
    .map((each) => each.name);
  if (names.length === 0) return result;
  const held =
    names.length === 1
      ? { reason: "pages-reading" as const, detail: names[0] ?? "" }
      : { reason: "pages-reading-many" as const, detail: String(names.length) };
  if (!result.parts) {
    return {
      verdict: "not-checked",
      ...held,
      versions: result.versions,
      excluded: result.excluded,
      ...(result.readDocuments && { readDocuments: result.readDocuments }),
    };
  }
  return resultFromParts(
    result.parts.map(
      (part): ClaimCheckPart =>
        part.verdict === "unsupported"
          ? { ...part, verdict: "not-checked", ...held, unsupported: null }
          : part,
    ),
  );
}
