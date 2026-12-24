/** The working an agent gives `report_check` for a figure it worked out itself (#3393). */

import { FiguresNotRead, readFigures } from "../../shared/figures";
import { workPlain, writtenNumbers } from "../../shared/plainFigures";
import { givenList } from "../answers/calculations";
import type { Worked, WorkedBacking } from "../answers/checks/judgedOutside";
import type { CheckWorking, Citation } from "../api";
import { isNoData, quoted, versionsOf } from "./runBacking";
import { isRunId } from "./runSource";
import { fields, words } from "./workingFields";

/** What an earlier run of the check gives for a number, or why a working can't take it from there. */
export type RunNumber = (
  id: string,
  value: number,
) => { ok: true; backing: WorkedBacking } | { ok: false; problem: string };

/** Both amounts of "379,105.75元，四舍五入为379,106元", one number and the same rounded; or none. */
function writtenTwice(figure: string): readonly string[] | undefined {
  if (writtenNumbers(figure).length !== 2) return undefined;
  try {
    const amounts = readFigures(figure);
    const [first, second] = amounts;
    if (!first || !second || amounts.some((each) => each.rangeTo !== null)) return undefined;
    const ratio = first.value / second.value;
    return ratio > 0.5 && ratio < 2 ? amounts.map((each) => each.chars) : undefined;
  } catch (error) {
    if (error instanceof FiguresNotRead) return undefined;
    throw error;
  }
}

/**
 * A figure an agent worked out itself, as it gives it to `report_check` (#3393): each input's
 * number with the Citation whose quote holds it or the run that gives it, the expression over their names and the figure
 * it gives. IncarnaMind confirms by digits that each number stands there and that the
 * expression gives the figure, which reads no unit: the backing of a worked-out verdict; or what
 * doesn't hold, in words for the agent.
 */
export function workedFrom(
  given: unknown,
  citationOf: (cite: unknown) => Citation | readonly Citation[] | null,
  withVerdict: readonly Citation[] = [],
  runOf: RunNumber = () => ({ ok: false, problem: "" }),
): { ok: true; worked: Worked } | { ok: false; problem: string } {
  const working = fields(given);
  const expression = words(working.expression);
  const figure = words(working.figure);
  const inputs = givenList(working.inputs).map(fields);
  if (inputs.length === 0 || expression === "" || figure === "") {
    return {
      ok: false,
      problem:
        "give working its inputs (name, value and cite of each), its expression and the figure it gives",
    };
  }
  const problems: string[] = [];
  const runs: CheckWorking[] = [];
  const cited = inputs.flatMap((input) => {
    const name = words(input.name) || "input";
    const value =
      typeof input.value === "number"
        ? input.value
        : words(input.value)
          ? Number(input.value)
          : NaN;
    if (!Number.isFinite(value)) {
      problems.push(`${name}: give its value as a plain number`);
      return [];
    }
    if (isRunId(input.cite)) {
      const run = runOf(words(input.cite), value);
      if (!run.ok) {
        problems.push(`${name}: ${run.problem}`);
        return [];
      }
      if (run.backing.working) runs.push(run.backing.working);
      return [{ name, value, citations: run.backing.evidence, quote: String(value) }];
    }
    const raw = citationOf(typeof input.cite === "string" ? words(input.cite) : input.cite);
    const citations = raw === null ? [] : Array.isArray(raw) ? raw : [raw];
    if (citations.length === 0) {
      problems.push(
        `${name}: give the [:…] or [cite:…] of a quote you can read now that holds its number`,
      );
      return [];
    }
    return [{ name, value, citations, quote: citations.map((each) => each.quote).join("\n") }];
  });
  if (problems.length > 0) return { ok: false, problem: problems.join("; ") };
  const inputCitations = cited.flatMap((each) => each.citations);
  const plainInputs = cited.map(({ name, value, quote }) => ({ name, value, quote }));
  const amounts = writtenTwice(figure);
  const worked = workPlain({
    inputs: plainInputs,
    formula: expression,
    shown: figure,
    ...(amounts && { amounts }),
  });
  if ("problems" in worked) return { ok: false, problem: worked.problems.join("; ") };
  const quotes = [...withVerdict, ...inputCitations].map((each) => each.quote);
  const wrote = worked.literals.filter((each) => !isNoData(each, inputs.length, expression));
  // A quote cited with the verdict that gives a written number is read as the inputs' are: its
  // Document's version is recorded, and must be one the check may read.
  const backers = withVerdict.filter((c) => wrote.some((each) => quoted(each.value, [c.quote])));
  const written = [
    ...new Set(
      worked.literals.flatMap((e) =>
        isNoData(e, inputs.length, expression) || quoted(e.value, quotes) ? [] : [e.text],
      ),
    ),
  ];
  if (written.length > 0) {
    const one = written.length === 1;
    const problem = `${written.join(", ")} ${one ? "is" : "are"} written into the expression, and no quote gives ${one ? "it" : "them"}: give ${one ? "it" : "each"} as an input with the [:…] or [cite:…] of a quote that holds ${one ? "it" : "its number"}; for a scale or a unit, give the input's value in it instead (the quote's digits moved by a power of ten); if no Document states ${one ? "it" : "them"}, report the sentence as not found`;
    return { ok: false, problem };
  }
  const evidence = [...new Set([...inputCitations, ...backers])];
  const [firstRun] = runs;
  const documentIds = [...new Set(evidence.map((each) => each.documentId))];
  const backing = {
    evidence,
    ...(firstRun && {
      working: {
        ...firstRun,
        code: [...new Set(runs.map((each) => each.code))].join("\n\n"),
        rows: [...new Set(runs.flatMap((each) => each.rows))],
      },
    }),
    workedOut: worked.working,
    versions: versionsOf(evidence),
    documentIds,
  };
  return { ok: true, worked: { ok: true, backing } };
}
