/**
 * What the User's own AI says a supported sentence's quote states, where the quote is in another
 * language than the sentence (#5125). It is extra: the mark stands without it.
 */
import { FiguresNotRead, readFigures } from "../../../shared/figures";
import { inDifferentLanguages } from "../../documents/textLanguage";
import { documentFigureContext } from "../calculations";
import type { JudgedSentence } from "./judgedOutside";

/** Whether a result's explanation only says what its quote in another language states. */
export const saysForeignQuote = (each: JudgedSentence, sentence: string): boolean =>
  each.verdict === "supported" &&
  !each.replaced?.length &&
  each.evidence.some(({ quote }) => inDifferentLanguages(quote ?? "", sentence));

const amountsOf = (text: string): number[] =>
  readFigures(text, documentFigureContext([{ text }])).flatMap(({ value, rangeTo }) =>
    [value, ...(rangeTo === null ? [] : [rangeTo])].map(Math.abs),
  );

/** Whether each figure of `says`, however it is written, is one of `texts`' own. */
export function figuresAreIn(says: string, texts: readonly string[]): boolean {
  try {
    const known = texts.flatMap(amountsOf);
    return amountsOf(says).every((amount) =>
      known.some((each) => Math.abs(each - amount) <= 1e-9 * Math.max(1, each, amount)),
    );
  } catch (error) {
    if (error instanceof FiguresNotRead) return false;
    throw error;
  }
}

/** The result without words on its foreign quote that give a figure neither it nor the sentence has. */
export function withoutStrayFigures(each: JudgedSentence, sentence: string): JudgedSentence {
  const { explanation, evidence } = each;
  if (explanation === null || !saysForeignQuote(each, sentence)) return each;
  const texts = [sentence, ...evidence.flatMap(({ quote }) => quote ?? [])];
  return figuresAreIn(explanation, texts) ? each : { ...each, explanation: null };
}
