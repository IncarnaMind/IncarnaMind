import type { ComparisonQuestion } from "../../../core/api";
import { comparisonLabelOf } from "../../../shared/comparisons";
import type { ComparisonTableHandle } from "../comparisonTableState";
import { showComparisonColumn } from "../comparisonTableWhole";
import { EyeLineIcon } from "../components/icons";
import { MenuItemParts } from "../components/MenuItemParts";
import { ObjectMenu } from "../components/ObjectMenu";
import { menuItemClass, menuTitleClass } from "../components/ui";
import { useT } from "../i18n";

/**
 * A comparison table's own ⋯ (#1837): turned into a plain table, exported, removed, and every
 * hidden column shown again. The actions themselves are commands, so ⌘K reaches them wherever
 * the table has focus.
 */
export function ComparisonTableMenu({
  handle,
  hidden,
}: {
  handle: ComparisonTableHandle;
  hidden: readonly ComparisonQuestion[];
}) {
  const t = useT();
  return (
    <ObjectMenu
      target={{ kind: "comparisonTable", id: handle.tableId }}
      label={t("comparison.table.more")}
      className="comparison-action comparison-table-menu"
      tabIndex={-1}
      testId="comparison-table"
      foot={(close) =>
        hidden.length > 0 && (
          <>
            <div className={menuTitleClass}>
              {t("comparison.column.hiddenMenu", { count: hidden.length })}
            </div>
            {hidden.map((question) => (
              <button
                key={question.id}
                type="button"
                role="menuitem"
                data-testid={`comparison-column-show-${question.id}`}
                className={`${menuItemClass} pl-2`}
                onClick={() => {
                  close();
                  showComparisonColumn(handle, question.id);
                }}
              >
                <MenuItemParts
                  icon={EyeLineIcon}
                  label={t("comparison.column.show", { label: comparisonLabelOf(question) })}
                />
              </button>
            ))}
          </>
        )
      }
    />
  );
}
