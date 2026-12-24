/** A Document's text as a report's file quotes are looked for in it (#4392). */
import { joinUnits, numbersIn } from "../../shared/locations";
import { ownPart, picturePart } from "../../shared/pictureText";
import { lostLigatures, type MatchOptions } from "../../shared/quoteMatch";
import type { PageText } from "../documents/passages";
import type { CachedDocumentText, ReportFilePassage } from "./reportFileQuoteMatch";

export function loadDocumentText(
  documentId: string,
  contentHash: string,
  deps: {
    pageTexts(
      documentId: string,
      contentHash: string,
      from: number | null,
      to: number | null,
    ): readonly PageText[];
    passagesOf(documentId: string): readonly ReportFilePassage[];
    docCache?: Map<string, CachedDocumentText>;
  },
): CachedDocumentText {
  const cacheKey = `${documentId}\n${contentHash}`;
  const cached = deps.docCache?.get(cacheKey);
  if (cached) return cached;
  const text = joinedTextOf(deps.pageTexts(documentId, contentHash, null, null), () =>
    deps.passagesOf(documentId),
  );
  const entry = judged(text, lostLigatures(text.joinedText.slice(0, text.ownLength)));
  deps.docCache?.set(cacheKey, entry);
  return entry;
}

/** A Document's text as quotes are looked for in it, before whether it lost its f-ligatures is known. */
export type JoinedText = Omit<CachedDocumentText, "matchOptions"> & {
  readonly numbers: MatchOptions["numbers"];
  /** How much of `joinedText` is the file's own; the words read from its pictures come after (#5038). */
  readonly ownLength: number;
};

/** Its Units' text joined, or, with no Units, its Passages' (#4392). */
export function joinedTextOf(
  units: readonly PageText[],
  passagesOf: () => readonly ReportFilePassage[],
): JoinedText {
  if (units.length > 0) {
    const own = units.map(ownPart);
    const pictures = units.flatMap((unit) => picturePart(unit) ?? []);
    const parts = [...own, ...pictures.map(({ unit }) => unit)];
    const { text: joinedText, starts } = joinUnits(parts);
    return {
      units: parts,
      joinedText,
      starts,
      numbers: numbersIn(units),
      ownLength: pictures.length > 0 ? joinUnits(own).text.length : joinedText.length,
      unitOffsets: [...own.map(() => 0), ...pictures.map(({ from }) => from)],
    };
  }
  const passages = passagesOf();
  let joinedText = "";
  const passageStarts: number[] = [];
  for (const passage of passages) {
    if (joinedText.length > 0) joinedText += "\n\n";
    passageStarts.push(joinedText.length);
    joinedText += passage.text;
  }
  return {
    units: [],
    joinedText,
    starts: passageStarts,
    numbers: false,
    ownLength: joinedText.length,
    passages,
    passageStarts,
  };
}

export const judged = (
  { numbers, ownLength: _, ...text }: JoinedText,
  lostLigatures: boolean,
): CachedDocumentText => ({ ...text, matchOptions: { lostLigatures, numbers } });
