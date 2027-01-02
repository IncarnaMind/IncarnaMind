import { nameInLine } from "../../../../shared/naming";
import { useAllView } from "../../allView";
import { useLanguage, useT } from "../../i18n";
import { useAppStore } from "../../store";
import { checkAdded, useAddedDraft, usePickAdded } from "../AddedFileActions";
import { buttonStyle } from "../ui";

/**
 * One quiet row under Home's buttons while files were just added: how many came in, the check
 * offer (one draft or the picker), and Show them to open All on those files.
 */
export function HomeJustAdded({
  ids,
  adds,
  count,
}: {
  ids: ReadonlySet<string>;
  adds: readonly ReadonlySet<string>[];
  count: number;
}) {
  const t = useT();
  const language = useLanguage();
  const draft = useAddedDraft(ids, adds);
  const pick = usePickAdded(ids, buttonStyle("secondary"), adds);
  const whole = draft && t("undo.checkAdded", { name: draft.name });
  const label =
    count === 1
      ? t("undo.documentAdded.one")
      : t("undo.documentsAdded", { count: new Intl.NumberFormat(language).format(count) });
  const showThem = () => {
    const store = useAppStore.getState();
    store.openLibrary("all");
    useAllView.setState({ batchIds: ids });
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
          aria-label={whole}
          title={whole}
          onClick={() =>
            void checkAdded(draft, ids).catch((error: unknown) =>
              useAppStore.getState().reportError(error),
            )
          }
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
