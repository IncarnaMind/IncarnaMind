import { isLeftOut } from "../../leftOut";
import { givenLayouts, type TableLayouts } from "./figureOccurrences";
import { contextReader } from "./lineContext";
import type { OutsideWallOmit } from "./outsideWall";
import { walledDetailOfSpan } from "./outsideWall";
import { readTextOf, sentenceSpansIn } from "./readText";
import { checkText, type SelectedSentence, wordsOf } from "./sentences";
import { ownSectionUnitLines } from "./unitLinesAbove";
import { createTableCache } from "./verifyTables";

export function wallCheckText(
  sentence: SelectedSentence,
  title: string,
  omit?: OutsideWallOmit,
  layouts?: TableLayouts,
): ReturnType<typeof checkText> {
  if (!omit) return checkText(sentence, layouts);
  const raw = checkText(sentence, layouts ?? givenLayouts(omit.elements));
  const frame = contextReader(null, createTableCache(), title, undefined, omit)(sentence).frame;
  const read = readTextOf(sentence.element);
  const own = isLeftOut(sentence.element)
    ? raw.claim
    : omit.elements.has(sentence.element)
      ? sentenceSpansIn(sentence.element, read)
          .filter(
            (span) =>
              walledDetailOfSpan(
                sentence.element,
                read.at(span.from),
                read.at(span.to),
                omit.gate,
              ) === null,
          )
          .map((span) => wordsOf(sentence.element, read.at(span.from), read.at(span.to)))
          .filter(Boolean)
          .join(" ")
      : wordsOf(sentence.element);
  const safeOwn = own || raw.claim;
  const units = ownSectionUnitLines(sentence, true, undefined, omit).join("\n");
  const figures = raw.figures?.map((figure) => {
    const { unitLines: _oldUnits, ...rest } = figure;
    const record = rest.analysisRecord;
    if (!record) return { ...rest, context: safeOwn, ...(units && { unitLines: units }) };
    const { heading: _oldHeading, above: _oldAbove, ...safeRecord } = record;
    return {
      ...rest,
      context: safeOwn,
      analysisRecord: {
        ...safeRecord,
        ...(frame?.heading && { heading: frame.heading }),
        ...(units && { above: units }),
      },
    };
  });
  return {
    ...raw,
    context: [...Object.values(frame ?? {}), safeOwn].filter(Boolean).join("\n\n"),
    near: [frame?.heading, safeOwn].filter(Boolean).join("\n\n"),
    ...(figures && { figures }),
  };
}
