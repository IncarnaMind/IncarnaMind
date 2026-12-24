import { z } from "zod";
import type { Worked } from "../answers/checks/judgedOutside";
import type { Citation } from "../api";
import { isRecord } from "../errors";
import { EXPLANATION_CHARS } from "./access/constants";
import { clip } from "./access/text";
import { CONVERSATION_LIBRARY_DIR } from "./conversationFilesFormat";
import { parseSentenceHandle } from "./inlineCitations";
import { OWN_VERDICT_WORDS } from "./ownCheck";
import { reasonWithoutHandles } from "./reasonHandles";
import type { ReportCiteOutcome } from "./reportCiteOutcome";
import { isRunId } from "./runSource";

export type ReportCiteInput = string | { readonly file: string; readonly quote: string };

/** Reads an `opening` flag permissively so a bad value never refuses the whole report (#4873). */
export const parseOpeningFlag = (value: unknown): boolean | undefined => {
  if (value === true || value === 1) return true;
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === "true" || trimmed === "yes") return true;
  }
  return undefined;
};

/** Whether a report's result names a sentence by its number. */
export const isNumbered = (each: unknown): each is Record<string, unknown> & { n: number } =>
  isRecord(each) && Number.isInteger(each.n);

/** The reason a result gives, as the check's card shows it. */
export const givenReason = (
  value: unknown,
  documentOf: (tag: string) => string | null,
): string | null =>
  typeof value === "string"
    ? clip(reasonWithoutHandles(value.trim(), documentOf), EXPLANATION_CHARS) || null
    : null;

/** Reads the `sums` a result says don't add up, permissively too (#2994). */
export const parseSumIds = (value: unknown): number[] =>
  [value ?? []]
    .flat()
    .map((each) => (typeof each === "string" && each.trim() !== "" ? Number(each) : each))
    .filter((each): each is number => Number.isInteger(each));

const buildReportCheckInputSchema = (
  withFileQuotes: boolean,
  libraryDir = CONVERSATION_LIBRARY_DIR,
) => {
  const fileQuoteCiteSchema = z.object({
    file: z.string(),
    quote: z.string(),
  });
  const citeEntry = withFileQuotes ? z.union([z.string(), fileQuoteCiteSchema]) : z.string();
  const citeDesc = withFileQuotes
    ? `Passage handles or { file, quote } in ${libraryDir}/ (short exact deciding quotes, no duplicates).`
    : "[:…] or [cite:…] handles.";
  const changeWithDesc = withFileQuotes
    ? "Replacement words (no handles)."
    : "Replacement words (no [:…]/[cite:…]).";
  const runDesc = withFileQuotes
    ? "run_analysis id (sheets/CSV/Library only)."
    : "run_analysis id.";
  const workingDesc = withFileQuotes
    ? "Worked calculation from at most 12 cited numbers (larger aggregates: verify and put deciding quotes in cites)."
    : "Worked calculation from cited numbers.";
  return z.object({
    mindId: z.string(),
    task: z.string().describe("Task id."),
    results: z.array(
      z.object({
        n: z.number().int(),
        verdict: z.enum(OWN_VERDICT_WORDS),
        cites: z.array(citeEntry).optional().describe(citeDesc),
        otherwise: z.array(citeEntry).optional().describe("Sources whose quote says otherwise."),
        replaced: z.array(citeEntry).optional().describe("On supported: older replaced sources."),
        change: z
          .object({
            replace: z.string().describe("Exact sentence words to replace."),
            with: z.string().describe(changeWithDesc),
          })
          .optional()
          .describe("Fix for overstated/partly supported/contradicted when quotes state it."),
        run: z.string().optional().describe(runDesc),
        figure: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .describe("With run: the name of its result this rests on."),
        working: z
          .object({
            inputs: z
              .array(
                z.object({
                  name: z.string(),
                  value: z.number(),
                  cite: citeEntry.describe(
                    "Source holding this number, or the id of the run that gave it.",
                  ),
                }),
              )
              .min(1),
            expression: z.string().describe("Formula over input names."),
            figure: z.string().describe("Result with unit."),
          })
          .optional()
          .describe(workingDesc),
        explanation: z
          .string()
          .optional()
          .describe("One sentence in the note's language (omit on supported unless replaced)."),
        opening: z
          .preprocess(parseOpeningFlag, z.boolean().optional())
          .describe("True if its frame's opening lines set its unit, scale, period or scope."),
        // The rules on a page with `sums` say what it is; here it is in every conversation's request.
        doesntAddUp: z.preprocess(parseSumIds, z.array(z.number()).optional()),
      }),
    ),
    // Any value is taken, so a malformed answer never refuses the report: what can't be read
    // is said back and counts for every figure (#3986).
    rows: z
      .unknown()
      .optional()
      .describe('With sheets: map of non-figure row to "all" or figure rows.'),
    references: z.unknown().optional().describe("Reference entry b numbers."),
  });
};

export const reportCheckInputSchema = buildReportCheckInputSchema(false);
export const reportCheckInputSchemaWithFiles = buildReportCheckInputSchema(true);
export const reportCheckInputSchemaForFiles = (libraryDir?: string) =>
  !libraryDir || libraryDir === CONVERSATION_LIBRARY_DIR
    ? reportCheckInputSchemaWithFiles
    : buildReportCheckInputSchema(true, libraryDir);

export interface ResolvedReportCites {
  otherwise: Citation[];
  replaced: Citation[];
  replacedOutcomes: ReportCiteOutcome[];
  replacedMalformed: boolean;
  cited: Citation[];
  outcomes: ReportCiteOutcome[];
  workingOutcomes: { outcome: ReportCiteOutcome; isHandle: boolean }[];
}

function asReportCite(raw: unknown): ReportCiteInput | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed === "" ? null : trimmed;
  }
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.file === "string" && typeof obj.quote === "string") {
      const file = obj.file.trim();
      const quote = obj.quote.trim();
      if (file !== "" && quote !== "") return { file, quote };
    }
  }
  return null;
}

/** Parses a `working.inputs[].cite` entry into a string handle or `{ file, quote }` object. */
export function parseWorkedCiteInput(raw: unknown): ReportCiteInput {
  return asReportCite(raw) ?? "";
}

export function rawReportCites(given: unknown): ReportCiteInput[] {
  if (!Array.isArray(given)) return [];
  const out: ReportCiteInput[] = [];
  for (const each of given) {
    const parsed = asReportCite(each);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}

const foundCitationsOf = (item: ReportCiteOutcome): readonly Citation[] =>
  item.kind === "found" ? (item.citations ?? [item.citation]) : [];

export function resolveReportResultCites(
  each: Record<string, unknown>,
  resolveCite: (given: ReportCiteInput) => ReportCiteOutcome,
): ResolvedReportCites {
  const otherwiseOutcomes = rawReportCites(each.otherwise).map(resolveCite);
  const namedOutcomes = rawReportCites(each.cites).map(resolveCite);
  const otherwise = otherwiseOutcomes.flatMap(foundCitationsOf);
  const named = namedOutcomes.flatMap(foundCitationsOf);
  const rawReplaced = Array.isArray(each.replaced) ? each.replaced : [];
  const parsedReplaced = rawReportCites(each.replaced);
  const replacedOutcomes = parsedReplaced.map(resolveCite);
  const replaced = replacedOutcomes.flatMap(foundCitationsOf);
  const replacedMalformed = rawReplaced.length > parsedReplaced.length;
  const cited = [...named, ...otherwise.filter((citation) => !named.includes(citation))];
  const working = each.working;
  const workingOutcomes =
    working !== null &&
    typeof working === "object" &&
    !Array.isArray(working) &&
    Array.isArray((working as Record<string, unknown>).inputs)
      ? ((working as Record<string, unknown>).inputs as unknown[]).flatMap((entry) => {
          if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
          const cite = asReportCite((entry as Record<string, unknown>).cite);
          if (cite === null || isRunId(cite)) return [];
          return [
            {
              outcome: resolveCite(cite),
              isHandle: typeof cite === "string" && parseSentenceHandle(cite) !== null,
            },
          ];
        })
      : [];
  return {
    otherwise,
    replaced,
    replacedOutcomes,
    replacedMalformed,
    cited,
    outcomes: [...namedOutcomes, ...otherwiseOutcomes],
    workingOutcomes,
  };
}

/** Each result's cites, with those of every result on its run, its own among them (#5093). */
export function citesOfReport(
  results: readonly unknown[],
  resolveCite: (given: ReportCiteInput) => ReportCiteOutcome,
): Map<unknown, ResolvedReportCites & { alongside: Citation[]; onRun: number; figure: unknown }> {
  const onRun = new Map<unknown, Citation[]>();
  const numbered = results.filter(isNumbered);
  return new Map(
    numbered.map((each) => {
      const cites = resolveReportResultCites(each, resolveCite);
      const alongside = onRun.get(each.run) ?? [];
      if (typeof each.run === "string") onRun.set(each.run, alongside);
      alongside.push(...cites.cited);
      const sharing = numbered.filter(({ run }) => run === each.run).length;
      return [each, { ...cites, alongside, onRun: sharing, figure: each.figure }];
    }),
  );
}

/** Told beside the sentence, so the agent can cite the quote of a number its run's code writes. */
export const writtenByRun = (run: Worked | null | undefined): string | null =>
  run && !run.ok && run.reason === "number-not-worked-out" && run.detail
    ? `the run's code writes ${run.detail} itself, and no quote cited with this sentence gives it: cite the quote that states it with the sentence, or work the figure out without it`
    : null;
