import type { FigureSchedule } from "../core/api";
import type { MessageKey, MessageParams } from "./i18n";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** Summary count parts shared by the Figure schedule view and its exported workbook. */
export function figureCountParts(
  counts: FigureSchedule["counts"],
  t: Translate,
  includeTotal = false,
): string[] {
  return [
    ...(includeTotal
      ? [counts.total === 1 ? t("figures.count.one") : t("figures.count", { count: counts.total })]
      : []),
    t("figures.supported", { count: counts.supported }),
    counts.needsLook === 1 ? t("figures.look.one") : t("figures.look", { count: counts.needsLook }),
    t("figures.notChecked", { count: counts.notChecked + counts.checking }),
    ...(counts.kept > 0 ? [t("figures.yourView", { count: counts.kept })] : []),
    ...(counts.ownViews > 0 ? [t("figures.ownView", { count: counts.ownViews })] : []),
    ...(counts.worksOut > 0
      ? [
          counts.worksOut === 1
            ? t("figures.worksOut.one")
            : t("figures.worksOut", { count: counts.worksOut }),
        ]
      : []),
  ];
}
