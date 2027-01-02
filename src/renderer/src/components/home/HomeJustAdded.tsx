import { useCallback, useMemo, useState } from "react";
import { nameInLine } from "../../../../shared/naming";
import { useAllView } from "../../allView";
import { homeNextHandle, useHandle } from "../../commands/handles";
import { useLanguage, useT } from "../../i18n";
import { clearJustAdded } from "../../justAdded";
import { useAppStore } from "../../store";
import { checkAdded, useAddedDraft, usePickAdded } from "../AddedFileActions";
import { buttonStyle } from "../ui";

/**
 * One quiet row under Home's buttons while files were just added: how many came in, the check
 * offer (one draft or the picker), and Show them to open All on those files.
 */
export function HomeJustAdded({
  ids,
  shownIds = ids,
  adds,
  count,
}: {
  ids: ReadonlySet<string>;
  shownIds?: ReadonlySet<string>;
  adds: readonly ReadonlySet<string>[];
  count: number;
}) {
  const t = useT();
  const language = useLanguage();
  const [busy, setBusy] = useState(false);
  const draft = useAddedDraft(ids, adds);
  const pick = usePickAdded(ids, buttonStyle("secondary"), adds);
  const whole = draft && t("undo.checkAdded", { name: draft.name });
  const label =
    count === 1
      ? t("undo.documentAdded.one")
      : t("undo.documentsAdded", { count: new Intl.NumberFormat(language).format(count) });
  const runDraft = useCallback(async () => {
    if (!draft) return;
    setBusy(true);
    try {
      await checkAdded(draft, ids);
    } catch (error: unknown) {
      useAppStore.getState().reportError(error);
    } finally {
      setBusy(false);
    }
  }, [draft, ids]);
  useHandle(
    homeNextHandle,
    useMemo(() => (whole ? { label: whole, busy, run: runDraft } : null), [whole, busy, runDraft]),
  );
  const showThem = () => {
    const batch = new Set(shownIds);
    clearJustAdded();
    useAppStore.getState().openLibrary("all");
    useAllView.setState({ batchIds: batch });
  };

  return (
    <div data-testid="home-just-added" className="mb-6 flex flex-wrap items-center gap-2">
      <span data-testid="home-just-added-count" className="text-ui text-ink-secondary">
        {label}
      </span>
      {draft && (
        <button
          type="button"
          data-testid="home-just-added-check"
          disabled={busy}
          aria-label={whole}
          title={whole}
          onClick={() => void runDraft()}
          className={`${buttonStyle("secondary")} max-w-full`}
        >
          <span className="min-w-0 truncate">
            {t("undo.checkAdded", { name: nameInLine(draft.name) })}
          </span>
        </button>
      )}
      {pick?.button}
      {pick?.menu}
      <button
        type="button"
        data-testid="home-just-added-show"
        onClick={showThem}
        className={`${buttonStyle("ghost")} text-ink-secondary`}
      >
        {t("home.justAdded.show")}
      </button>
    </div>
  );
}
