import type { Citation } from "../api";
import { parseSentenceHandle } from "./inlineCitations";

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
