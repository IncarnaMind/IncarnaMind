import { isLeftOut } from "../../leftOut";
import { givenLayouts, type TableLayouts, tableContext, wholeLayouts } from "./figureOccurrences";
import { contextReader } from "./lineContext";
import type { OutsideWallOmit } from "./outsideWall";
import { walledDetailOfSpan } from "./outsideWall";
import { readTextOf, sentenceSpansIn } from "./readText";
import { checkText, claimTextOf, type SelectedSentence, wordsOf } from "./sentences";
import { ownSectionUnitLines } from "./unitLinesAbove";
import { createTableCache } from "./verifyTables";

function figureContextAsGiven(
  element: SelectedSentence["element"],
  context: string,
  layouts: TableLayouts,
  safeWords: string,
): string {
  const original = tableContext(element, wholeLayouts())?.header;
  const current = tableContext(element, layouts)?.header;
  if (original === undefined && current === undefined) return context;
  const words = !original
    ? context
    : context.startsWith(`${original}\n`)
      ? context.slice(original.length + 1)
      : safeWords;
  return [current, words].filter(Boolean).join("\n");
}

export function wallCheckText(
  sentence: SelectedSentence,
  title: string,
  omit?: OutsideWallOmit,
  layouts?: TableLayouts,
): ReturnType<typeof checkText> {
  if (!omit) return checkText(sentence, layouts);
  const frame = contextReader(null, createTableCache(), title, undefined, omit)(sentence).frame;
  const read = readTextOf(sentence.element);
  const own = isLeftOut(sentence.element)
    ? claimTextOf(sentence)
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
  const safeOwn = own || claimTextOf(sentence);
  const given = layouts ?? givenLayouts(omit.elements);
  const raw = checkText(sentence, given, omit.elements, safeOwn);
  const units = ownSectionUnitLines(sentence, true, undefined, omit).join("\n");
  const figures = raw.figures?.map((figure) => {
    const { unitLines: _oldUnits, ...rest } = figure;
    const record = rest.analysisRecord;
    const context = figureContextAsGiven(sentence.element, rest.context, given, raw.claim);
    if (!record) return { ...rest, context, ...(units && { unitLines: units }) };
    const { heading: _oldHeading, above: _oldAbove, ...safeRecord } = record;
    return {
      ...rest,
      context,
      analysisRecord: {
        ...safeRecord,
        ...(frame?.heading && { heading: frame.heading }),
        ...(units && { above: units }),
      },
    };
  });
  return {
    ...raw,
    ...(figures && { figures }),
  };
}
