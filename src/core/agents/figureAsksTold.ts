/** What an AI is asked of its results on figures that its own quote or sum speaks against (#5150). */
import type { FigureAsk } from "../answers/checks/figureAsks";
import type { Say } from "./noteWritePlace";

export const figureAsksTold = (
  asks: readonly FigureAsk[],
  t: Say,
): { n: number; problem: string }[] =>
  asks.flatMap(({ n, quoted, workings = [] }) => [
    ...(quoted ? [{ n, problem: t("agents.check.figureAsks.quoted", { figure: quoted }) }] : []),
    ...workings.map(({ id, figure, working }) => ({
      n,
      problem: t("agents.check.figureAsks.working", { id, figure, working }),
    })),
  ]);
