import { shownDocumentName } from "../../shared/citations";
import { citationLocation } from "../../shared/locations";
import type { SourceDocument } from "../../shared/sources";
import type { CitationAttributes, SentenceChecksExported } from "../api";
import { gateCitation, type WallGate } from "../checkRecord/wallGate";
import type { Language } from "../language";
import type { FailedSentence } from "../mindText";
import { exportLabels } from "./labels";

/** How many sentences came out each way. */
export function checksCounted(
  failed: readonly FailedSentence[],
): Pick<SentenceChecksExported, "contradicted" | "notFound" | "unsupported" | "needsRecheck"> {
  const count = (check: FailedSentence["check"]) =>
    failed.filter((each) => each.check === check).length;
  // One with a word of its own, such as Partly supported, is headed by it and not by Not found.
  const notFound = failed.filter(
    (each) => each.check === "unsupported" && each.notFound && !each.named,
  ).length;
  return {
    contradicted: count("contradicted"),
    notFound,
    // An Unsupported sentence's comment may name its own workings or a court decision instead.
    unsupported:
      count("unsupported") -
      notFound +
      count("own-workings") +
      failed.filter((each) => each.check === "cited-case-unchecked" && each.unsupported).length,
    needsRecheck: count("needs-recheck"),
  };
}

/**
 * The failed check with nothing of the User's Documents in it, neither quoted nor named, and without the
 * AI's reason, which often does either: its result and what to write instead stay (#110).
 */
export function withoutSources(failed: FailedSentence): FailedSentence {
  const { names: _, ...rest } = failed;
  const recordCites = failed.recordCites?.map(({ raw, outcome }) => ({
    raw,
    outcome,
    source: null,
    passage: null,
    covered: null,
    uncovered: null,
    candidates: [],
    nearby: null,
  }));
  const bare = { ...rest, ...(recordCites && { recordCites }) };
  if (bare.check === "contradicted") return { ...bare, says: null, worked: null, quoted: null };
  if (bare.check !== "unsupported") return bare;
  return {
    ...bare,
    named: bare.named && { ...bare.named, why: null },
    quoted: null,
    nearest: null,
    covers: null,
    citations: null,
    reason: null,
  };
}

export const eachWithoutSources = (
  failed: ReadonlyMap<string, FailedSentence>,
): Map<string, FailedSentence> =>
  new Map([...failed].map(([id, sentence]) => [id, withoutSources(sentence)]));

/** The name a comment on a Passage gives; null for one kept inside its Folder and for the Library. */
export function nameTold(
  passage: Partial<CitationAttributes>,
  documents: readonly SourceDocument[],
  gate: WallGate,
): string | null {
  if (citationLocation(passage)?.kind === "library") return null;
  return gateCitation(passage, gate).ownBlocked ? null : shownDocumentName(passage, documents);
}

/** The Documents the comments name, where any of them quotes or names one. */
export function sourcesTold(
  commented: readonly FailedSentence[],
  language: Language,
): Pick<SentenceChecksExported, "tells"> {
  const { failedSentence } = exportLabels(language);
  const telling = commented.filter(
    (each) => failedSentence(each) !== failedSentence(withoutSources(each)),
  );
  if (telling.length === 0) return {};
  return { tells: { names: [...new Set(telling.flatMap(({ names = [] }) => names))] } };
}
