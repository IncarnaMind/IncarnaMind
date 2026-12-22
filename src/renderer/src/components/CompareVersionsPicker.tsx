import { useRef } from "react";
import { openWordRedline } from "../commands/redline";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { documentOrFolderChoices } from "./documentOrFolder";
import { DocumentLineIcon } from "./icons";
import { type PickerSection, SearchPicker } from "./SearchPicker";

/** Asks which Word Document's two versions to compare (#1259): only those with an earlier version kept. */
export function CompareVersionsPicker({ open, onClose }: { open: boolean; onClose(): void }) {
  const t = useT();
  const anchor = useRef<HTMLSpanElement>(null);
  const folders = useAppStore((state) => state.folders);
  const groups = useAppStore((state) => state.library?.groups);
  const tags = useAppStore((state) => state.tags);
  const documents = useAppStore((state) => state.documents);
  const assignments = useAppStore((state) => state.library?.assignments);
  const versions = new Map(documents.map((each) => [each.id, each.earlierWordVersion]));

  const matching = (query: string): PickerSection<string>[] => {
    const comparable = documents.filter((each) => each.earlierWordVersion != null);
    const library = { folders, groups, tags, documents: comparable, assignments, t };
    return [
      {
        options: documentOrFolderChoices(library, query)
          .filter((choice) => choice.kind === "document")
          .map((choice) => {
            const earlier = versions.get(choice.id);
            const drafts =
              earlier &&
              t("redline.choose.drafts", {
                from: earlier.draftNumber,
                to: earlier.currentDraftNumber,
              });
            return {
              id: choice.id,
              label: choice.name,
              detail: [choice.path.join(" / "), drafts].filter(Boolean).join(" · "),
              data: { "data-document-id": choice.id },
              icon: <DocumentLineIcon kind="docx" className="shrink-0 text-ink-meta" />,
            };
          }),
      },
    ];
  };

  return (
    <>
      <span
        ref={anchor}
        aria-hidden="true"
        className="pointer-events-none fixed top-12 left-1/2 h-0 w-0"
      />
      <SearchPicker<string>
        anchor={open ? anchor.current : null}
        title={t("redline.choose")}
        searchLabel={t("redline.choose.search")}
        noMatch={() => t("redline.choose.none")}
        options={matching}
        current={undefined}
        currentLabel=""
        onChoose={(documentId) => void openWordRedline(documentId)}
        onClose={onClose}
        testId="compare-versions"
        widthClass="w-[320px] max-w-[calc(100vw-16px)]"
      />
    </>
  );
}
