import { createPortal } from "react-dom";
import { displayName } from "../../../../shared/documentNames";
import { missingDetails } from "../../../../shared/references";
import { Popover } from "../../editor/Popover";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { CiteAsPanel } from "../CiteAsPanel";

/** A Document's "Cite as" (#286), from its ⋯ in All: the reference editor, beside the item. */
export function AllCiteAs({
  documentId,
  anchor,
  onClose,
}: {
  documentId: string;
  anchor: HTMLElement | null;
  onClose(): void;
}) {
  const t = useT();
  const document = useAppStore((state) => state.documents.find((each) => each.id === documentId));
  const record = document?.reference;
  if (!anchor || !document || !record) return null;
  return createPortal(
    <Popover
      anchor={anchor}
      placement="bottom-start"
      onDismiss={onClose}
      aria-label={t("reference.citeAs.label", { name: displayName(document) })}
      data-testid="all-cite-as"
    >
      <div className="references-cite-as">
        <CiteAsPanel
          document={document}
          record={record}
          focusField={missingDetails(record)[0] ?? null}
          inPopover
          onClose={onClose}
        />
      </div>
    </Popover>,
    window.document.body,
  );
}
