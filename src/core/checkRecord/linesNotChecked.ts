import { SENTENCE_RESULT_LABELS } from "../../shared/claimChecks";
import type { CheckRecord } from "./index";
import { resultText, type Translator } from "./labels";
import type { RecordItem } from "./read";

type Sentences = Pick<CheckRecord, "notChecked" | "sentences">;

const withoutResult = ({ row }: CheckRecord["sentences"][number]) =>
  row === "toCheck" || row === "cantCheck";

const countedAsNotChecked = ({ row, result }: CheckRecord["sentences"][number]) =>
  result === "notChecked" && (row === "toCheck" || row === "cantCheck");

/** How many lines have no result: never asked about, or not settled when they were. */
export const linesNotChecked = ({ notChecked, sentences }: Sentences): number =>
  notChecked + sentences.filter(withoutResult).length;

/** The ones a Word copy's own comments don't tell of: a line to check again has its comment. */
export function linesWithoutComment({ notChecked, sentences }: CheckRecord): number {
  if (sentences.length === 0) return 0;
  return linesNotChecked({
    notChecked,
    sentences: sentences.filter(({ result }) => result !== "needsRecheck" && result !== "changed"),
  });
}

export type ResultCount = readonly [label: string, count: number];

function counted(labels: readonly string[]): ResultCount[] {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...counts];
}

export const resultCounts = (items: readonly RecordItem[], t: Translator): ResultCount[] =>
  counted(items.map((item) => resultText(item, t)));

/**
 * How many sentences have each result, and `linesNotChecked` for all that have none. One not
 * checked whose Citation's quote isn't there is among those that need a look, and counted as that.
 */
export function sentenceCounts(record: Sentences, t: Translator): ResultCount[] {
  const waiting = record.notChecked + record.sentences.filter(countedAsNotChecked).length;
  return [
    ...counted(
      record.sentences
        .filter((sentence) => !countedAsNotChecked(sentence))
        .map((sentence) =>
          sentence.row === "look" && sentence.result === "notChecked"
            ? t("aiStatement.citations.notFound")
            : resultText(sentence, t),
        ),
    ),
    ...(waiting > 0 ? [[t(SENTENCE_RESULT_LABELS.notChecked), waiting] as const] : []),
  ];
}
