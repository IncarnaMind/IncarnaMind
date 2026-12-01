import type { MessageKey } from "../../shared/i18n";
import { unreadRecordLines } from "../../shared/unreadFiles";
import { CSV_BYTE_ORDER_MARK, csvRow as row } from "../csv";
import type { Language } from "../language";
import type { CheckRecord } from "./index";
import {
  checkedBy,
  checkersOf,
  KIND_LABELS,
  ORIGIN_LABELS,
  personCheck,
  recordCiteResultLabel,
  resultKey,
  shownSays,
  type Translator,
  translatorFor,
} from "./labels";
import type { RecordCiteItem, RecordDocument, RecordItem } from "./read";
import { type RecordCiteTranslator, recordCiteTranslatorFor } from "./strings";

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
];

function counts(items: readonly RecordItem[], t: Translator): string {
  const byResult = new Map<string, number>();
  for (const item of items) {
    const label = t(resultKey(item));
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

function evidenceCells(
  evidences: readonly RecordDocument[],
  t: Translator,
): (string | number | null)[] {
  if (evidences.length === 0) return [null, null, null, null, null, null];
  const [single] = evidences;
  if (evidences.length === 1 && single) {
    return [
      single.name,
      single.deleted ? t("checkRecord.documentDeleted") : single.file,
      single.size,
      single.sha256,
      single.location,
      single.quote,
    ];
  }
  const join = (values: readonly (string | null)[]) =>
    values.every((value) => value === null) ? null : values.map((value) => value ?? "").join("; ");
  return [
    join(evidences.map((each) => each.name)),
    join(evidences.map((each) => (each.deleted ? t("checkRecord.documentDeleted") : each.file))),
    join(evidences.map((each) => (each.size === null ? null : String(each.size)))),
    join(evidences.map((each) => each.sha256)),
    join(evidences.map((each) => each.location)),
    join(evidences.map((each) => each.quote)),
  ];
}

function itemRow(item: RecordItem, t: Translator): (string | number | null)[] {
  const evidences: RecordDocument[] = [
    ...(item.evidence ? [item.evidence] : []),
    ...(item.kind === "sentence" && item.moreEvidence ? item.moreEvidence : []),
  ];
  return [
    t(KIND_LABELS[item.kind]),
    item.text,
    t(resultKey(item)),
    item.origin ? t(ORIGIN_LABELS[item.origin]) : null,
    ...evidenceCells(evidences, t),
    shownSays(item),
    ...checkerCells(item, t),
    item.kind === "citation" ? personCheck(item.signOff, (at) => at, t) : null,
  ];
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
    evidence?.sha256 ?? null,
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
    ...(record.unread.length === 0
      ? []
      : [[t("unread.heading"), unreadRecordLines(record.unread, t).join("; ")]]),
    [t("checkRecord.summary.sentences"), counts(record.sentences, t) || none],
    [t("checkRecord.summary.citations"), counts(record.citations, t) || none],
    ...(record.recordCites.length === 0
      ? []
      : [[rt("summary.recordCites"), recordCiteCounts(record.recordCites, record.language, t)]]),
    [t("checkRecord.modelNote")],
    [t("checkRecord.note")],
    [t("checkRecord.personNote")],
  ];
  const items = [...record.sentences, ...record.citations].map((item) => itemRow(item, t));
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
