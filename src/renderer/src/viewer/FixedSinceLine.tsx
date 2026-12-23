import { useEffect, useState } from "react";
import type { FixedSince } from "../../../core/api";
import { core } from "../core";
import type { FileCheckView } from "../fileCheck";
import { useLanguage, useT } from "../i18n";

/**
 * "1 of 3 fixed · 1 new" on a file's check card (#5002): what this version put right of the lines
 * that needed a look in the one checked before it, and how many it brought in; and how many of its
 * own read differently since the file was read again (#5047). Nothing where that isn't known.
 */
export function FixedSinceLine({ file }: { file: FileCheckView }) {
  const t = useT();
  const language = useLanguage();
  const { checkDoc, readOtherwise } = file;
  const [since, setSince] = useState<FixedSince | null>(null);
  useEffect(() => {
    if (checkDoc.of.kind !== "file") return;
    let left = false;
    core
      .fixedSince(checkDoc.of)
      .then((found) => {
        if (!left) setSince(found);
      })
      .catch((error: unknown) =>
        console.error("What a file's new version fixed wasn't read.", error),
      );
    return () => {
      left = true;
    };
  }, [checkDoc]);
  const format = (count: number) => new Intl.NumberFormat(language).format(count);
  const words = [
    since &&
      since.fixed > 0 &&
      t("checks.file.fixed", { fixed: format(since.fixed), of: format(since.of) }),
    since && since.removed > 0 && t("checks.file.removed", { count: format(since.removed) }),
    since && since.added > 0 && t("checks.file.added", { count: format(since.added) }),
    readOtherwise > 0 &&
      t(readOtherwise === 1 ? "checks.file.readOtherwise.one" : "checks.file.readOtherwise", {
        count: format(readOtherwise),
      }),
  ].filter((each) => typeof each === "string");
  return words.length > 0 ? (
    <p data-testid="file-check-fixed" className="check-card-note">
      {words.join(" · ")}
    </p>
  ) : null;
}
