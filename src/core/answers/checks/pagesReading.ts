/**
 * A sentence no Passage backs yet, while the scanned pages of a Document it rests on are still
 * being read (#3289), is Not checked yet rather than one that needs a look: those pages may back
 * it. It is held so, and counted apart, until the User checks again; nothing checks it by itself,
 * since a run the User didn't ask for spends their plan.
 */

import type * as Y from "yjs";
import { resultFromParts } from "../../../shared/claimParts";
import type {
  CheckedVersion,
  ClaimCheckAttributes,
  ClaimCheckPart,
  ClaimCheckResult,
  LeftOutDocument,
} from "../../api";
import { checkedSentences } from "./sentences";

type Verdict = { verdict: string; versions: CheckedVersion[]; excluded: LeftOutDocument[] };

/**
 * `result`, its unsupported parts Not checked yet while the sentence marked `check` rests on a
 * Document `reading` gives (those still read, or read since its search ran) that `readable` lets
 * its Note read: one it cites, named as its Citation names it, or with no Citation, one of its
 * scope (null: every Document), asked only then.
 */
export function heldWhileRead(
  result: ClaimCheckResult,
  documents: { live(documentIds: readonly string[]): readonly { id: string; name: string }[] },
  sentence: {
    blocks: Y.XmlFragment;
    check: Pick<ClaimCheckAttributes, "id" | "scope">;
    mindId: string;
    reading: () => readonly string[];
    readable: (documentId: string) => boolean;
  },
  scopeOf: (
    mindId: string,
    widened: boolean,
  ) => { check: { scope: { documentIds: readonly string[] | null } } },
): ClaimCheckResult {
  const unsupported = result.parts
    ? result.parts.some((part) => part.verdict === "unsupported")
    : result.verdict === "unsupported";
  const reading = unsupported ? [...new Set(sentence.reading())].filter(sentence.readable) : [];
  if (reading.length === 0) return result;
  const cited = new Map(
    checkedSentences(sentence.blocks)
      .find((each) => each.check.id === sentence.check.id)
      ?.citations.flatMap((each) =>
        each.documentId ? [[each.documentId, each.documentName ?? ""] as const] : [],
      ),
  );
  const within =
    cited.size > 0
      ? [...cited.keys()]
      : scopeOf(sentence.mindId, sentence.check.scope.widened).check.scope.documentIds;
  const names = documents
    .live(within === null ? reading : reading.filter((id) => within.includes(id)))
    .map((each) => cited.get(each.id) ?? each.name);
  if (names.length === 0) return result;
  const held =
    names.length === 1
      ? { reason: "pages-reading" as const, detail: names[0] ?? "" }
      : { reason: "pages-reading-many" as const, detail: String(names.length) };
  const notChecked = (judgment: Verdict) => ({
    verdict: "not-checked" as const,
    ...held,
    versions: judgment.versions,
    excluded: judgment.excluded,
  });
  const waiting = <J extends Verdict>(judgment: J) =>
    judgment.verdict === "unsupported" ? notChecked(judgment) : judgment;
  if (!result.parts) {
    return {
      ...notChecked(result),
      ...(result.figures && {
        figures: result.figures.map((figure) => ({ ...figure, result: waiting(figure.result) })),
      }),
      ...(result.remainder && { remainder: waiting(result.remainder) }),
      ...(result.readDocuments && { readDocuments: result.readDocuments }),
    };
  }
  // A part's verdict is made again from its figures' (`resultFromParts`): they are held too.
  return resultFromParts(
    result.parts.map(
      (part): ClaimCheckPart =>
        part.verdict === "unsupported"
          ? {
              ...part,
              verdict: "not-checked",
              ...held,
              unsupported: null,
              ...(part.figures && {
                figures: part.figures.map((figure) => ({
                  ...figure,
                  result: waiting(figure.result),
                })),
              }),
              ...(part.remainder && { remainder: waiting(part.remainder) }),
            }
          : part,
    ),
  );
}

/**
 * A search whose time is gone, as an outside program's task handed out before the app last started,
 * so no longer kept: every landing since then may have come after it.
 */
export const SEARCHED_BEFORE_START = "";

/**
 * When each Document's scanned pages landed, as its status changes tell: a search made before
 * then missed them (#3289).
 */
export function scannedPagesLanded(now: () => Date) {
  const reading = new Set<string>();
  const landedAt = new Map<string, string>();
  return {
    /** Notes `document`'s status change, and gives it back. */
    changed<D extends { id: string; stillReading?: unknown }>(document: D): D {
      if (document.stillReading) reading.add(document.id);
      else if (reading.delete(document.id)) landedAt.set(document.id, now().toISOString());
      return document;
    },
    /** The Documents whose scanned pages landed at `since` (an ISO 8601 time) or after. */
    since: (since: string) =>
      [...landedAt].flatMap(([documentId, at]) => (at >= since ? [documentId] : [])),
  };
}
