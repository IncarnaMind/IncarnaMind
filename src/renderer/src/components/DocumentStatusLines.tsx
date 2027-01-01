import type { Document } from "../../../core/api";
import { unreadOfParts, unreadPartsText } from "../../../shared/unreadFiles";
import { readWithHiddenSheets } from "../documentFacts";
import { showsFailureMessage } from "../documentStatus";
import { useT } from "../i18n";
import { fileStatusLabel } from "../linkedFolders";

/** A Document's status in its details, with what else is true of how it was read (#2338). */
export function DocumentStatusLines({ document, status }: { document: Document; status: string }) {
  const t = useT();
  const fileState = fileStatusLabel(document);
  const unreadParts =
    document.unreadParts && unreadOfParts(document.unreadParts)
      ? unreadPartsText(document.unreadParts, t, { linked: document.linkedFolderId !== null })
      : document.unreadPartsUnknown
        ? t("unread.reason.parts")
        : null;
  return (
    <>
      {status}
      {fileState && <span className="block text-ink-meta">{t(fileState.full)}</span>}
      {readWithHiddenSheets(document) && (
        <span data-testid="info-hidden-sheets" className="block text-ink-meta">
          {t("info.hiddenSheetsRead")}
        </span>
      )}
      {unreadParts && (
        <span data-testid="info-unread-parts" className="block text-ink-meta">
          {unreadParts}
        </span>
      )}
      {showsFailureMessage(document) && document.failure?.message && (
        <span className="block text-ink-meta">{document.failure.message}</span>
      )}
    </>
  );
}
