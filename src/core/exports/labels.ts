import { sumComment } from "../../shared/checkedSums";
import { unsupportedReasonText } from "../../shared/claimReason";
import { formatDate } from "../../shared/dates";
import { HEAD_WORDS } from "../../shared/headWords";
import { translate } from "../../shared/i18n";
import { listOf } from "../../shared/i18n/join";
import { changeText } from "../checkRecord/changeWords";
import { recordCiteResultLabel } from "../checkRecord/labels";
import type { Language } from "../language";
import type { FailedSentence, Footnote, RecordCiteComment } from "../mindText";
import type { NotedChange } from "../shownChanges";

export interface ExportLabels {
  question: string;
  notes: string;
  /** A Word file's endnotes' heading after the text (#746): "Endnotes", "尾注". */
  endnotes: string;
  backToText: string;
  unverified: string;
  chart(title: string): string;
  /** With the space that follows it, if any: "Source: ", "数据来源：". */
  chartSources: string;
  /** Between a Chart's sources in its caption: "; ", "；". */
  chartSourcesSeparator: string;
  /** After the last of them, unless it ends a sentence already: ".", "。". */
  chartSourcesEnd: string;
  chartUncited(count: number): string;
  chartCalculated(count: number): string;
  chartCut(rows: number, total: number): string;
  /** A Word file's comment on AI text (#107). */
  aiText: string;
  /** A Word file's comment on a Citation whose check failed: what failed, and the source. */
  failedCheck(footnote: Footnote): string;
  /** A Word file's comment on a sentence whose check isn't good: its result, and why. */
  failedSentence(sentence: FailedSentence): string;
  /** Who made someone's change shown in an export, and when (#734): "Deleted by Priya Nair, 2 Oct 2026". */
  change(change: NotedChange): string;
  /**
   * A calculated figure's note in Numbered (#439): how it was worked out, then each source with
   * the inputs from it. "Calculated: (Revenue 2025 − Revenue 2024) ÷ Revenue 2024 = 20.4%.
   * Revenue 2025 and Revenue 2024: Acme Annual Report 2025, p. 4."
   */
  figureNote(worked: FigureWorked, figure: string, sources: readonly FigureNoteSource[]): string;
  /**
   * A calculated figure whose saved Analysis is gone, written as its value (#2378): "The saved
   * inputs for 300 aren't available, so IncarnaMind writes it as its value."
   */
  figureUnavailable(figure: string): string;
  /** The same note as a parenthetical in an in-text citation style: " (…) ", "（…）". */
  figureUnavailableInText(figure: string): string;
  /** The words before and after a calculated figure's inputs' cluster in a citation style: "calculated from ", "". */
  figureCluster(note: boolean): [before: string, after: string];
  /** A table of contents' heading: "Contents", "目录". */
  contents: string;
  /** The export's language, for inline footnote citation punctuation. */
  language?: Language;
}

/** How a calculated figure was worked out: its formula in words, or the saved Analysis it came from. */
export type FigureWorked =
  | { formula: string }
  | { analysis: string }
  | { cell: string; workbookFormula: string; change: { input: string; value: string }[] | null };

export interface FigureNoteSource {
  inputs: readonly string[];
  source: string;
  unverified: boolean;
}

const FULL_WIDTH_END = /[\u3000-\u303f\uff00-\uffef]$/;

export function exportLabels(language: Language): ExportLabels {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);
  // A comment is read by whoever gets the file, to whom the card's "your Documents" is wrong (#5017).
  const forReader: typeof t = (key, params) =>
    t(
      key === "claim.unsupported.documentsCover" ? "export.comment.sentence.documentsCover" : key,
      params,
    );
  const withPassage = (
    said: string,
    passage: { quote: string | null; source: string } | null,
  ): string => {
    if (!passage) return said;
    const { quote, source } = passage;
    const words = { said: said.replace(/[.。]$/u, ""), source };
    return quote === null
      ? t("export.comment.sentence.placed", words)
      : t("export.comment.sentence.quoted", { ...words, quote });
  };
  return {
    language,
    question: t("export.question"),
    contents: t("export.contents"),
    notes: t("export.html.notes"),
    endnotes: t("editor.endnotes.title"),
    backToText: t("export.html.back"),
    unverified: t("export.unverified"),
    chart: (title) => (title ? t("export.chart.titled", { title }) : t("export.chart")),
    // No space after full-width punctuation (docs/agents/zh-CN.md).
    chartSources: t("export.chart.sources").replace(/[^\u3000-\u303f\uff00-\uffef]$/, "$& "),
    chartSourcesSeparator: t("export.chart.sources.separator"),
    chartSourcesEnd: t("export.chart.sources.end"),
    chartUncited: (count) =>
      count === 1 ? t("export.chart.uncited.one") : t("export.chart.uncited.other", { count }),
    chartCalculated: (count) =>
      count === 1
        ? t("export.chart.calculated.one")
        : t("export.chart.calculated.other", { count }),
    chartCut: (rows, total) => t("export.chart.cut", { rows, total }),
    aiText: t("export.comment.aiText"),
    failedCheck: ({ source, failed }) => {
      if (!failed) return "";
      const said =
        failed.check === "not-found"
          ? failed.quote
            ? t("export.comment.notFound", { source, quote: failed.quote })
            : t("export.comment.notFound.noQuote", { source })
          : t(`export.comment.${failed.check}`, { source });
      return failed.verdict ? `${said}\n${failed.verdict}` : said;
    },
    failedSentence: (sentence) => {
      const citeText = (cite: RecordCiteComment) => {
        const lines = [
          t("export.comment.recordCite.result", {
            raw: cite.raw,
            outcome: recordCiteResultLabel(cite.outcome, language, t),
          }),
        ];
        if (cite.source) lines.push(cite.source);
        if (cite.passage) {
          lines.push(t("export.comment.recordCite.passage", { passage: cite.passage }));
        }
        if (cite.covered && cite.uncovered) {
          lines.push(
            t("claim.recordCites.covered", {
              covered: cite.covered,
              uncovered: cite.uncovered,
            }),
          );
        } else if (cite.covered) {
          lines.push(t("claim.recordCites.covers", { covered: cite.covered }));
        } else if (cite.uncovered) {
          lines.push(t("claim.recordCites.doesNotCover", { uncovered: cite.uncovered }));
        }
        if (cite.candidates.length > 0) {
          lines.push(
            t("export.comment.recordCite.candidates", {
              candidates: cite.candidates.join(t("export.parts.separator")),
            }),
          );
        }
        if (cite.nearby) lines.push(t("export.comment.recordCite.nearby", cite.nearby));
        return lines.join("\n");
      };
      const done = (overall: string) =>
        [
          sentence.inNote
            ? t(
                sentence.inEndnote
                  ? "export.comment.sentence.inEndnote"
                  : "export.comment.sentence.inNote",
                { sentence: sentence.inNote },
              )
            : "",
          sentence.sums ? sumComment(t, sentence) : "",
          overall,
          sentence.change ? changeText(sentence.change.sentence, sentence.change.change, t) : "",
          ...(sentence.recordCites ?? []).map(citeText),
        ]
          .filter((text) => text !== "")
          .join("\n");
      if (sentence.check === "record-cites" || sentence.check === "sums") return done("");
      if (sentence.check === "needs-recheck") {
        return done(t(`export.comment.sentence.needs-recheck.${sentence.why}`));
      }
      if (sentence.check === "cited-case-unchecked") {
        return done(t("export.comment.sentence.citedCaseUnchecked"));
      }
      if (sentence.check === "own-workings") {
        return done(t("export.comment.sentence.ownWorkings"));
      }
      if (sentence.check === "contradicted") {
        const said = sentence.says
          ? t("export.comment.sentence.contradicted", { says: sentence.says })
          : sentence.worked
            ? t(
                sentence.worked.relation
                  ? `export.comment.sentence.contradicted.worked.${sentence.worked.relation}`
                  : "export.comment.sentence.contradicted.worked",
                sentence.worked,
              )
            : t("export.comment.sentence.contradicted.plain");
        return done(withPassage(said, sentence.quoted));
      }
      if (sentence.named) {
        const { word, why } = sentence.named;
        const verdict = t(HEAD_WORDS[word]);
        const reason = unsupportedReasonText(forReader, language, why, false, true);
        return done(
          withPassage(
            reason ? t("export.comment.sentence.verdict", { verdict, reason }) : verdict,
            sentence.quoted,
          ),
        );
      }
      if (sentence.nearest) {
        return done(t("export.comment.sentence.unsupported.differs", sentence.nearest));
      }
      if (sentence.covers) {
        return done(t("export.comment.sentence.unsupported.covers", sentence.covers));
      }
      if (sentence.citations) {
        const { count, ...part } = sentence.citations;
        return done(
          t(
            count === 1
              ? "export.comment.sentence.unsupported.citation"
              : "export.comment.sentence.unsupported.citations",
            part,
          ),
        );
      }
      if (sentence.unconfirmed) {
        return done(
          sentence.reason
            ? t("export.comment.sentence.unsupported.notConfirmed.reason", {
                reason: sentence.reason,
              })
            : t("export.comment.sentence.unsupported.notConfirmed"),
        );
      }
      if (!sentence.notFound) {
        return done(
          withPassage(
            sentence.reason
              ? t("export.comment.sentence.unsupported.reason", { reason: sentence.reason })
              : t("export.comment.sentence.unsupported.plain"),
            sentence.quoted,
          ),
        );
      }
      return done(t("export.comment.sentence.notFound"));
    },
    change: ({ kind, pending }) => {
      const author =
        pending.by === undefined
          ? t("export.change.incarnaMind")
          : pending.by || t("export.change.someone");
      // The day the Word file names, not the day it falls on here: Word writes its own clock's time.
      const date = pending.at ? formatDate(pending.at, language, { timeZone: "UTC" }) : "";
      const key = (
        {
          insert: "export.change.inserted",
          delete: "export.change.deleted",
          replace: "export.change.replaced",
        } as const
      )[kind];
      return date ? t(key, { author, date }) : t(`${key}.noDate`, { author });
    },
    figureNote: (worked, figure, sources) =>
      [
        "formula" in worked
          ? t("export.figure.calculated", { formula: worked.formula, figure })
          : "analysis" in worked
            ? t("export.figure.analysis", { title: worked.analysis, figure })
            : worked.change
              ? t("export.figure.whatIf", {
                  cell: worked.cell,
                  formula: worked.workbookFormula,
                  changes: listOf(
                    worked.change.map((change) =>
                      t("export.figure.whatIfChange", {
                        input: change.input,
                        value: change.value,
                      }),
                    ),
                    language,
                  ),
                  figure,
                })
              : t("export.figure.workbook", {
                  cell: worked.cell,
                  formula: worked.workbookFormula,
                  figure,
                }),
        ...sources.map(({ inputs, source, unverified }) =>
          t("export.figure.inputs", {
            inputs: listOf(inputs, language),
            source: unverified ? `${source} ${t("export.unverified")}` : source,
          }),
        ),
      ].reduce((text, sentence) =>
        // No space after full-width punctuation (docs/agents/zh-CN.md).
        FULL_WIDTH_END.test(text) ? text + sentence : `${text} ${sentence}`,
      ),
    figureUnavailable: (figure) => t("export.figure.unavailable", { figure }),
    figureUnavailableInText: (figure) =>
      language === "zh-CN"
        ? `（${t("export.figure.unavailable", { figure }).replace(/。$/, "")}）`
        : ` (${t("export.figure.unavailable", { figure }).replace(/\.$/, "")})`,
    figureCluster: (note) => {
      const [before = "", after = ""] = t(
        note ? "export.figure.cluster.note" : "export.figure.cluster",
        { cluster: "\u0000" },
      ).split("\u0000");
      return [before, after];
    },
  };
}
