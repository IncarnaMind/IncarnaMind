import { useEffect, useRef } from "react";
import type { DeletedItem } from "../../../../core/api";
import { useAllView } from "../../allView";
import { daysLeft, whenDeleted } from "../../deletedItems";
import { useLanguage, useT } from "../../i18n";
import { formatCount } from "../../linkedFolders";
import { useMinuteClock } from "../../minuteClock";
import { restoreItems, useDeleted, watchDeleted } from "../../recentlyDeleted";
import { useRequests } from "../../requests";
import { useSelectedOn, useSelection, useSelectionOrder } from "../../selection";
import { useAppStore } from "../../store";
import { ActionProblemLine } from "../ActionProblemLine";
import { ChevronRightLineIcon } from "../icons";
import { buttonStyle } from "../ui";
import { boxClass, DeletedRow } from "./DeletedRow";

/**
 * Recently deleted (CONTEXT.md), one line at the foot of All: "Recently deleted · 12". Pressed, it
 * lists each deleted Note, conversation, Document, Folder, Tag and Canvas of the last 30 days,
 * newest first, with where it was, when it was deleted and the days left. Restore and Delete
 * Permanently work on a row, on a selection of its own and from a row's menu. Shown while
 * something waits in it.
 */
export function AllDeleted() {
  const t = useT();
  const language = useLanguage();
  const items = useDeleted((state) => state.items);
  const groups = useAppStore((state) => state.library?.groups);
  const held = useSelectedOn("deleted");
  const open = useAllView((state) => state.deletedOpen);
  const now = useMinuteClock();

  useEffect(() => {
    const report = useAppStore.getState().reportError;
    const reload = () => void useDeleted.getState().refresh().catch(report);
    reload();
    return watchDeleted(reload);
  }, []);
  // The selection keeps only what is still listed.
  useEffect(() => {
    if (!items) return;
    const listed = new Set(items.map((item) => item.id));
    useSelection.getState().keepOnly((ref) => ref.kind !== "deleted" || listed.has(ref.id));
  }, [items]);

  const rows = items ?? [];
  const heading = useRef<HTMLButtonElement>(null);
  const asked = useAllView((state) => state.deletedAsked && rows.length > 0);
  useEffect(() => {
    if (!asked) return;
    useAllView.setState({ deletedAsked: false });
    heading.current?.scrollIntoView({ block: "start" });
    heading.current?.focus({ preventScroll: true });
  }, [asked]);
  useSelectionOrder("deleted", () =>
    open ? rows.map((item) => ({ kind: "deleted", id: item.id })) : [],
  );
  if (rows.length === 0) return <ActionProblemLine place="deleted" className="mt-3 mb-4" />;
  const heldIds = new Set(held.map((ref) => ref.id));
  const chosen = rows.filter((item) => heldIds.has(item.id));
  const chosenCount = formatCount(chosen.length, language);
  const label = t("deleted.title");

  const wasIn = (item: DeletedItem): string => {
    if (item.kind === "folder") return t("deleted.wasIn.library");
    // A Folder deleted too is still where it was, until it is deleted permanently.
    const folder =
      groups?.find((group) => group.id === item.groupId) ??
      rows.find((each) => each.kind === "folder" && each.id === item.groupId);
    if (folder) return folder.name;
    return t(item.kind === "conversation" ? "deleted.wasIn.chats" : "deleted.wasIn.none");
  };

  const deletePermanently = (these: readonly DeletedItem[]) =>
    useRequests.getState().ask({ deletePermanently: { items: these, empty: false } });
  const restore = (these: readonly DeletedItem[]) => void restoreItems(these);

  return (
    <section
      data-testid="recently-deleted"
      data-surface="deleted"
      aria-label={label}
      className="mt-5 mb-6"
    >
      <div className="flex items-center gap-3">
        <button
          ref={heading}
          type="button"
          data-testid="deleted-heading"
          aria-expanded={open}
          title={t("deleted.intro")}
          onClick={() => useAllView.setState({ deletedOpen: !open })}
          className="flex items-center gap-1 rounded-sm text-small text-ink-meta hover:text-ink"
        >
          <ChevronRightLineIcon
            aria-hidden="true"
            className={`size-3.5 shrink-0 ${open ? "rotate-90" : ""}`}
          />
          {t("all.deleted", { count: formatCount(rows.length, language) })}
        </button>
        {open && (
          <button
            type="button"
            data-testid="deleted-empty"
            onClick={() =>
              useRequests.getState().ask({ deletePermanently: { items: rows, empty: true } })
            }
            className="ml-auto rounded-sm text-small text-ink-secondary hover:text-ink hover:underline"
          >
            {t("deleted.emptyAction")}
          </button>
        )}
      </div>
      <ActionProblemLine place="deleted" className="mt-2" />
      {open && (
        <div className="mt-2">
          {chosen.length > 0 && (
            <div
              role="toolbar"
              aria-label={t("deleted.selected", { count: chosenCount })}
              data-testid="deleted-selection"
              onKeyDown={(event) => {
                if (event.key === "Escape") useSelection.getState().clear("deleted");
              }}
              className="sticky -top-4 z-10 mb-1 flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-frame px-2 py-1 text-ui"
            >
              <input
                type="checkbox"
                data-testid="deleted-select-all"
                aria-label={t("deleted.selectAll", { count: formatCount(rows.length, language) })}
                checked={chosen.length === rows.length}
                ref={(box) => {
                  if (box) box.indeterminate = chosen.length < rows.length;
                }}
                onChange={() =>
                  chosen.length === rows.length
                    ? useSelection.getState().clear("deleted")
                    : useSelection.getState().all("deleted")
                }
                className={boxClass}
              />
              <span role="status" className="text-ink">
                {t("deleted.selected", { count: chosenCount })}
              </span>
              <button
                type="button"
                data-testid="deleted-restore-selected"
                className={buttonStyle("secondary", "sm")}
                onClick={() => restore(chosen)}
              >
                {t(chosen.length > 1 ? "deleted.restore.count" : "deleted.restore", {
                  count: chosenCount,
                })}
              </button>
              <button
                type="button"
                data-testid="deleted-delete-selected"
                className={buttonStyle("secondary", "sm")}
                onClick={() => deletePermanently(chosen)}
              >
                {t(
                  chosen.length > 1
                    ? "deleted.deletePermanently.count"
                    : "deleted.deletePermanently",
                  { count: chosenCount },
                )}
              </button>
              <button
                type="button"
                data-testid="deleted-clear"
                className={`${buttonStyle("ghost", "sm")} ml-auto`}
                onClick={() => useSelection.getState().clear("deleted")}
              >
                {t("deleted.clear")}
              </button>
            </div>
          )}
          {/* biome-ignore lint/a11y/useSemanticElements: rows of columns that select, not a table. */}
          <div role="grid" aria-multiselectable="true" aria-label={t("deleted.list")}>
            {rows.map((item) => (
              <DeletedRow
                key={item.id}
                item={item}
                wasIn={wasIn(item)}
                when={whenDeleted(item, now, language, t)}
                left={daysLeft(item, now)}
                selecting={chosen.length > 0}
                onRestore={restore}
                onDelete={deletePermanently}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
