import { useEffect, useState } from "react";
import type * as Y from "yjs";
import type { Language } from "../../../core/language";
import { formatDateTime } from "../../../shared/dates";
import { observeRedline, redlineOf } from "../../../shared/redline";
import { useLanguage, useT } from "../i18n";
import { namesList } from "./theirChanges";

export function theirChangesSummary(
  doc: Y.Doc,
  count: number,
  authors: readonly (string | null)[],
  language: Language,
  t: ReturnType<typeof useT>,
): string {
  if (redlineOf(doc)) return t("redline.left", { count });
  const names = namesList(
    authors.map((author) => author ?? t("proposal.unknownAuthor")),
    language,
  );
  return t(count === 1 ? "review.line.one" : "review.line", { count, names });
}

/**
 * The first line of a Word version redline Note (#1259): names the two versions being compared
 * and when each was saved, formatted via `src/shared/dates.ts`. No repeated title field.
 */
export function RedlineHeader({ doc }: { doc: Y.Doc }) {
  const t = useT();
  const language = useLanguage();
  const [info, setInfo] = useState(() => redlineOf(doc));

  useEffect(() => {
    setInfo(redlineOf(doc));
    return observeRedline(doc, () => setInfo(redlineOf(doc)));
  }, [doc]);

  if (!info) return null;
  const fromDate = formatDateTime(info.earlierAt, language);
  const toDate = formatDateTime(info.currentAt, language);
  return (
    <p className="mind-redline-line" data-testid="redline-header-line">
      {t(info.wordsOnly ? "redline.headerLine.wordsOnly" : "redline.headerLine", {
        from: info.earlierDraft,
        fromDate,
        to: info.currentDraft,
        toDate,
      })}
    </p>
  );
}
