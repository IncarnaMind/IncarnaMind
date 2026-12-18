import { useT } from "../i18n";
import { useAppStore } from "../store";

const footerButton =
  "h-7 shrink-0 rounded-md px-2 text-small text-ink-secondary hover:bg-hover hover:text-ink";

/** Under a Document's Tag picker: "Manage Tags…". */
export function DocumentTagFooter({ close }: { close(): void }) {
  const t = useT();
  return (
    <div className="flex min-h-8 min-w-0 flex-1 items-center">
      <button
        type="button"
        data-testid="open-tags-dialog"
        onClick={() => {
          close();
          useAppStore.getState().openTagsDialog();
        }}
        className={footerButton}
      >
        {t("tags.menu.manage")}
      </button>
    </div>
  );
}
