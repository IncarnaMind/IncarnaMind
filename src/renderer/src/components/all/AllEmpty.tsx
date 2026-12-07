import { addFilesLabel } from "../../addFilesAction";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { DropLineIcon } from "../icons";
import { buttonStyle } from "../ui";

/**
 * All with nothing in it: what is missing and the two ways to add files, in place, with the formats
 * that can be added and that files stay where they are (#763). The whole window takes a drop.
 */
export function AllEmpty() {
  const t = useT();
  return (
    <div data-testid="all-empty" className="mt-12 px-6 py-12 text-center">
      <DropLineIcon data-size="18" className="mx-auto text-ink-meta" />
      <p className="mt-3 font-sans text-heading font-semibold text-ink">{t("all.empty")}</p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          data-testid="all-empty-add-files"
          onClick={() => void useAppStore.getState().pickDocumentsOrFolder()}
          className={buttonStyle("primary", "sm")}
        >
          {t(addFilesLabel())}
        </button>
        <button
          type="button"
          data-testid="all-empty-link-folder"
          onClick={() => void useAppStore.getState().addLinkedFolder()}
          className={buttonStyle("secondary", "sm")}
        >
          {t("startGuide.documents.linkFolder")}
        </button>
      </div>
      <p className="mt-4 text-ui text-ink-meta">{t("library.drop.formats")}</p>
      <p className="text-ui text-ink-meta">{t("library.drop.stay")}</p>
    </div>
  );
}
