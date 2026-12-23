import { useLanguage, useT } from "../../i18n";
import { formatCount } from "../../linkedFolders";
import { notesOf, useNotesExport } from "../../notesExport";
import { useSelectedOn, useSelection } from "../../selection";
import { useSidebarMove } from "../../sidebarMoves";
import { useAppStore } from "../../store";
import { CloseLineIcon } from "../icons";
import { KeyCap } from "../KeyCap";
import { buttonStyle } from "../ui";

/**
 * While two or more items are selected (⌘-click or Shift-click): how many, Move to… and Delete,
 * each acting on all of them, and × (or Esc) to clear the selection.
 */
export function AllSelectionBar() {
  const t = useT();
  const language = useLanguage();
  const chosen = useSelectedOn("library");
  if (chosen.length < 2) return null;
  const count = formatCount(chosen.length, language);
  const movable = chosen.find((each) => each.kind === "mind" || each.kind === "document");
  const notes = notesOf(chosen);
  return (
    <div
      role="toolbar"
      aria-label={t("all.selected", { count })}
      data-testid="all-selection"
      className="pointer-events-none sticky bottom-4 z-20 flex justify-center"
    >
      <div className="pointer-events-auto flex items-center gap-2 rounded-lg border border-rule bg-sheet px-3 py-1.5 text-ui shadow-[0_6px_20px_var(--color-shadow)]">
        <span role="status" className="text-ink">
          {t("all.selected", { count })}
        </span>
        {movable && (
          <button
            type="button"
            data-testid="all-selection-move"
            onClick={(event) =>
              useSidebarMove.getState().show(event.currentTarget, movable, "library")
            }
            className={buttonStyle("secondary", "sm")}
          >
            {t("selection.moveTo", { count })}
          </button>
        )}
        {notes.length > 0 && (
          <button
            type="button"
            data-testid="all-selection-export"
            onClick={() => useNotesExport.getState().open(notes)}
            className={buttonStyle("secondary", "sm")}
          >
            {t(notes.length === 1 ? "export.notes.menu.one" : "export.notes.menu.other", {
              count: formatCount(notes.length, language),
            })}
          </button>
        )}
        <button
          type="button"
          data-testid="all-selection-delete"
          onClick={() => void useAppStore.getState().deleteSelection(chosen)}
          className={buttonStyle("secondary", "sm")}
        >
          {t("selection.delete", { count })}
        </button>
        <button
          type="button"
          data-testid="all-selection-clear"
          aria-label={t("all.selection.clear")}
          title={t("all.selection.clear")}
          onClick={() => useSelection.getState().clear("library")}
          className={`${buttonStyle("ghost", "sm")} gap-1`}
        >
          <CloseLineIcon />
          <KeyCap>Esc</KeyCap>
        </button>
      </div>
    </div>
  );
}
