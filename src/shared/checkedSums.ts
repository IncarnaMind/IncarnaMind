import type { CheckedSum } from "../core/api";
import type { MessageKey, MessageParams } from "./i18n";
import { isRecord } from "./record";

/** A check's totals and what their rows add to, as its mark holds them (#2994). */
export function readCheckedSums(value: unknown): CheckedSum[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each): CheckedSum[] =>
    isRecord(each) && typeof each.says === "string" && typeof each.adds === "string"
      ? [
          {
            column: typeof each.column === "string" ? each.column : "",
            says: each.says,
            adds: each.adds,
            ...(each.differs === true && { differs: true as const }),
            ...(typeof each.of === "string" && { of: each.of }),
            ...(each.words === true && { words: true as const }),
            ...(each.meant === true && { meant: true as const }),
          },
        ]
      : [],
  );
}

type Translate = (key: MessageKey, params?: MessageParams) => string;
type WithSums = { sums?: readonly CheckedSum[] };

/** Whether a figure the check read isn't what the figures it is made of come to. */
export const doesntAddUp = ({ sums }: WithSums): boolean =>
  sums?.some((each) => each.differs === true) ?? false;

/** Whether the User's own AI said of a figure that it is, or should be, what others come to. */
export const isConfirmed = (check: WithSums): boolean =>
  doesntAddUp(check) || (check.sums?.some((each) => each.meant) ?? false);

/**
 * Whether a line the Documents say nothing of needs no source: it is a figure alone, the User's
 * own AI said it is meant to be what others of its table come to, and it is (#5150).
 */
export const worksOut = ({
  unsupported,
  sums = [],
}: WithSums & { unsupported?: { word?: string } | null }): boolean =>
  unsupported?.word === "not-found" &&
  sums.some((each) => each.meant) &&
  sums.every((each) => !each.differs);

function sumKey({ differs, words, of }: CheckedSum): MessageKey {
  if (words) return differs ? "figures.foot.wordsNot" : "figures.foot.words";
  if (of !== undefined) return differs ? "figures.foot.ofNot" : "figures.foot.of";
  return differs ? "figures.foot.rowsNotTotal" : "figures.foot.rows";
}

/**
 * What a check's figures come to from others in its table, a line each: those that don't add up alone where any
 * doesn't, each named by its column where the check read several.
 */
export function sumLines(t: Translate, { sums = [] }: WithSums): string[] {
  const differing = sums.filter((each) => each.differs);
  const lines = (differing.length > 0 ? differing : sums).map((each) => {
    const line = t(sumKey(each), { value: each.adds, total: each.says, of: each.of ?? "" });
    return sums.length > 1 && each.column
      ? t("figures.foot.inColumn", { column: each.column, line })
      : line;
  });
  return [...new Set(lines)];
}

/** That a check's total doesn't add up, and how, as a sentence outside its card. */
export const sumComment = (t: Translate, check: WithSums): string =>
  t("figures.foot.comment", { line: sumLines(t, check).join(t("figures.foot.separator")) });
