import { SENTENCE_RESULT_LABELS } from "../../shared/claimChecks";
import type { HeadVerdictWord } from "../../shared/claimReason";
import { formatFullDateTime } from "../../shared/dates";
import { type MessageKey, type MessageParams, translate } from "../../shared/i18n";
import { formatModelAtPlace } from "../../shared/modelName";
import type { CitationCheck, RecordCiteResult, SignOffNow } from "../api";
import type { ModelDescription, ModelPlace } from "../chatModelNames";
import type { Language } from "../language";
import type { PartCheck, RecordCiteItem, RecordItem, TextOrigin } from "./read";
import { recordCiteTranslatorFor } from "./strings";

export type Translator = (key: MessageKey, params?: MessageParams) => string;

export const translatorFor =
  (language: Language): Translator =>
  (key, params) =>
    translate(language, key, params);

const CITATION_RESULTS: Readonly<Record<CitationCheck | "gone", MessageKey>> = {
  gone: "checkRecord.notInNote",
  found: "aiStatement.citations.found",
  "not-found": "aiStatement.citations.notFound",
  "cant-check": "aiStatement.citations.cantCheck",
  "not-checked": "aiStatement.citations.cantCheck",
  unsupported: "aiStatement.citations.unsupported",
  contradicted: "aiStatement.citations.contradicted",
  checking: "aiStatement.citations.checking",
};

export const HEAD_WORDS: Readonly<Record<HeadVerdictWord, MessageKey>> = {
  overstated: "claim.why.overstated",
  "partly-supported": "claim.why.partly-supported",
  "units-may-differ": "claim.why.unitsMayDiffer",
  "doesnt-add-up": "claim.why.doesntAddUp",
};

/** A result's words match the card's own verdict words, from existing strings. */
function resultKey(item: RecordItem): MessageKey {
  if (item.kind === "sentence") {
    if (item.verdictWord) return HEAD_WORDS[item.verdictWord];
    return SENTENCE_RESULT_LABELS[item.result];
  }
  return CITATION_RESULTS[item.result];
}

/** An item's result as the record says it, and that the User kept the sentence all the same. */
export const resultText = (item: RecordItem, t: Translator): string => {
  const result = t(resultKey(item));
  return item.kind === "sentence" && item.kept ? t("checkRecord.result.kept", { result }) : result;
};

/**
 * What the check record prints under "What it says": on a supported sentence, only when the mark
 * carries at least one visible confirmed `replaced` quote (#4376) or its total doesn't add up
 * (#2994); blank for every other supported mark.
 */
export const shownSays = (item: RecordItem): string | null =>
  item.kind === "sentence" && item.result === "supported" && item.verdictWord !== "doesnt-add-up"
    ? (item.replaced?.length ?? 0) > 0
      ? item.says
      : null
    : item.says;

export function recordCiteResultLabel(
  outcome: RecordCiteResult["outcome"],
  language: Language,
  t: Translator,
): string {
  switch (outcome) {
    case "supported":
      return t(SENTENCE_RESULT_LABELS.supported);
    case "not-found":
      return t(SENTENCE_RESULT_LABELS.notFound);
    case "unsupported":
      return t(SENTENCE_RESULT_LABELS.unsupported);
    case "not-checked":
      return t(SENTENCE_RESULT_LABELS.notChecked);
    case "partly":
      return recordCiteTranslatorFor(language)("recordCites.result.partly");
    case "choose":
      return recordCiteTranslatorFor(language)("recordCites.result.choose");
  }
}

export const ORIGIN_LABELS: Readonly<Record<TextOrigin, MessageKey>> = {
  user: "checkRecord.origin.user",
  ai: "checkRecord.origin.ai",
  other: "checkRecord.origin.other",
};

export const KIND_LABELS: Readonly<Record<RecordItem["kind"] | "part" | "passage", MessageKey>> = {
  sentence: "checkRecord.kind.sentence",
  part: "checkRecord.kind.part",
  passage: "checkRecord.kind.passage",
  citation: "checkRecord.kind.citation",
};

export function placeText(place: ModelPlace, t: Translator): string {
  switch (place.kind) {
    case "service":
      return place.name;
    case "this-computer":
      return t("checkRecord.thisComputer");
    case "unknown":
      return t("checkRecord.notRecorded");
  }
}

export const modelLabel = ({ name, place }: ModelDescription, t: Translator): string =>
  formatModelAtPlace(name, placeText(place, t), (n, p) =>
    t("checkRecord.modelAt", { name: n, place: p }),
  );

export const formatChecker = (by: { name: string; place: string | null }, t: Translator): string =>
  formatModelAtPlace(by.name, by.place, (name, place) => t("checkRecord.modelAt", { name, place }));

/** Who made a check, and where: IncarnaMind for a Citation, a model for a sentence, nothing where no check ran. */
export function checkedBy(
  item: RecordItem | RecordCiteItem,
  t: Translator,
): { name: string; place: string | null } | null {
  if (item.kind === "citation") {
    return { name: t("checkRecord.checker"), place: t("checkRecord.thisComputer") };
  }
  if (!item.check) return null;
  const { model } = item.check;
  return model
    ? { name: model.name, place: placeText(model.place, t) }
    : { name: t("checkRecord.notRecorded"), place: null };
}

export function partCheckerOf(
  check: PartCheck | null,
  t: Translator,
): { name: string; place: string | null; at: string | null } | null {
  if (!check) return null;
  const { model, at } = check;
  return model
    ? { name: model.name, place: placeText(model.place, t), at }
    : { name: t("checkRecord.notRecorded"), place: null, at };
}

/**
 * Each model that checked a sentence, where it runs, and when: one for each model and time its
 * parts were judged by when they differ (#1667), else the one check's.
 */
export function checkersOf(
  item: RecordItem | RecordCiteItem,
  t: Translator,
): { name: string; place: string | null; at: string | null }[] {
  if (item.kind === "sentence" && item.check?.parts) {
    return item.check.parts.map(({ model, at }) => ({
      ...(model
        ? { name: model.name, place: placeText(model.place, t) }
        : { name: t("checkRecord.notRecorded"), place: null }),
      at,
    }));
  }
  const by = checkedBy(item, t);
  return by ? [{ ...by, at: item.kind === "citation" ? null : (item.check?.at ?? null) }] : [];
}

/** A moment as the PDF writes it: always with its year, and in UTC so that wherever it is read it is the same time. */
export function recordTime(moment: string, language: Language, t: Translator): string {
  return t("checkRecord.time", {
    time: formatFullDateTime(moment, language, { timeZone: "UTC", twelveHour: false }),
  });
}

/**
 * A person's own check as a file says it beside what they checked (#1933): "Checked by Ada · 28 Oct
 * 2026" (`date` writes the day), and a mark made before it changed never as checked.
 */
export const checkedByLine = (
  signOff: SignOffNow,
  date: (moment: string) => string,
  t: Translator,
): string =>
  t(signOff.state === "checked" ? "export.checkedBy" : "export.checkedBy.changed", {
    name: signOff.name ?? t("checkRecord.notRecorded"),
    date: date(signOff.at),
  });

/**
 * A person's own check of an item (#1933), as the record says it: their name, when (`time` writes
 * it) and whether it changed since. Others read the record, so it names the person, never "you".
 */
export function personCheck(
  signOff: SignOffNow | null,
  time: (moment: string) => string,
  t: Translator,
): string | null {
  if (!signOff) return null;
  const params = { name: signOff.name ?? t("checkRecord.notRecorded"), time: time(signOff.at) };
  return t(
    signOff.state === "checked" ? "checkRecord.person" : "checkRecord.person.changed",
    params,
  );
}
