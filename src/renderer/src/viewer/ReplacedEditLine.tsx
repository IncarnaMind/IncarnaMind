import type { Document } from "../../../core/api";
import { ProblemLine } from "../components/ProblemLine";
import { useVersionView } from "../components/versions/useVersions";
import { core } from "../core";
import { seenReplacedEdit, useHandedOnDisk } from "../handedOnDisk";
import { useT } from "../i18n";
import { useAppStore } from "../store";

/**
 * Says once that a version from outside stands over what the User edited here in an AI's file, with
 * the way to that edit (#5002): it stays until they open it or put the line away.
 */
export function ReplacedEditLine({ document, tabId }: { document: Document; tabId: string }) {
  const t = useT();
  const number = useHandedOnDisk((state) => state.replacedEdit[document.id] ?? null);
  if (number === null) return null;
  const seen = () => void seenReplacedEdit(document.id);
  const open = async () => {
    const target = { kind: "document" as const, id: document.id };
    try {
      const { versions, numbered } = await core.listVersions(target);
      const edit = versions.find((each) => each.number === number);
      if (edit) {
        useVersionView.getState().open(tabId, target, edit, numbered, versions.length);
        seen();
      }
    } catch (error) {
      useAppStore.getState().reportError(error);
    }
  };
  return (
    <ProblemLine
      role="status"
      testId="viewer-replaced-edit"
      className="shrink-0 px-4 py-2"
      action={{
        label: t("export.open"),
        ariaLabel: t("viewer.replacedEdit.open", { n: number }),
        testId: "viewer-replaced-edit-open",
        onClick: () => void open(),
      }}
      also={{
        label: t("error.dismiss"),
        testId: "viewer-replaced-edit-dismiss",
        onClick: seen,
      }}
    >
      {t("viewer.replacedEdit", { n: number })}
    </ProblemLine>
  );
}
