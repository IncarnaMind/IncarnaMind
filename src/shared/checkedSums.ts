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
          },
        ]
      : [],
  );
}

type Translate = (key: MessageKey, params?: MessageParams) => string;
type WithSums = { sums?: readonly CheckedSum[] };

/** Whether a total the check read isn't what the rows above it add to. */
export const doesntAddUp = ({ sums }: WithSums): boolean =>
  sums?.some((each) => each.differs === true) ?? false;

/**
 * What the rows above a check's totals add to, a line each: those that don't add up alone where any
 * doesn't, each named by its column where the check read several.
 */
export function sumLines(t: Translate, { sums = [] }: WithSums): string[] {
  const differing = sums.filter((each) => each.differs);
  const lines = (differing.length > 0 ? differing : sums).map((each) => {
    const line = t(each.differs ? "figures.foot.rowsNotTotal" : "figures.foot.rows", {
      value: each.adds,
      total: each.says,
    });
    return sums.length > 1 && each.column
      ? t("figures.foot.inColumn", { column: each.column, line })
      : line;
  });
  return [...new Set(lines)];
}

/** That a check's total doesn't add up, and how, as a sentence outside its card. */
export const sumComment = (t: Translate, check: WithSums): string =>
  t("figures.foot.comment", { line: sumLines(t, check).join(t("figures.foot.separator")) });
