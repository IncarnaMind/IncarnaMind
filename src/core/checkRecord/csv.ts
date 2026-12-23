import type { MessageKey } from "../../shared/i18n";
import { CSV_BYTE_ORDER_MARK, csvRow as row } from "../csv";
import type { Language } from "../language";
import type { CheckRecord } from "./index";
import {
  checkedBy,
  checkersOf,
  KIND_LABELS,
  ORIGIN_LABELS,
  partCheckerOf,
  personCheck,
  recordCiteResultLabel,
  resultText,
  shownSays,
  type Translator,
  translatorFor,
} from "./labels";
import type { RecordCiteItem, RecordDocument, RecordItem, SentencePartItem } from "./read";
import { type RecordCiteTranslator, recordCiteTranslatorFor } from "./strings";
import { unreadRows } from "./unread";

const COLUMNS: readonly MessageKey[] = [
  "checkRecord.column.kind",
  "checkRecord.column.sentence",
  "checkRecord.column.result",
  "checkRecord.column.text",
  "checkRecord.column.document",
  "checkRecord.column.file",
  "checkRecord.column.size",
  "checkRecord.column.sha256",
  "checkRecord.column.location",
  "checkRecord.column.quote",
  "checkRecord.column.says",
  "checkRecord.column.model",
  "checkRecord.column.service",
  "checkRecord.column.checked",
  "checkRecord.column.person",
  "checkRecord.column.sentenceNumber",
];

function counts(items: readonly RecordItem[], t: Translator): string {
  const byResult = new Map<string, number>();
  for (const item of items) {
    const label = resultText(item, t);
    byResult.set(label, (byResult.get(label) ?? 0) + 1);
  }
  return [...byResult].map(([label, number]) => `${label} ${number}`).join("; ");
}

function recordCiteCounts(
  items: readonly RecordCiteItem[],
  language: Language,
  t: Translator,
): string {
  const byResult = new Map<string, number>();
  for (const item of items) {
    const label = recordCiteResultLabel(item.outcome, language, t);
    byResult.set(label, (byResult.get(label) ?? 0) + 1);
  }
  return [...byResult].map(([label, number]) => `${label} ${number}`).join("; ");
}

/** Each checker's model, service and time, in the same order in each column (#1667). */
function checkerCells(item: RecordItem, t: Translator): (string | null)[] {
  const checkers = checkersOf(item, t);
  if (checkers.length === 0) return [null, null, null];
  const column = (values: (string | null)[]) =>
    values.every((value) => value === null) ? null : values.map((value) => value ?? "").join("; ");
  return [
    column(checkers.map((by) => by.name)),
    column(checkers.map((by) => by.place)),
    item.kind === "sentence" ? column(checkers.map((by) => by.at)) : null,
  ];
}

const versionsOf = ({ sha256, sha256Now }: RecordDocument, t: Translator) =>
  sha256Now ? `${sha256}; ${t("checkRecord.readsTheSame")} ${sha256Now}` : sha256;

function evidenceCells(evidence: RecordDocument | null, t: Translator): (string | number | null)[] {
  if (!evidence) return [null, null, null, null, null, null];
  return [
    evidence.name,
    evidence.deleted ? t("checkRecord.documentDeleted") : evidence.file,
    evidence.size,
    versionsOf(evidence, t),
    evidence.location,
    evidence.quote,
  ];
}

function passageRow(
  text: string,
  evidence: RecordDocument,
  sentenceNumber: number,
  t: Translator,
  resultLabel: string | null = null,
): (string | number | null)[] {
  return [
    t(KIND_LABELS.passage),
    text,
    resultLabel,
    null,
    ...evidenceCells(evidence, t),
    null,
    null,
    null,
    null,
    null,
    sentenceNumber,
  ];
}

function partRows(
  part: SentencePartItem,
  origin: string | null,
  sentenceNumber: number,
  t: Translator,
): (string | number | null)[][] {
  const kind = t(KIND_LABELS.part);
  const result = t(part.resultKey);
  const by = partCheckerOf(part.check, t);
  const rows: (string | number | null)[][] = [
    [
      kind,
      part.text,
      result,
      origin,
      ...evidenceCells(part.evidence, t),
      part.supported ? null : part.says,
      by?.name ?? null,
      by?.place ?? null,
      by?.at ?? null,
      null,
      sentenceNumber,
    ],
  ];
  for (const extra of part.moreEvidence ?? []) {
    rows.push(passageRow(part.text, extra, sentenceNumber, t));
  }
  return rows;
}

function itemRows(
  item: RecordItem,
  sentenceNumber: number | null,
  t: Translator,
): (string | number | null)[][] {
  const kind = t(KIND_LABELS[item.kind]);
  const result = resultText(item, t);
  const origin = item.origin ? t(ORIGIN_LABELS[item.origin]) : null;
  const text = item.line ?? item.text;
  const rows: (string | number | null)[][] = [
    [
      kind,
      text,
      result,
      origin,
      ...evidenceCells(item.evidence, t),
      [item.kind === "sentence" ? item.gap : null, shownSays(item)].filter(Boolean).join("\n") ||
        null,
      ...checkerCells(item, t),
      item.kind === "citation" ? personCheck(item.signOff, (at) => at, t) : null,
      sentenceNumber,
    ],
  ];
  if (item.kind === "sentence" && sentenceNumber !== null) {
    for (const extra of item.moreEvidence ?? []) {
      rows.push(passageRow(text, extra, sentenceNumber, t));
    }
    for (const replaced of item.replaced ?? []) {
      rows.push(passageRow(text, replaced, sentenceNumber, t, t("claim.group.replaced")));
    }
    for (const part of item.parts ?? []) {
      rows.push(...partRows(part, origin, sentenceNumber, t));
    }
  }
  return rows;
}

function recordCiteColumns(t: Translator, rt: RecordCiteTranslator): string[] {
  return [
    rt("recordCites.column.cite"),
    t("checkRecord.column.sentence"),
    t("checkRecord.column.result"),
    t("checkRecord.column.text"),
    t("checkRecord.column.document"),
    t("checkRecord.column.file"),
    t("checkRecord.column.size"),
    t("checkRecord.column.sha256"),
    t("checkRecord.column.location"),
    rt("recordCites.column.passage"),
    rt("recordCites.column.covered"),
    rt("recordCites.column.uncovered"),
    rt("recordCites.column.candidates"),
    rt("recordCites.column.nearbyLocation"),
    rt("recordCites.column.nearbyPassage"),
    t("checkRecord.column.model"),
    t("checkRecord.column.service"),
    t("checkRecord.column.checked"),
  ];
}

function recordCiteRow(
  item: RecordCiteItem,
  language: Language,
  t: Translator,
): (string | number | null)[] {
  const by = checkedBy(item, t);
  const { evidence, nearby } = item;
  return [
    item.raw,
    item.sentence,
    recordCiteResultLabel(item.outcome, language, t),
    t(ORIGIN_LABELS[item.origin]),
    evidence?.name ?? null,
    evidence?.deleted ? t("checkRecord.documentDeleted") : (evidence?.file ?? null),
    evidence?.size ?? null,
    evidence ? versionsOf(evidence, t) : null,
    evidence?.location ?? null,
    evidence?.quote ?? null,
    item.covered,
    item.uncovered,
    item.candidates.length > 0
      ? item.candidates.map((candidate) => candidate.name).join("; ")
      : null,
    nearby?.location ?? null,
    nearby?.passage ?? null,
    by?.name ?? null,
    by?.place ?? null,
    item.check?.at ?? null,
  ];
}

/**
 * A record as CSV, for the User's own records: the summary, one row for each checked sentence
 * and Citation, then a separate table of record cites when it has any. UTF-8 with a byte order
 * mark so spreadsheets read Chinese, and times in ISO 8601 UTC, which no setting changes.
 */
export function renderCsv(record: CheckRecord): string {
  const t = translatorFor(record.language);
  const rt = recordCiteTranslatorFor(record.language);
  const none = t("checkRecord.summary.none");
  const summary = [
    [t("checkRecord.title", { name: record.mind })],
    [t("checkRecord.summary.exportedUtc"), record.exportedAt],
    [t("checkRecord.summary.folder"), record.searched.join("; ") || none],
    [
      t("checkRecord.summary.localMode"),
      t(record.localMode ? "checkRecord.summary.on" : "checkRecord.summary.off"),
    ],
    [t("checkRecord.summary.models"), record.models.join("; ") || none],
    ...unreadRows(record, t).map(([label, values]) => [label, values.join("; ")]),
    [t("checkRecord.summary.sentences"), counts(record.sentences, t) || none],
    [t("checkRecord.summary.citations"), counts(record.citations, t) || none],
    ...(record.recordCites.length === 0
      ? []
      : [[rt("summary.recordCites"), recordCiteCounts(record.recordCites, record.language, t)]]),
    [t("checkRecord.modelNote")],
    [t("checkRecord.note")],
    [t("checkRecord.personNote")],
  ];
  const items = [
    ...record.sentences.flatMap((item, index) => itemRows(item, index + 1, t)),
    ...record.citations.flatMap((item) => itemRows(item, null, t)),
  ];
  const recordCiteLines =
    record.recordCites.length === 0
      ? []
      : [
          "",
          row([rt("recordCites.heading", String(record.recordCites.length))]),
          row(recordCiteColumns(t, rt)),
          ...record.recordCites.map((item) => row(recordCiteRow(item, record.language, t))),
        ];
  const lines = [
    ...summary.map(row),
    "",
    row(COLUMNS.map((key) => t(key))),
    ...items.map(row),
    ...recordCiteLines,
  ];
  return `${CSV_BYTE_ORDER_MARK}${lines.join("\r\n")}\r\n`;
}
