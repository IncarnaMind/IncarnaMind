import type { UnitsReadPace } from "../documents/unitsInPages";
import { createSliceYielder } from "../sliceYielder";
import type { AgentAccessDeps } from "./access";
import type { ReportCiteOutcome } from "./reportCiteOutcome";
import {
  type CachedDocumentText,
  type ReportFileQuoteRef,
  type ResolveReportFileQuoteDeps,
  resolveInSteps,
  resolveReportFileQuote,
} from "./reportFileQuote";
import { driveInParts, fileQuotesIn, type InPartsDeps } from "./reportFileQuoteInParts";

export type { InPartsDeps };

/**
 * Per-`report_check` file-quote resolver sharing cached Document text and quote outcomes (#4392).
 * `ahead` resolves a quote before it is asked for, its Document read and searched in parts with
 * turns between, so asking for it then reads nothing more.
 */
export function createReportFileQuoteResolver(
  deps: Omit<ResolveReportFileQuoteDeps, "docCache"> & {
    outcomes?: Map<string, ReportCiteOutcome>;
    inParts?: InPartsDeps;
  },
) {
  const docCache = new Map<string, CachedDocumentText>();
  const outcomes = deps.outcomes ?? new Map<string, ReportCiteOutcome>();
  const fullDeps: ResolveReportFileQuoteDeps = { ...deps, docCache };
  const keyOf = (ref: ReportFileQuoteRef) => `file\u0000${ref.file}\u0000${ref.quote}`;
  const resolve = (ref: ReportFileQuoteRef): ReportCiteOutcome => {
    const key = keyOf(ref);
    const cached = outcomes.get(key);
    if (cached) return cached;
    const outcome = resolveReportFileQuote(ref, fullDeps);
    outcomes.set(key, outcome);
    return outcome;
  };
  const ahead = async (ref: ReportFileQuoteRef, pace: UnitsReadPace): Promise<"stopped" | null> => {
    const key = keyOf(ref);
    if (!deps.inParts || outcomes.has(key)) return null;
    const outcome = await driveInParts(
      resolveInSteps(ref, fullDeps),
      { ...deps.inParts, docCache, passagesOf: deps.passagesOf },
      pace,
    );
    if (outcome === "stopped") return outcome;
    outcomes.set(key, outcome);
    return null;
  };
  /** `ahead` for every file quote `results` may cite, until the Check is stopped. */
  const allAhead = async (
    results: unknown,
    inline: boolean,
    hears: { stopped(): boolean } | null,
  ) => {
    const pace = { yieldNow: createSliceYielder(), stopped: () => hears?.stopped() === true };
    for (const ref of fileQuotesIn(results, inline)) {
      if ((await ahead(ref, pace)) === "stopped") return;
    }
  };
  return Object.assign(resolve, { ahead, allAhead });
}

/**
 * `createReportFileQuoteResolver` for a `report_check` in a conversation: its files' Documents
 * read as the Agent's access reads them.
 */
export function conversationFileQuotes(
  deps: Pick<
    AgentAccessDeps,
    | "notCited"
    | "pageTexts"
    | "passagesCovering"
    | "passagesBetween"
    | "citing"
    | "transcriptKeyNow"
    | "fileQuotesInParts"
  >,
  conversation: Pick<
    ResolveReportFileQuoteDeps,
    "lookupFile" | "liveById" | "usableInScope" | "liveRefreshed"
  > & { outcomes: Map<string, ReportCiteOutcome> },
) {
  return createReportFileQuoteResolver({
    ...conversation,
    notCited: deps.notCited,
    pageTexts: deps.pageTexts,
    passagesCovering: deps.passagesCovering,
    passagesOf: (id) => deps.passagesBetween(id, 0, Number.MAX_SAFE_INTEGER),
    citeQuote: (passageId, quote) => deps.citing.citeQuote(passageId, quote),
    ...(deps.citing.citeUnit && {
      citeUnit: (passageId, quote, page, at) =>
        deps.citing.citeUnit?.(passageId, quote, page, at) ?? null,
    }),
    ...(deps.transcriptKeyNow && { transcriptKeyNow: deps.transcriptKeyNow }),
    ...(deps.fileQuotesInParts && { inParts: deps.fileQuotesInParts }),
  });
}
