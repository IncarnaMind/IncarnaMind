import { type CSSProperties, useLayoutEffect, useRef } from "react";
import type { Sheet } from "../../../core/documents/formats/grid";
import { useT } from "../i18n";

/** A workbook's sheets, along the foot of the view; the one shown is always in sight. */
export function SheetTabs({
  sheets,
  active,
  fileName,
  onPick,
}: {
  sheets: readonly Sheet[];
  active: number;
  fileName: string | null | undefined;
  onPick(index: number): void;
}) {
  const t = useT();
  const shown = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another sheet shown is what moves the row.
  useLayoutEffect(() => {
    shown.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  return (
    <div
      role="tablist"
      aria-label={t("viewer.sheet.tabs")}
      data-testid="viewer-sheet-tabs"
      className="viewer-sheet-tabs"
    >
      {sheets.map((each, index) => (
        <button
          key={each.name || index}
          ref={index === active ? shown : undefined}
          type="button"
          role="tab"
          aria-selected={index === active}
          data-testid="viewer-sheet-tab"
          onClick={() => onPick(index)}
          className="viewer-sheet-tab"
          data-hidden={each.hidden}
          title={each.hidden ? t("viewer.sheet.hidden") : undefined}
          style={
            each.layout?.tabColor
              ? ({ "--sheet-tab-color": each.layout.tabColor } as CSSProperties)
              : undefined
          }
        >
          {each.name || fileName || t("viewer.sheet.csv")}
        </button>
      ))}
    </div>
  );
}
