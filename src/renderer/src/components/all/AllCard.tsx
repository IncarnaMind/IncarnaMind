import { memo, useRef } from "react";
import type { AllItem } from "../../allItems";
import { useLanguage, useT } from "../../i18n";
import { onMiddleClick } from "../../middleClick";
import { openItem } from "../../openItem";
import { InlineName } from "../InlineName";
import { ObjectMenu } from "../ObjectMenu";
import { draggedRowClass } from "../sidebarRows";
import { AllCiteAs } from "./AllCiteAs";
import { AllKindMark, CheckChip, DocumentState, RecordingDot } from "./AllParts";
import { AllPreview } from "./AllPreview";
import type { CheckWords } from "./itemWords";
import { metaLine, renameLabel } from "./itemWords";
import { useAllRow } from "./useAllRow";

export interface ItemShown {
  item: AllItem;
  check: CheckWords | null;
  /** When it was last opened here, else changed (ISO 8601). */
  at: string;
  now: Date;
  snippet: string | undefined;
}

/** One item of the grid: its preview, its name, and one line of its kind, maker and time, with its Check state. */
export const AllCard = memo(function AllCard({ item, check, at, now, snippet }: ItemShown) {
  const t = useT();
  const language = useLanguage();
  const card = useRef<HTMLDivElement>(null);
  const row = useAllRow(item, () => card.current);
  const name = item.name || t("mind.untitled");
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a cell of a grid that selects as a list does, not a table cell. */}
      {/* biome-ignore lint/a11y/useFocusableInteractive: its button takes the focus. */}
      <div
        ref={card}
        role="gridcell"
        data-testid="all-card"
        data-item={item.key}
        data-kind={item.kind}
        data-status={item.status ?? undefined}
        data-dragging={row.dragged || undefined}
        data-example={row.example || undefined}
        {...row.select.rowProps}
        {...(row.rename.renaming ? {} : row.peek)}
        {...(row.rename.renaming ? {} : row.objectMenu.rowProps)}
        {...(row.rename.renaming ? {} : row.dragSource)}
        className={`group relative flex h-[152px] min-w-0 flex-col overflow-hidden rounded-lg border ${
          row.select.selected
            ? "border-accent bg-accent-wash"
            : "border-rule bg-sheet hover:border-rule-strong"
        } ${row.dragged ? draggedRowClass : ""}`}
      >
        <AllPreview item={item} snippet={snippet} />
        <div className="flex min-w-0 items-start gap-2 px-3 pt-2 pb-2.5">
          <AllKindMark kind={item.kind} size="card" />
          <div className="flex min-w-0 flex-1 flex-col">
            {row.rename.renaming ? (
              <InlineName
                value={item.name}
                label={renameLabel(item, name, t)}
                testId="all-rename"
                {...row.rename.field(row.commitName)}
              />
            ) : (
              <button
                type="button"
                ref={row.rename.nameProps.ref}
                data-row-main
                data-all-open
                data-testid="all-open"
                title={name}
                onClick={row.select.onClick}
                {...onMiddleClick(() => openItem(item.ref))}
                onKeyDown={row.rename.nameProps.onKeyDown}
                className="min-w-0 truncate rounded-sm text-left text-ui leading-[22px] text-ink after:absolute after:inset-0 after:content-['']"
              >
                {name}
              </button>
            )}
            <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-small text-ink-meta">
              <span data-testid="all-meta" className="min-w-0 truncate">
                {metaLine(item, at, now, language, t)}
              </span>
              <CheckChip check={check} />
              <DocumentState item={item} />
              <RecordingDot item={item} />
            </span>
          </div>
          {!row.rename.renaming && (
            <div className="relative shrink-0 opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 has-[[aria-expanded=true]]:opacity-100">
              <ObjectMenu
                target={row.object}
                label={t("all.more", { name })}
                tabIndex={-1}
                here={row.here}
              />
            </div>
          )}
        </div>
      </div>
      {row.citing && item.ref.kind === "document" && (
        <AllCiteAs documentId={item.ref.id} anchor={card.current} onClose={row.closeCiting} />
      )}
    </>
  );
});
