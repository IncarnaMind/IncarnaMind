import type * as Y from "yjs";
import { useT } from "../i18n";
import { setEveryCheckResult, useEveryCheckResult } from "./useEveryCheckResult";

/**
 * "Show every check result" (#3358): one switch for a check, on its card, and for a Note in ⌘K. On,
 * every checked sentence shows its mark, as before; off, only what needs a look and what wasn't
 * checked do. `source`: a Note's document, or a reply's or a file's check by its target id.
 */
export function EveryResultSwitch({ source, testId }: { source: Y.Doc | string; testId: string }) {
  const t = useT();
  const shown = useEveryCheckResult(source);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={shown}
      data-testid={testId}
      className="check-card-switch"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => setEveryCheckResult(source, !shown)}
    >
      <span className="flex-1">{t("checks.everyResult")}</span>
      <span className="switch" data-on={shown || undefined} aria-hidden="true" />
    </button>
  );
}
