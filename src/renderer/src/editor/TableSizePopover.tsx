import { flip, offset, shift, type VirtualElement } from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatLength,
  formatLengthValue,
  type LengthUnit,
  parseLength,
  roundPx,
} from "../../../shared/lengthUnits";
import { buttonStyle, fieldClass } from "../components/ui";
import { useT } from "../i18n";
import { clearOfBadge, clearOfNoteAsk, noteCardPadding } from "./claimCardPlace";
import { Popover } from "./Popover";
import { clampRowHeight, setColumnWidthExact, setTableWidthExact } from "./tableResizeCalc";
import { activeTableTarget, commitTableDimensions } from "./tableResizeCommit";
import {
  editorLengthUnit,
  measureMaxTableWidth,
  measureMinColWidth,
  measureMinRowHeight,
  readCurrentColumnWidths,
  tableScale,
} from "./tableResizeDom";

interface TableSnapshot {
  tablePos: number;
  tableEl: HTMLTableElement;
  widths: number[];
  minColW: number;
  maxTableW: number;
  minRowH: number;
  rowIndex: number;
  rowHeight: number | null;
  unit: LengthUnit;
}

function tablePopoverAnchor(tableEl: HTMLTableElement, rowIndex: number): VirtualElement {
  return {
    contextElement: tableEl,
    getBoundingClientRect() {
      const tableBox = tableEl.getBoundingClientRect();
      const area = tableEl.closest<HTMLElement>(".mind-scroller")?.getBoundingClientRect();
      const left = area ? Math.max(tableBox.left, area.left) : tableBox.left;
      const right = area ? Math.min(tableBox.right, area.right) : tableBox.right;
      const width = Math.max(0, right - left);
      if (area) {
        const roomBelow = area.bottom - tableBox.bottom;
        const roomAbove = tableBox.top - area.top;
        const roomBeside = Math.max(area.right - tableBox.right, tableBox.left - area.left);
        if (roomBelow < 220 && roomAbove < 220 && roomBeside < 264) {
          const rowBox = tableEl.rows[rowIndex]?.getBoundingClientRect();
          if (rowBox) {
            return DOMRect.fromRect({ x: left, y: rowBox.top, width, height: rowBox.height });
          }
        }
      }
      return DOMRect.fromRect({ x: left, y: tableBox.top, width, height: tableBox.height });
    },
  };
}

function readSnapshot(editor: Editor): { snapshot: TableSnapshot; colIndex: number } | null {
  const target = activeTableTarget(editor);
  if (!target) return null;
  const scale = tableScale(target.tableEl);
  const widths = readCurrentColumnWidths(editor, target.tableNode, target.tableEl, scale);
  const minColW = measureMinColWidth(target.tableEl, scale);
  const maxTableW = measureMaxTableWidth(editor, target.tableEl, scale);
  const minRowH = measureMinRowHeight(target.tableEl, scale);
  const rowNode = target.tableNode.child(target.rowIndex);
  const rawHeight = rowNode?.attrs.height;
  const rowHeight = typeof rawHeight === "number" && rawHeight > 0 ? rawHeight : null;
  const unit = editorLengthUnit(target.tableEl);
  return {
    colIndex: target.colIndex,
    snapshot: {
      tablePos: target.tablePos,
      tableEl: target.tableEl,
      widths,
      minColW,
      maxTableW,
      minRowH,
      rowIndex: target.rowIndex,
      rowHeight,
      unit,
    },
  };
}

/**
 * Keyboard-accessible popover for typing exact column widths, table width and minimum row height
 * in the User's region units (cm or in, or with an explicit unit suffix) (#4045).
 */
export function TableSizePopover({
  editor,
  onClose,
}: {
  editor: Editor;
  onClose(refocus: boolean): void;
}) {
  const t = useT();
  const initial = useRef<ReturnType<typeof readSnapshot>>(readSnapshot(editor));
  const snapshot = initial.current?.snapshot ?? null;
  const [colIndex, setColIndex] = useState(initial.current?.colIndex ?? 0);
  const [draftWidths, setDraftWidths] = useState<number[]>(() => snapshot?.widths ?? []);
  const [widthsDirty, setWidthsDirty] = useState(false);
  const [colInput, setColInput] = useState(() =>
    snapshot
      ? formatLengthValue(snapshot.widths[initial.current?.colIndex ?? 0] ?? 0, snapshot.unit)
      : "",
  );
  const [tableInput, setTableInput] = useState(() =>
    snapshot
      ? formatLengthValue(
          snapshot.widths.reduce((s, w) => s + w, 0),
          snapshot.unit,
        )
      : "",
  );
  const [rowInput, setRowInput] = useState(() =>
    snapshot?.rowHeight ? formatLengthValue(snapshot.rowHeight, snapshot.unit) : "",
  );
  const [rowDirty, setRowDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const colField = useRef<HTMLInputElement>(null);
  const popoverAnchor = useMemo(
    () => (snapshot ? tablePopoverAnchor(snapshot.tableEl, snapshot.rowIndex) : null),
    [snapshot],
  );

  useEffect(() => {
    if (!snapshot) onClose(false);
  }, [snapshot, onClose]);

  if (!snapshot || !popoverAnchor) return null;

  const { unit, minColW, maxTableW, minRowH } = snapshot;
  const colCount = draftWidths.length;
  const mins = new Array<number>(colCount).fill(minColW);
  const minTableW = roundPx(minColW * colCount);
  const maxColW = Math.max(minColW, roundPx(maxTableW - minColW * (colCount - 1)));

  const switchColumn = (nextIndex: number) => {
    const parsed = parseLength(colInput, unit);
    const colInitialStr = formatLengthValue(draftWidths[colIndex] ?? 0, unit);
    let updated = draftWidths;
    if (
      colInput.trim() !== colInitialStr &&
      parsed !== null &&
      parsed >= minColW &&
      parsed <= maxColW
    ) {
      updated = setColumnWidthExact(draftWidths, colIndex, parsed, mins, maxTableW);
      setDraftWidths(updated);
      setWidthsDirty(true);
      setTableInput(
        formatLengthValue(
          updated.reduce((s, w) => s + w, 0),
          unit,
        ),
      );
    }
    setColIndex(nextIndex);
    setColInput(formatLengthValue(updated[nextIndex] ?? minColW, unit));
    setError(null);
  };

  const apply = () => {
    const colInitialStr = formatLengthValue(draftWidths[colIndex] ?? 0, unit);
    const tableInitialStr = formatLengthValue(
      draftWidths.reduce((s, w) => s + w, 0),
      unit,
    );
    const colChanged = colInput.trim() !== colInitialStr;
    const tableChanged = tableInput.trim() !== tableInitialStr;
    let finalWidths: number[] | null = widthsDirty ? draftWidths : null;

    if (colChanged) {
      const colPx = parseLength(colInput, unit);
      if (colPx === null || colPx < minColW - 0.5 || colPx > maxColW + 0.5) {
        setError(
          t("editor.table.sizeInvalidRange", {
            min: formatLength(minColW, unit),
            max: formatLength(maxColW, unit),
          }),
        );
        colField.current?.focus();
        return;
      }
      finalWidths = setColumnWidthExact(draftWidths, colIndex, colPx, mins, maxTableW);
    } else if (tableChanged) {
      const tablePx = parseLength(tableInput, unit);
      if (tablePx === null || tablePx < minTableW - 0.5 || tablePx > maxTableW + 0.5) {
        setError(
          t("editor.table.sizeInvalidRange", {
            min: formatLength(minTableW, unit),
            max: formatLength(maxTableW, unit),
          }),
        );
        return;
      }
      finalWidths = setTableWidthExact(draftWidths, tablePx, mins, maxTableW);
    }

    let rowUpdate: { rowIndex: number; height: number | null } | null = null;
    if (rowDirty) {
      let nextRowHeight: number | null = null;
      if (rowInput.trim() !== "") {
        const parsedRow = parseLength(rowInput, unit);
        if (parsedRow === null || parsedRow < minRowH - 0.5) {
          setError(t("editor.table.rowHeightMin", { min: formatLength(minRowH, unit) }));
          return;
        }
        nextRowHeight = clampRowHeight(parsedRow, minRowH);
      }
      rowUpdate = { rowIndex: snapshot.rowIndex, height: nextRowHeight };
    }

    commitTableDimensions(editor, snapshot.tablePos, finalWidths, rowUpdate);
    onClose(true);
  };

  return (
    <Popover
      anchor={popoverAnchor}
      placement="bottom-start"
      middleware={() => {
        const boundary = snapshot.tableEl.closest<HTMLElement>(".mind-scroller") ?? undefined;
        const pad = noteCardPadding(popoverAnchor);
        return [
          offset(8),
          flip({
            boundary,
            padding: pad,
            fallbackPlacements: ["right-start", "top-start", "left-start"],
          }),
          shift({ boundary, padding: 8 }),
          clearOfBadge(popoverAnchor),
          clearOfNoteAsk(popoverAnchor),
        ];
      }}
      initialFocus={colField}
      aria-label={t("editor.table.sizeTitle")}
      data-testid="table-size-popover"
      onDismiss={() => onClose(true)}
      className="editor-menu w-[248px] p-2.5"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
        className="flex flex-col gap-2"
      >
        <div className="flex items-center justify-between gap-1">
          <label className="text-small font-medium text-ink-secondary" htmlFor="table-col-width">
            {t("editor.table.columnWidthLabel", { index: colIndex + 1 })}
          </label>
          {colCount > 1 && (
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                data-testid="table-size-col-prev"
                aria-label={t("editor.table.prevColumn")}
                disabled={colIndex <= 0}
                onClick={() => switchColumn(colIndex - 1)}
                className="rounded px-1.5 py-0.5 text-small text-ink-secondary hover:bg-hover disabled:opacity-40"
              >
                ‹
              </button>
              <span className="text-small tabular-nums text-ink-meta">
                {colIndex + 1}/{colCount}
              </span>
              <button
                type="button"
                data-testid="table-size-col-next"
                aria-label={t("editor.table.nextColumn")}
                disabled={colIndex >= colCount - 1}
                onClick={() => switchColumn(colIndex + 1)}
                className="rounded px-1.5 py-0.5 text-small text-ink-secondary hover:bg-hover disabled:opacity-40"
              >
                ›
              </button>
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <input
            id="table-col-width"
            ref={colField}
            data-testid="table-size-col-width"
            inputMode="decimal"
            value={colInput}
            onChange={(event) => {
              const raw = event.target.value;
              setColInput(raw);
              setError(null);
              const px = parseLength(raw, unit);
              if (px !== null && px >= minColW && px <= maxColW) {
                const updated = setColumnWidthExact(draftWidths, colIndex, px, mins, maxTableW);
                setTableInput(
                  formatLengthValue(
                    updated.reduce((s, w) => s + w, 0),
                    unit,
                  ),
                );
              }
            }}
            className={`${fieldClass} h-7 min-w-0 flex-1 tabular-nums`}
          />
          <span className="w-6 text-small text-ink-meta">{unit}</span>
        </div>

        <label className="text-small font-medium text-ink-secondary" htmlFor="table-total-width">
          {t("editor.table.tableWidthLabel")}
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id="table-total-width"
            data-testid="table-size-table-width"
            inputMode="decimal"
            value={tableInput}
            onChange={(event) => {
              const raw = event.target.value;
              setTableInput(raw);
              setError(null);
              const px = parseLength(raw, unit);
              if (px !== null && px >= minTableW && px <= maxTableW) {
                const updated = setTableWidthExact(draftWidths, px, mins, maxTableW);
                setDraftWidths(updated);
                setWidthsDirty(true);
                setColInput(formatLengthValue(updated[colIndex] ?? minColW, unit));
              }
            }}
            className={`${fieldClass} h-7 min-w-0 flex-1 tabular-nums`}
          />
          <span className="w-6 text-small text-ink-meta">{unit}</span>
        </div>

        <label className="text-small font-medium text-ink-secondary" htmlFor="table-row-height">
          {t("editor.table.rowHeightLabel", { index: snapshot.rowIndex + 1 })}
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id="table-row-height"
            data-testid="table-size-row-height"
            inputMode="decimal"
            placeholder={t("editor.table.auto")}
            value={rowInput}
            onChange={(event) => {
              setRowInput(event.target.value);
              setRowDirty(true);
              setError(null);
            }}
            className={`${fieldClass} h-7 min-w-0 flex-1 tabular-nums`}
          />
          <span className="w-6 text-small text-ink-meta">{unit}</span>
        </div>

        {error && (
          <p data-testid="table-size-error" className="text-small leading-4 text-warning">
            {error}
          </p>
        )}

        <div className="mt-1 flex items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => onClose(true)}
            className={buttonStyle("ghost", "sm")}
          >
            {t("editor.table.sizeCancel")}
          </button>
          <button
            type="submit"
            data-testid="table-size-apply"
            className={buttonStyle("secondary", "sm")}
          >
            {t("format.lineSpacing.apply")}
          </button>
        </div>
      </form>
    </Popover>
  );
}
