import { figureOf } from "../../../shared/columnFigures";
import { readFigures } from "../../../shared/figures";
import type { JudgedSentence } from "./judgedOutside";
import type { GivenWorking } from "./tableTotals";

/** What speaks against a result on a figure: its quote gives the same one, or workings it left unsaid. */
export interface FigureAsk {
  n: number;
  quoted?: string;
  workings?: readonly GivenWorking[];
}

function askOf(
  { n, verdict, evidence, worked, worksOut = [], doesntAddUp = [] }: JudgedSentence,
  text: string,
  workings: readonly GivenWorking[],
): FigureAsk | null {
  if (verdict === "contradicted") {
    const own = worked || evidence.length === 0 ? null : figureOf(text);
    const states = (quote: string) => readFigures(quote).some(({ value }) => value === own?.value);
    return own && evidence.every(({ quote }) => states(quote)) ? { n, quoted: own.chars } : null;
  }
  if (verdict !== "not-found" || worksOut.length > 0 || doesntAddUp.length > 0) return null;
  const agreeing = workings.filter(({ agrees }) => agrees);
  return agreeing.length > 0 ? { n, workings: agreeing } : null;
}

/**
 * The results on figures to ask again, each once in a check. Code can't tell which is right, as a
 * row may hold the same number in another column: what is answered then stands (#5150).
 * `asked` holds the sentences its check asked again before; without it none is. One sent back for
 * another reason is told of both at once.
 */
export function createFigureAsks(asked: Set<string> | null) {
  const figureAsks: FigureAsk[] = [];
  return {
    asks(
      id: string,
      judged: JudgedSentence,
      text: string,
      given: { workings?: readonly GivenWorking[] } | undefined,
    ): boolean {
      if (!asked || judged.sentBack === "before" || asked.has(id)) return false;
      const ask = askOf(judged, text, given?.workings ?? []);
      if (!ask) return false;
      asked.add(id);
      figureAsks.push(ask);
      return true;
    },
    told: (): { figureAsks?: readonly FigureAsk[] } =>
      figureAsks.length > 0 ? { figureAsks } : {},
  };
}
