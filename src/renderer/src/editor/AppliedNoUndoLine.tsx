import type { AppliedChangeRecord } from "../../../shared/appliedChangeRecord";
import { hasVersionFromBefore } from "../appliedChangePersist";
import { useTabPlace } from "../components/tabs/tabItems";
import { useItemVersions, useVersionView } from "../components/versions/useVersions";
import { useGap, useT } from "../i18n";

const LIST = "\u0000";

/**
 * Where the card's Undo would be when it has none (#4200). Points to the version list only once
 * the list is read and holds the note from before the change.
 */
export function AppliedNoUndoLine({
  mindId,
  record,
}: {
  mindId: string;
  record: AppliedChangeRecord;
}) {
  const t = useT();
  const gap = useGap();
  const tabId = useTabPlace()?.tabId;
  const { list } = useItemVersions({ kind: "mind", id: mindId });
  const openList =
    tabId !== undefined && list !== null && hasVersionFromBefore(list.versions, record)
      ? () => useVersionView.getState().requestOpen(tabId)
      : null;
  const cantUndo = t("proposal.applied.cantUndo");
  const said = t("proposal.applied.fromBefore", { list: LIST });
  const [before = "", after = ""] = said.split(LIST);
  return (
    <span data-testid="applied-card-no-undo" className="change-card-no-undo">
      {cantUndo}
      {openList && (
        <>
          {gap(cantUndo, said)}
          {before}
          <button
            type="button"
            data-testid="applied-card-version-list"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              openList();
            }}
            className="change-card-no-undo-link"
          >
            {t("proposal.applied.versionList")}
          </button>
          {after}
        </>
      )}
    </span>
  );
}
