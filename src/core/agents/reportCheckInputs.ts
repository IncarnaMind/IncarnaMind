import { z } from "zod";
import type { Citation } from "../api";
import { parseSentenceHandle } from "./inlineCitations";
import { OWN_VERDICT_WORDS } from "./ownCheck";

export const reportCheckInputSchema = z.object({
  mindId: z.string(),
  task: z.string().describe("The task the sentences came with."),
  results: z.array(
    z.object({
      n: z.number().int(),
      verdict: z.enum(OWN_VERDICT_WORDS),
      cites: z.array(z.string()).optional().describe("The [:…] or [cite:…] it rests on."),
      otherwise: z
        .array(z.string())
        .optional()
        .describe(
          "Of its [:…]/[cite:…], each one whose quote says otherwise than the sentence, a contradicting one too.",
        ),
      replaced: z
        .array(z.string())
        .optional()
        .describe(
          "On supported only: each [:…] or [cite:…] from an older dated Document that a newer one replaced; put it here, not in cites.",
        ),
      change: z
        .object({
          replace: z
            .string()
            .describe("The sentence's own words to change, copied exactly, as few as will do."),
          with: z
            .string()
            .describe("The words to put in their place: words only, no [:…]/[cite:…]."),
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
                cite: z.string().describe("The [:…] or [cite:…] whose quote holds it."),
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

export type ReportCiteOutcome =
  | { kind: "found"; citation: Citation }
  | { kind: "changed"; document: string | null; documentId: string | null }
  | { kind: "unknown" }
  | { kind: "not-found" };

export interface ResolvedReportCites {
  otherwise: Citation[];
  replaced: Citation[];
  cited: Citation[];
  outcomes: ReportCiteOutcome[];
  workingOutcomes: ReportCiteOutcome[];
}

export function rawReportStrings(given: unknown): string[] {
  return (Array.isArray(given) ? given : []).filter(
    (cite): cite is string => typeof cite === "string" && cite.trim() !== "",
  );
}

export function resolveReportResultCites(
  each: Record<string, unknown>,
  resolveCite: (given: string) => ReportCiteOutcome,
): ResolvedReportCites {
  const otherwiseOutcomes = rawReportStrings(each.otherwise).map(resolveCite);
  const namedOutcomes = rawReportStrings(each.cites).map(resolveCite);
  const otherwise = otherwiseOutcomes.flatMap((item) =>
    item.kind === "found" ? [item.citation] : [],
  );
  const named = namedOutcomes.flatMap((item) => (item.kind === "found" ? [item.citation] : []));
  const replaced = rawReportStrings(each.replaced).flatMap((cite) => {
    const item = resolveCite(cite);
    return item.kind === "found" ? [item.citation] : [];
  });
  const cited = [...named, ...otherwise.filter((citation) => !named.includes(citation))];
  const working = each.working;
  const workingOutcomes =
    working !== null &&
    typeof working === "object" &&
    !Array.isArray(working) &&
    Array.isArray((working as Record<string, unknown>).inputs)
      ? ((working as Record<string, unknown>).inputs as unknown[]).flatMap((entry) => {
          if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
          const cite = (entry as Record<string, unknown>).cite;
          if (typeof cite !== "string" || cite.trim() === "") return [];
          const trimmed = cite.trim();
          return parseSentenceHandle(trimmed) !== null ? [resolveCite(trimmed)] : [];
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

export function unresolvedCiteProblem(list: readonly ReportCiteOutcome[]): {
  problem: "changed-cite" | "unknown-cite";
  changedDocs: string[];
} | null {
  const changedDocs = [
    ...new Set(
      list.flatMap((item) => (item.kind === "changed" && item.document ? [item.document] : [])),
    ),
  ];
  if (list.some((item) => item.kind === "changed")) {
    return { problem: "changed-cite", changedDocs };
  }
  if (list.some((item) => item.kind === "unknown")) {
    return { problem: "unknown-cite", changedDocs };
  }
  return null;
}
