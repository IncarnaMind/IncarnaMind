import { useState } from "react";
import type { SourcesTold } from "../../../core/api";
import { listOf } from "../../../shared/i18n/join";
import { quotedName } from "../../../shared/naming";
import { useLanguage, useT } from "../i18n";

/**
 * What something sent on tells of the User's Documents (#110): the one name it gives, or how many,
 * which a press turns into the names where the count stands.
 */
export function ToldSources({ tells: { names } }: { tells: SourcesTold }) {
  const t = useT();
  const language = useLanguage();
  const [open, setOpen] = useState(false);
  if (names.length === 0) return t("export.tells.quotes");
  const named = t("export.tells.names", { names: listOf(names.map(quotedName), language) });
  if (names.length === 1) return named;
  return (
    <button
      type="button"
      data-testid="told-sources"
      aria-expanded={open}
      title={t(open ? "export.tells.hide" : "export.tells.show")}
      onClick={() => setOpen(!open)}
      className="text-left hover:text-ink hover:underline"
    >
      {open ? named : t("export.tells.many", { count: names.length })}
    </button>
  );
}
