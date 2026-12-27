import type { UnreadParts } from "../core/api";
import { isRecord } from "../core/errors";
import type { MessageKey, MessageParams } from "./i18n";

type Translate = (key: MessageKey, params?: MessageParams) => string;

const NAMED_PARTS = 3;

const withThousandSeparators = (number: number) =>
  String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

const namesText = (names: readonly string[], t: Translate): string => {
  const shown = names.slice(0, NAMED_PARTS).map((name) => `“${name}”`);
  const more = names.length - shown.length;
  return [...shown, ...(more > 0 ? [t("unread.more", { count: more })] : [])].join(
    t("unread.parts.names.separator"),
  );
};

/** Human-readable display name for a stored text encoding label (#4032). */
const ENCODING_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "utf-8": "UTF-8",
  "utf-16le": "UTF-16LE",
  "utf-16be": "UTF-16BE",
  gb18030: "GB18030",
  shift_jis: "Shift-JIS",
  big5: "Big5",
  "euc-jp": "EUC-JP",
  "euc-kr": "EUC-KR",
  "windows-1250": "Windows-1250",
  "windows-1251": "Windows-1251",
  "windows-1252": "Windows-1252",
  "windows-1253": "Windows-1253",
  "windows-1254": "Windows-1254",
  "windows-1255": "Windows-1255",
  "windows-1256": "Windows-1256",
  "windows-1257": "Windows-1257",
  "windows-1258": "Windows-1258",
  "windows-874": "Windows-874",
  "iso-8859-15": "ISO-8859-15",
  "koi8-r": "KOI8-R",
};

export function encodingDisplayName(encoding: string): string {
  return ENCODING_DISPLAY_NAMES[encoding.toLowerCase()] ?? encoding.toUpperCase();
}

/**
 * What of a Document wasn't read: a workbook's hidden sheets, chart sheets, unworked formulas and
 * cut rows (#740); a text's unreadable characters or uncertain encoding; a PDF's attached files;
 * a Word file's embedded files, hidden text and unread headers (#4032); and a deck's slide footers.
 */
export function unreadPartsText(
  parts: UnreadParts,
  t: Translate,
  options?: { linked?: boolean },
): string {
  const segments: string[] = [];
  if (parts.characters) {
    segments.push(t(options?.linked ? "unread.parts.charactersLinked" : "unread.parts.characters"));
  } else if (parts.encoding) {
    segments.push(
      t(options?.linked ? "unread.parts.encodingLinked" : "unread.parts.encoding", {
        encoding: encodingDisplayName(parts.encoding),
      }),
    );
  }
  const attachments = parts.attachments ?? [];
  if (attachments.length > 0) {
    segments.push(
      t(
        attachments.length === 1
          ? "unread.parts.attachments.one"
          : "unread.parts.attachments.other",
        { names: namesText(attachments, t) },
      ),
    );
  }
  const embedded = parts.embedded ?? [];
  if (embedded.length > 0) {
    segments.push(
      t(embedded.length === 1 ? "unread.parts.embedded.one" : "unread.parts.embedded.other", {
        names: namesText(embedded, t),
      }),
    );
  }
  if (parts.hiddenText) segments.push(t("unread.parts.hiddenText"));
  if (parts.headers) segments.push(t("unread.parts.headers"));
  if (parts.footers) segments.push(t("unread.parts.footers"));
  if (parts.slideFooters) segments.push(t("unread.parts.slideFooters"));
  if ((parts.notWorkedFormulas ?? 0) > 0) {
    const count = parts.notWorkedFormulas ?? 0;
    segments.push(
      t(count === 1 ? "unread.parts.notWorked.one" : "unread.parts.notWorked.other", {
        count: withThousandSeparators(count),
      }),
    );
  }
  if (parts.hiddenSheets.length > 0) {
    segments.push(
      t(
        parts.hiddenSheets.length === 1
          ? "unread.parts.hiddenNames.one"
          : "unread.parts.hiddenNames.other",
        {
          names: parts.hiddenSheets
            .map((name) => `“${name}”`)
            .join(t("unread.parts.names.separator")),
        },
      ),
    );
  }
  const chartSheets = parts.chartSheets ?? [];
  if (chartSheets.length > 0) {
    segments.push(
      t(
        chartSheets.length === 1
          ? "unread.parts.chartSheets.one"
          : "unread.parts.chartSheets.other",
        {
          names: chartSheets.map((name) => `“${name}”`).join(t("unread.parts.names.separator")),
        },
      ),
    );
  }
  for (const each of parts.rowsCut) {
    segments.push(
      each.sheet === ""
        ? t("unread.parts.rowsFile", { from: withThousandSeparators(each.from) })
        : t("unread.parts.rows", { names: each.sheet, from: withThousandSeparators(each.from) }),
    );
  }
  for (const sheet of parts.sheetsNotRead) {
    segments.push(t("unread.parts.notRead", { names: sheet }));
  }
  for (const sheet of parts.damagedSheets ?? []) {
    segments.push(t("unread.parts.damaged", { names: sheet }));
  }
  return segments.join(t("unread.parts.separator"));
}

/** An UnreadParts a Mind's check kept, or one read from storage; null when it isn't one. */
export function partsOf(value: unknown): UnreadParts | null {
  if (!isRecord(value)) return null;
  const names = (list: unknown): string[] | null =>
    Array.isArray(list) && list.every((each) => typeof each === "string") ? list : null;
  const hiddenSheets = names(value.hiddenSheets);
  const sheetsNotRead = names(value.sheetsNotRead);
  const rowsCut = Array.isArray(value.rowsCut)
    ? value.rowsCut.flatMap((each): { sheet: string; from: number }[] =>
        isRecord(each) &&
        typeof each.sheet === "string" &&
        typeof each.from === "number" &&
        Number.isInteger(each.from) &&
        each.from >= 1
          ? [{ sheet: each.sheet, from: each.from }]
          : [],
      )
    : null;
  if (!hiddenSheets || !sheetsNotRead || !rowsCut) return null;
  const attachments = names(value.attachments);
  const embedded = names(value.embedded);
  const damagedSheets = names(value.damagedSheets);
  const chartSheets = names(value.chartSheets);
  const notWorkedFormulas =
    typeof value.notWorkedFormulas === "number" &&
    Number.isInteger(value.notWorkedFormulas) &&
    value.notWorkedFormulas >= 1
      ? value.notWorkedFormulas
      : undefined;
  const encoding =
    typeof value.encoding === "string" && value.encoding !== "" ? value.encoding : undefined;
  return {
    hiddenSheets,
    rowsCut,
    sheetsNotRead,
    ...(damagedSheets && damagedSheets.length > 0 && { damagedSheets }),
    ...(chartSheets && chartSheets.length > 0 && { chartSheets }),
    ...(notWorkedFormulas !== undefined && { notWorkedFormulas }),
    ...(value.characters === true && { characters: true as const }),
    ...(encoding && { encoding }),
    ...(attachments && attachments.length > 0 && { attachments }),
    ...(embedded && embedded.length > 0 && { embedded }),
    ...(value.hiddenText === true && { hiddenText: true as const }),
    ...(value.headers === true && { headers: true as const }),
    ...(value.footers === true && { footers: true as const }),
    ...(value.slideFooters === true && { slideFooters: true as const }),
  };
}

/** Whether a workbook said some of its sheets or rows weren't read (#740). */
export const sheetsUnreadOf = (parts: UnreadParts): boolean =>
  parts.hiddenSheets.length > 0 ||
  parts.rowsCut.length > 0 ||
  parts.sheetsNotRead.length > 0 ||
  (parts.damagedSheets?.length ?? 0) > 0 ||
  (parts.chartSheets?.length ?? 0) > 0;

/** Whether a Document said some of it wasn't read (#740, #4032). */
export const unreadOfParts = (parts: UnreadParts): boolean =>
  sheetsUnreadOf(parts) ||
  (parts.notWorkedFormulas ?? 0) > 0 ||
  parts.characters === true ||
  (typeof parts.encoding === "string" && parts.encoding !== "") ||
  (parts.attachments?.length ?? 0) > 0 ||
  (parts.embedded?.length ?? 0) > 0 ||
  parts.hiddenText === true ||
  parts.headers === true ||
  parts.footers === true ||
  parts.slideFooters === true;

/** A stored UnreadParts, or null when there is none or it isn't one. */
export function parseUnreadParts(json: string | null): UnreadParts | null {
  if (json === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const parts = partsOf(value);
  return parts && unreadOfParts(parts) ? parts : null;
}

/** Deep-copies an `UnreadParts` for recording on a Mind's check. */
export const cloneUnreadParts = (parts: UnreadParts): UnreadParts => ({
  hiddenSheets: [...parts.hiddenSheets],
  rowsCut: parts.rowsCut.map((each) => ({ ...each })),
  sheetsNotRead: [...parts.sheetsNotRead],
  ...(parts.damagedSheets && { damagedSheets: [...parts.damagedSheets] }),
  ...(parts.chartSheets && { chartSheets: [...parts.chartSheets] }),
  ...(parts.notWorkedFormulas !== undefined && { notWorkedFormulas: parts.notWorkedFormulas }),
  ...(parts.characters && { characters: true }),
  ...(parts.encoding && { encoding: parts.encoding }),
  ...(parts.attachments && { attachments: [...parts.attachments] }),
  ...(parts.embedded && { embedded: [...parts.embedded] }),
  ...(parts.hiddenText && { hiddenText: true }),
  ...(parts.headers && { headers: true }),
  ...(parts.footers && { footers: true }),
  ...(parts.slideFooters && { slideFooters: true }),
});
