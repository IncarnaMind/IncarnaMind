import { z } from "zod";
import type { Citation } from "../api";
import { CONVERSATION_LIBRARY_DIR, conversationIndexRel } from "./conversationFilesFormat";
import { parseSentenceHandle } from "./inlineCitations";
import { OWN_VERDICT_WORDS } from "./ownCheck";
import type { ReportCiteOutcome } from "./reportCiteOutcome";

export type ReportCiteInput = string | { readonly file: string; readonly quote: string };

/** Deduplicated structural frame shared by sentences in a check response (#3973). */
export const checkFrameSchema = z.object({
  id: z.number(),
  heading: z.string().optional().describe("Enclosing Note heading(s) above these sentences."),
  above: z
    .string()
    .optional()
    .describe("Opening or lead-in lines from the Note framing these sentences."),
  table: z.string().optional().describe("Non-heading caption of the table."),
  headers: z.string().optional().describe("Table column header row."),
  rowLine: z.string().optional().describe("Full table row containing the cell."),
});

/** Extra fields on a Check page's Passage entry: page `ref`, optional `text`, and `held` flag (#4036). */
export const checkPassageFields = {
  ref: z.string(),
  text: z.string().optional(),
  held: z
    .literal(true)
    .optional()
    .describe(
      "True when this session was already handed this Passage in full; call read_passages with its passageId and cited: true if it is no longer in front of you.",
    ),
};

const buildReportCheckInputSchema = (
  withFileQuotes: boolean,
  libraryDir = CONVERSATION_LIBRARY_DIR,
) => {
  const fileQuoteCiteSchema = z.object({
    file: z
      .string()
      .describe(`Relative path in ${libraryDir}/ from ${conversationIndexRel(libraryDir)}.`),
    quote: z.string().describe("Exact words copied from that file."),
  });
  const citeEntry = withFileQuotes ? z.union([z.string(), fileQuoteCiteSchema]) : z.string();
  const citeDesc = withFileQuotes
    ? `The handle from passages, or { file, quote } from ${libraryDir}/, it rests on.`
    : "The [:…] or [cite:…] it rests on.";
  const otherwiseDesc = withFileQuotes
    ? "Of its sources (passage handles or { file, quote }), each one whose quote says otherwise than the sentence, a contradicting one too."
    : "Of its [:…]/[cite:…], each one whose quote says otherwise than the sentence, a contradicting one too.";
  const replacedDesc = withFileQuotes
    ? "On supported only: each passage handle or { file, quote } from an older dated Document that a newer one replaced; put it here, not in cites."
    : "On supported only: each [:…] or [cite:…] from an older dated Document that a newer one replaced; put it here, not in cites.";
  const workingCiteDesc = withFileQuotes
    ? "The passage handle or { file, quote } whose quote holds it."
    : "The [:…] or [cite:…] whose quote holds it.";
  const changeWithDesc = withFileQuotes
    ? "The words to put in their place: plain words only, no source handles."
    : "The words to put in their place: words only, no [:…]/[cite:…].";
  return z.object({
    mindId: z.string(),
    task: z.string().describe("The task the sentences came with."),
    results: z.array(
      z.object({
        n: z.number().int(),
        verdict: z.enum(OWN_VERDICT_WORDS),
        cites: z.array(citeEntry).optional().describe(citeDesc),
        otherwise: z.array(citeEntry).optional().describe(otherwiseDesc),
        replaced: z.array(citeEntry).optional().describe(replacedDesc),
        change: z
          .object({
            replace: z
              .string()
              .describe("The sentence's own words to change, copied exactly, as few as will do."),
            with: z.string().describe(changeWithDesc),
          })
          .optional()
          .describe(
            "For an overstated, partly supported or contradicted sentence, the change that makes it state what its quotes say of its own subject; none where they don't say it.",
          ),
        run: z.string().optional().describe("Or the id of a run_analysis result it rests on."),
        working: z
          .object({
            inputs: z
              .array(
                z.object({
                  name: z.string(),
                  value: z.number().describe("The number used, as a plain number."),
                  cite: citeEntry.describe(workingCiteDesc),
                }),
              )
              .min(1),
            expression: z
              .string()
              .describe("Excel syntax over the inputs' names: north + south, b / a - 1."),
            figure: z
              .string()
              .describe(
                'What it gives, with its unit, even where the note says otherwise: "£2,100,000".',
              ),
          })
          .optional()
          .describe(
            "Or, for a figure you worked out yourself from numbers Passages give, its working: IncarnaMind confirms each number in its quote and that the expression gives the figure.",
          ),
        explanation: z
          .string()
          .optional()
          .describe(
            "One plain sentence in the note's language explaining the verdict; omit on supported unless a newer dated Document replaced an older one.",
          ),
      }),
    ),
    // Any value is taken, so a malformed answer never refuses the report: what can't be read
    // is said back and counts for every figure (#3986).
    rows: z
      .unknown()
      .optional()
      .describe(
        'With `sheets`, an object: for each row without figures it lists, "all" (every figure on its sheet) or the rows of the figures it applies to. One left out applies to every figure.',
      ),
    references: z
      .unknown()
      .optional()
      .describe("With `references` given, the b of each one that is a reference entry."),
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
  const replaced = rawReportCites(each.replaced).flatMap((cite) =>
    foundCitationsOf(resolveCite(cite)),
  );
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
          if (cite === null) return [];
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
    cited,
    outcomes: [...namedOutcomes, ...otherwiseOutcomes],
    workingOutcomes,
  };
}
