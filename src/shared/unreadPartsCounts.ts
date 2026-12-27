import type { UnreadFile } from "../core/api";
import type { MessageKey, MessageParams } from "./i18n";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/**
 * What workbooks, CSVs and other files left unread, counted, for an export that doesn't name files
 * (#740, #3962, #4032).
 */
export function unreadPartsCounts(files: readonly UnreadFile[], t: Translate): string[] {
  let hidden = 0;
  let sheetCut = 0;
  let fileCut = 0;
  let characters = 0;
  let encodings = 0;
  let inside = 0;
  let damaged = 0;
  let chartSheets = 0;
  let notWorked = 0;
  let hiddenText = 0;
  let headers = 0;
  let footers = 0;
  let slideFooters = 0;
  for (const file of files) {
    if (!file.parts) continue;
    hidden += file.parts.hiddenSheets.length;
    for (const each of file.parts.rowsCut) {
      if (each.sheet === "") fileCut += 1;
      else sheetCut += 1;
    }
    sheetCut += file.parts.sheetsNotRead.length;
    damaged += file.parts.damagedSheets?.length ?? 0;
    chartSheets += file.parts.chartSheets?.length ?? 0;
    if ((file.parts.notWorkedFormulas ?? 0) > 0) notWorked += 1;
    if (file.parts.hiddenText) hiddenText += 1;
    if (file.parts.headers) headers += 1;
    if (file.parts.footers) footers += 1;
    if (file.parts.slideFooters) slideFooters += 1;
    if (file.parts.characters) characters += 1;
    else if (file.parts.encoding) encodings += 1;
    inside += (file.parts.attachments?.length ?? 0) + (file.parts.embedded?.length ?? 0);
  }
  return [
    ...(characters > 0
      ? [
          t(
            characters === 1
              ? "unread.parts.charactersCount.one"
              : "unread.parts.charactersCount.other",
            { count: characters },
          ),
        ]
      : []),
    ...(encodings > 0
      ? [
          t(
            encodings === 1 ? "unread.parts.encodingCount.one" : "unread.parts.encodingCount.other",
            { count: encodings },
          ),
        ]
      : []),
    ...(inside > 0
      ? [
          t(inside === 1 ? "unread.parts.insideCount.one" : "unread.parts.insideCount.other", {
            count: inside,
          }),
        ]
      : []),
    ...(hiddenText > 0
      ? [
          t(
            hiddenText === 1
              ? "unread.parts.hiddenTextCount.one"
              : "unread.parts.hiddenTextCount.other",
            { count: hiddenText },
          ),
        ]
      : []),
    ...(headers > 0
      ? [
          t(headers === 1 ? "unread.parts.headersCount.one" : "unread.parts.headersCount.other", {
            count: headers,
          }),
        ]
      : []),
    ...(footers > 0
      ? [
          t(footers === 1 ? "unread.parts.footersCount.one" : "unread.parts.footersCount.other", {
            count: footers,
          }),
        ]
      : []),
    ...(slideFooters > 0
      ? [
          t(
            slideFooters === 1
              ? "unread.parts.slideFootersCount.one"
              : "unread.parts.slideFootersCount.other",
            { count: slideFooters },
          ),
        ]
      : []),
    ...(notWorked > 0
      ? [
          t(
            notWorked === 1
              ? "unread.parts.notWorkedCount.one"
              : "unread.parts.notWorkedCount.other",
            { count: notWorked },
          ),
        ]
      : []),
    ...(hidden > 0
      ? [
          t(hidden === 1 ? "unread.parts.hidden.one" : "unread.parts.hidden.other", {
            count: hidden,
          }),
        ]
      : []),
    ...(chartSheets > 0
      ? [
          t(
            chartSheets === 1
              ? "unread.parts.chartSheetsCount.one"
              : "unread.parts.chartSheetsCount.other",
            { count: chartSheets },
          ),
        ]
      : []),
    ...(sheetCut > 0
      ? [
          t(sheetCut === 1 ? "unread.parts.rowsCount.one" : "unread.parts.rowsCount.other", {
            count: sheetCut,
          }),
        ]
      : []),
    ...(fileCut > 0
      ? [
          t(fileCut === 1 ? "unread.parts.fileRowsCount.one" : "unread.parts.fileRowsCount.other", {
            count: fileCut,
          }),
        ]
      : []),
    ...(damaged > 0
      ? [
          t(damaged === 1 ? "unread.parts.damagedCount.one" : "unread.parts.damagedCount.other", {
            count: damaged,
          }),
        ]
      : []),
  ];
}
