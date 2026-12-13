import { flip, offset, shift, size } from "@floating-ui/dom";
import { useState } from "react";
import { createPortal } from "react-dom";
import { displayName } from "../../../../shared/documentNames";
import { missingDetails } from "../../../../shared/references";
import { Popover } from "../../editor/Popover";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { CiteAsPanel } from "../CiteAsPanel";

/** Beside the item, on the side with more room, no taller than that room: the editor scrolls. */
const fitted = () => [
  offset(4),
  flip({ padding: 8 }),
  shift({ padding: 8 }),
  size({
    padding: 8,
    apply({ availableHeight, elements }) {
      elements.floating.style.setProperty("--cite-as-room", `${Math.floor(availableHeight)}px`);
    },
  }),
];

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
  // The field missing when it opened, kept: saving it must not move the focus to the next one.
  const [focusField] = useState(() => (record ? (missingDetails(record)[0] ?? null) : null));
  if (!anchor || !document || !record) return null;
  return createPortal(
    <Popover
      anchor={anchor}
      placement="bottom-start"
      middleware={fitted}
      onDismiss={onClose}
      aria-label={t("reference.citeAs.label", { name: displayName(document) })}
      data-testid="all-cite-as"
    >
      <div className="references-cite-as">
        <CiteAsPanel
          document={document}
          record={record}
          focusField={focusField}
          inPopover
          onClose={onClose}
        />
      </div>
    </Popover>,
    window.document.body,
  );
}
