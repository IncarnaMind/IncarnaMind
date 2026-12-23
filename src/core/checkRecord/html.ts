import { citedLocation, type LiveDocument } from "../../shared/citations";
import { differenceText, figurePlaceText, sourceValueText } from "../../shared/figureSchedule";
import { translate } from "../../shared/i18n";
import { sentWords } from "../../shared/sentWords";
import { escapeHtml } from "../exports/escapeHtml";
import { figureReason, statusWord } from "../exports/figureScheduleBook";
import type { Language } from "../language";
import type { CheckRecord } from "./index";
import {
  checkersOf,
  formatChecker,
  KIND_LABELS,
  ORIGIN_LABELS,
  partCheckerOf,
  personCheck,
  recordCiteResultLabel,
  recordTime,
  resultText,
  shownSays,
  type Translator,
  translatorFor,
} from "./labels";
import type { RecordCiteItem, RecordDocument, RecordItem, SentencePartItem } from "./read";
import { shapeOf } from "./shapes";
import { recordCiteTranslatorFor } from "./strings";
import { unreadRows } from "./unread";
import type { RecordFigureRow } from "./wallGate";

const shortHash = (sha256: string) => `${sha256.slice(0, 4)}…${sha256.slice(-4)}`;

interface RenderContext {
  t: Translator;
  number: (value: number) => string;
  language: Language;
}

const detail = (label: string, html: string) =>
  `<p class="record-detail"><span class="record-label">${escapeHtml(label)}</span> ${html}</p>`;

function evidenceDetails(
  evidence: RecordDocument | null,
  passageLabel: string,
  fullHash: boolean,
  { t, number }: RenderContext,
  documentLabel = t("checkRecord.column.document"),
): { document: string | null; passage: string | null; file: string | null } {
  const where = evidence
    ? [evidence.name, evidence.location].filter((part) => part !== null && part !== "")
    : [];
  const file = evidence
    ? [
        evidence.deleted ? t("checkRecord.documentDeleted") : evidence.file,
        evidence.size === null ? null : t("checkRecord.bytes", { count: number(evidence.size) }),
      ]
        .filter((part) => part !== null)
        .map(escapeHtml)
    : [];
  const hashCode = (sha256: string) =>
    `<code class="record-hash">${escapeHtml(fullHash ? sha256 : shortHash(sha256))}</code>`;
  const hash = evidence?.sha256
    ? [
        `SHA-256 ${hashCode(evidence.sha256)}`,
        ...(evidence.sha256Now
          ? [`${escapeHtml(t("checkRecord.readsTheSame"))} ${hashCode(evidence.sha256Now)}`]
          : []),
      ]
    : [];
  return {
    document: evidence
      ? detail(documentLabel, escapeHtml(where.join(t("export.citation.separator"))))
      : null,
    passage: evidence?.quote ? detail(passageLabel, `“${escapeHtml(evidence.quote)}”`) : null,
    file:
      file.length + hash.length > 0
        ? detail(t("checkRecord.column.file"), [...file, ...hash].join(" · "))
        : null,
  };
}

function checkerDetails(
  item: RecordItem | RecordCiteItem,
  { t, language }: RenderContext,
): string | null {
  const checkers = checkersOf(item, t).map((by) =>
    detail(
      t("checkRecord.checkedBy"),
      [
        escapeHtml(formatChecker(by, t)),
        ...(by.at ? [escapeHtml(recordTime(by.at, language, t))] : []),
      ].join(" · "),
    ),
  );
  return checkers.length > 0 ? checkers.join("") : null;
}

const present = (values: readonly (string | null)[]): string[] =>
  values.filter((value) => value !== null);

/**
 * A record as HTML to print as a PDF (see `renderPrintHtml`): the summary, then each checked
 * sentence, Citation and record cite as a block that stays whole on its page. Everything from
 * the Mind and its Documents is escaped: the page shows text, never markup it was given.
 */
export function renderRecordHtml(record: CheckRecord, userName: string | null = null): string {
  const { language } = record;
  const t = translatorFor(language);
  const rt = recordCiteTranslatorFor(language);
  const number = new Intl.NumberFormat(language === "zh-CN" ? "zh-CN" : "en").format;
  const none = t("checkRecord.summary.none");

  const count = (items: readonly RecordItem[]) => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const label = resultText(item, t);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts].map(([label, total]) => `${label} ${number(total)}`).join(" · ") || none;
  };
  const recordCiteCount = (items: readonly RecordCiteItem[]) => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const label = recordCiteResultLabel(item.outcome, language, t);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts].map(([label, total]) => `${label} ${number(total)}`).join(" · ") || none;
  };
  const lines = (values: readonly string[]) => (values.length > 0 ? values : [none]);
  const summary: [string, readonly string[]][] = [
    [t("checkRecord.summary.mind"), [record.mind]],
    [t("checkRecord.summary.exported"), [recordTime(record.exportedAt, language, t)]],
    [t("checkRecord.summary.folder"), lines(record.searched)],
    [
      t("checkRecord.summary.localMode"),
      [t(record.localMode ? "checkRecord.summary.on" : "checkRecord.summary.off")],
    ],
    [t("checkRecord.summary.models"), lines(record.models)],
    ...unreadRows(record, t),
    [t("checkRecord.summary.sentences"), [count(record.sentences)]],
    [t("checkRecord.summary.citations"), [count(record.citations)]],
    ...(record.recordCites.length === 0
      ? []
      : [
          [rt("summary.recordCites"), [recordCiteCount(record.recordCites)]] as [
            string,
            readonly string[],
          ],
        ]),
  ];

  const item = (each: RecordItem) => renderItem(each, { t, number, language });

  const section = (heading: string, items: readonly RecordItem[], empty: string) =>
    [
      `<h2>${escapeHtml(heading)}</h2>`,
      ...(items.length === 0 ? [`<p>${escapeHtml(empty)}</p>`] : items.map(item)),
    ].join("");

  return [
    `<h1 class="mind-title">${escapeHtml(t("checkRecord.title", { name: record.mind }))}</h1>`,
    `<table class="record-summary">${summary
      .map(
        ([label, values]) =>
          `<tr><th scope="row">${escapeHtml(label)}</th><td>${values
            .map((value) => `<div>${escapeHtml(value)}</div>`)
            .join("")}</td></tr>`,
      )
      .join("")}</table>`,
    `<p class="record-note">${escapeHtml(t("checkRecord.modelNote"))}</p>`,
    `<p class="record-note">${escapeHtml(t("checkRecord.personNote"))}</p>`,
    section(
      t("checkRecord.sentences.heading", { count: number(record.sentences.length) }),
      record.sentences,
      t("checkRecord.sentences.none"),
    ),
    section(
      t("checkRecord.citations.heading", { count: number(record.citations.length) }),
      record.citations,
      t("checkRecord.citations.none"),
    ),
    ...(record.recordCites.length === 0
      ? []
      : [
          `<h2>${escapeHtml(rt("recordCites.heading", number(record.recordCites.length)))}</h2>`,
          ...record.recordCites.map((each) => renderRecordCiteItem(each, { t, number, language })),
        ]),
    ...(record.figures.length > 0
      ? [renderFigures(record.figures, language, record.documents, userName)]
      : []),
  ].join("");
}

const FIGURE_SHAPES: Readonly<Record<string, RecordItem["result"]>> = {
  supported: "found",
  "not-checked": "notChecked",
  checking: "notChecked",
  "needs-recheck": "needsRecheck",
  contradicted: "contradicted",
  "own-view": "ownView",
};

/** The Figure schedule's rows, as its workbook has them (#1932), already wall-gated in `build`. */
function renderFigures(
  rows: readonly RecordFigureRow[],
  language: Language,
  documents: readonly LiveDocument[],
  userName: string | null,
): string {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);
  const sent = sentWords(language, userName);
  const cell = (main: string, under = "") =>
    `<td><div>${escapeHtml(main || "—")}</div>${under ? `<div class="record-label">${escapeHtml(under)}</div>` : ""}</td>`;
  const body = rows
    .map((row) => {
      const withheld = "withheldDocument" in row;
      const unchecked = row.shown.state === "not-checked" || row.shown.state === "checking";
      const hideSource = unchecked || withheld;
      const citation = hideSource ? null : (row.sourceInput?.citation ?? row.source ?? null);
      const shape = shapeOf(FIGURE_SHAPES[row.shown.state] ?? "unsupported");
      const reasonText = hideSource ? "" : figureReason(row, language);
      return `<tr>${[
        `<td>${row.number}</td>`,
        cell(`${row.calculated ? "= " : ""}${row.reading.chars}`, figurePlaceText(row, language)),
        cell(hideSource ? "" : (sourceValueText(row) ?? "")),
        cell(
          withheld ? (row.withheldDocument ?? "") : (citation?.documentName ?? ""),
          citation ? (citedLocation(citation, sent, documents) ?? "") : "",
        ),
        cell(hideSource ? "" : (differenceText(row, language) ?? "")),
        `<td><div><span class="record-shape">${shape}</span><b>${escapeHtml(t(statusWord(row)))}</b></div>${
          reasonText ? `<div class="record-label">${escapeHtml(reasonText)}</div>` : ""
        }</td>`,
        cell(personCheck(row.signOff, (moment) => recordTime(moment, language, t), t) ?? ""),
      ].join("")}</tr>`;
    })
    .join("");
  const head = [
    "№",
    t("figures.figure"),
    t("figures.sourceValue"),
    t("figures.export.documentPlace"),
    t("figures.difference"),
    t("figures.status"),
    t("checkRecord.column.person"),
  ];
  return [
    `<h2>${escapeHtml(t("figures.export.recordHeading"))}</h2>`,
    `<table class="record-figures"><thead><tr>${head.map((label) => `<th scope="col">${escapeHtml(label)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table>`,
  ].join("");
}

const extraDetails = (
  docs: readonly RecordDocument[] | undefined,
  quoteLabel: string,
  context: RenderContext,
  documentLabel?: string,
) =>
  (docs ?? []).flatMap((doc) => {
    const details = evidenceDetails(doc, quoteLabel, false, context, documentLabel);
    return [details.document, details.passage, details.file];
  });

function renderPart(part: SentencePartItem, context: RenderContext): string {
  const { t, language } = context;
  const quoteLabel = t("checkRecord.column.quote");
  const source = evidenceDetails(part.evidence, quoteLabel, false, context);
  const more = extraDetails(part.moreEvidence, quoteLabel, context);
  const by = partCheckerOf(part.check, t);
  const checked = by
    ? detail(
        t("checkRecord.checkedBy"),
        [
          escapeHtml(formatChecker(by, t)),
          ...(by.at ? [escapeHtml(recordTime(by.at, language, t))] : []),
        ].join(" · "),
      )
    : null;
  const says = part.supported ? null : part.says;
  return [
    '<li class="record-part">',
    `<p class="record-detail"><b>${escapeHtml(t(part.resultKey))}</b> · ${escapeHtml(t(KIND_LABELS.part))} · ${escapeHtml(part.text)}</p>`,
    ...present([
      source.document,
      source.passage,
      says ? detail(t("checkRecord.column.says"), escapeHtml(says)) : null,
      source.file,
      ...more,
      checked,
    ]),
    "</li>",
  ].join("");
}

function renderItem(each: RecordItem, context: RenderContext): string {
  const { t, language } = context;
  const quoteLabel = t("checkRecord.column.quote");
  const source = evidenceDetails(each.evidence, quoteLabel, false, context);
  const more = each.kind === "sentence" ? extraDetails(each.moreEvidence, quoteLabel, context) : [];
  const replaced =
    each.kind === "sentence"
      ? extraDetails(each.replaced, quoteLabel, context, t("claim.group.replaced"))
      : [];
  const parts =
    each.kind === "sentence" && each.parts && each.parts.length > 0
      ? `<ul class="record-parts">${each.parts.map((part) => renderPart(part, context)).join("")}</ul>`
      : null;
  const says = shownSays(each);
  const person =
    each.kind === "citation"
      ? personCheck(each.signOff, (moment) => recordTime(moment, language, t), t)
      : null;
  return [
    '<div class="record-item">',
    ...(each.text ? [`<p class="record-text">${escapeHtml(each.text)}</p>`] : []),
    `<p class="record-result"><span class="record-shape">${shapeOf(each.result)}</span><b>${escapeHtml(resultText(each, t))}</b> · ${escapeHtml(t(KIND_LABELS[each.kind]))}${each.origin ? ` · ${escapeHtml(t(ORIGIN_LABELS[each.origin]))}` : ""}</p>`,
    ...present([
      source.document,
      source.passage,
      says ? detail(t("checkRecord.column.says"), escapeHtml(says)) : null,
      source.file,
      ...more,
      ...replaced,
      parts,
      checkerDetails(each, context),
      person ? detail(t("checkRecord.column.person"), escapeHtml(person)) : null,
    ]),
    "</div>",
  ].join("");
}

function renderRecordCiteItem(each: RecordCiteItem, context: RenderContext): string {
  const { t, language } = context;
  const rt = recordCiteTranslatorFor(language);
  const source = evidenceDetails(each.evidence, rt("recordCites.column.passage"), true, context);
  const candidates =
    each.candidates.length === 0
      ? null
      : detail(
          rt("recordCites.column.candidates"),
          escapeHtml(
            each.candidates.map((candidate) => candidate.name).join(t("export.parts.separator")),
          ),
        );
  return [
    '<div class="record-item record-cite">',
    `<p class="record-text">${escapeHtml(each.raw)}</p>`,
    `<p class="record-result"><span class="record-shape">${shapeOf(each.outcome)}</span><b>${escapeHtml(recordCiteResultLabel(each.outcome, language, t))}</b> · ${escapeHtml(rt("recordCites.kind"))} · ${escapeHtml(t(ORIGIN_LABELS[each.origin]))}</p>`,
    ...present([
      detail(t("checkRecord.column.sentence"), escapeHtml(each.sentence)),
      source.document,
      source.passage,
      each.covered === null
        ? null
        : detail(rt("recordCites.column.covered"), escapeHtml(each.covered)),
      each.uncovered === null
        ? null
        : detail(rt("recordCites.column.uncovered"), escapeHtml(each.uncovered)),
      candidates,
      source.file,
      each.nearby?.location
        ? detail(rt("recordCites.column.nearbyLocation"), escapeHtml(each.nearby.location))
        : null,
      each.nearby
        ? detail(rt("recordCites.column.nearbyPassage"), `“${escapeHtml(each.nearby.passage)}”`)
        : null,
      checkerDetails(each, context),
    ]),
    "</div>",
  ].join("");
}
