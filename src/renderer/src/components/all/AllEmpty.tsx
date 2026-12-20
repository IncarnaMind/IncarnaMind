import { addFilesLabel } from "../../addFilesAction";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { DropLineIcon, FilePlusIcon, FolderLineIcon } from "../icons";
import { buttonStyle } from "../ui";

/**
 * All with nothing in it: what is missing and the two ways to add files, in place, with the formats
 * that can be added and that files stay where they are (#763). The whole window takes a drop.
 */
export function AllEmpty() {
  const t = useT();
  return (
    <div
      data-testid="all-empty"
      className="flex flex-col items-center px-6 py-[clamp(3rem,16vh,9rem)] text-center"
    >
      <span className="grid size-10 place-items-center rounded-lg bg-chip text-ink-secondary">
        <DropLineIcon data-size="18" aria-hidden="true" />
      </span>
      <p className="mt-3 font-sans text-heading font-semibold text-ink">{t("all.empty")}</p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          data-testid="all-empty-add-files"
          onClick={() => void useAppStore.getState().pickDocumentsOrFolder()}
          className={buttonStyle("primary")}
        >
          <FilePlusIcon aria-hidden="true" />
          {t(addFilesLabel())}
        </button>
        <button
          type="button"
          data-testid="all-empty-link-folder"
          onClick={() => void useAppStore.getState().addLinkedFolder()}
          className={buttonStyle("secondary")}
        >
          <FolderLineIcon aria-hidden="true" />
          {t("startGuide.documents.linkFolder")}
        </button>
      </div>
      <p className="mt-4 text-small leading-[18px] text-ink-meta">{t("library.drop.formats")}</p>
      <p className="mt-0.5 text-small leading-[18px] text-ink-meta">{t("library.drop.stay")}</p>
    </div>
  );
}
