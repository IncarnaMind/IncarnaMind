import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFocusReturn } from "../components/useFocusReturn";
import { useT } from "../i18n";
import { insertEmptyTable } from "./tableCommands";

export const TABLE_GRID_MAX_ROWS = 8;
export const TABLE_GRID_MAX_COLUMNS = 10;
const DEFAULT_ROWS = 3;
const DEFAULT_COLUMNS = 3;

interface PickerState {
  anchorPos: number;
  rows: number;
  columns: number;
}

export function TableGridPicker({ editor }: { editor: Editor }) {
  const t = useT();
  const [picker, setPicker] = useState<PickerState | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const movedRef = useRef(false);
  const focusFrameRef = useRef<number | null>(null);
  const closingRef = useRef(false);
  const focusReturn = useFocusReturn();

  const cancelFocusFrame = useCallback(() => {
    if (focusFrameRef.current === null) return;
    cancelAnimationFrame(focusFrameRef.current);
    focusFrameRef.current = null;
  }, []);

  const closePicker = useCallback(() => {
    closingRef.current = true;
    cancelFocusFrame();
    setPicker(null);
  }, [cancelFocusFrame]);

  const cancel = useCallback(() => {
    const overlay = popoverRef.current;
    closePicker();
    const fallback = editor.isDestroyed ? null : editor.view.dom;
    if (!focusReturn.giveBack(overlay, fallback) && !editor.isDestroyed) editor.view.focus();
  }, [closePicker, editor, focusReturn]);

  useEffect(() => {
    editor.storage.tableKeys.openGridPicker = () => {
      if (editor.isDestroyed || !editor.isEditable) return;
      focusReturn.remember();
      closingRef.current = false;
      movedRef.current = false;
      setPicker({
        anchorPos: editor.state.selection.from,
        rows: DEFAULT_ROWS,
        columns: DEFAULT_COLUMNS,
      });
    };
    return () => {
      editor.storage.tableKeys.openGridPicker = null;
    };
  }, [editor, focusReturn]);

  const isOpen = picker !== null;

  useEffect(() => {
    if (!isOpen) return;
    const focusEdge = () => {
      focusFrameRef.current = null;
      if (closingRef.current) return;
      popoverRef.current?.querySelector<HTMLButtonElement>('[data-edge="true"]')?.focus();
    };
    focusEdge();
    focusFrameRef.current = requestAnimationFrame(focusEdge);
    const onMove = () => {
      movedRef.current = true;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return;
      closePicker();
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("pointermove", onMove, { capture: true, once: true });
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      cancelFocusFrame();
      window.removeEventListener("pointermove", onMove, { capture: true });
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [isOpen, cancel, cancelFocusFrame, closePicker]);

  const activeRows = picker?.rows ?? 0;
  const activeCols = picker?.columns ?? 0;
  useEffect(() => {
    if (!isOpen || closingRef.current || activeRows === 0 || activeCols === 0) return;
    if (popoverRef.current?.contains(document.activeElement)) {
      popoverRef.current
        .querySelector<HTMLButtonElement>(
          `[data-testid="table-grid-cell-${activeRows}-${activeCols}"]`,
        )
        ?.focus();
    }
  }, [isOpen, activeRows, activeCols]);

  const anchorPos = picker?.anchorPos ?? null;
  useLayoutEffect(() => {
    const floating = popoverRef.current;
    if (anchorPos === null || !floating || editor.isDestroyed) return;
    const virtual = {
      getBoundingClientRect: () => {
        const clamped = Math.min(Math.max(anchorPos, 0), editor.state.doc.content.size);
        try {
          const coords = editor.view.coordsAtPos(clamped);
          return new DOMRect(
            coords.left,
            coords.top,
            Math.max(1, coords.right - coords.left),
            Math.max(1, coords.bottom - coords.top),
          );
        } catch {
          return editor.view.dom.getBoundingClientRect();
        }
      },
    };
    const place = () => {
      void computePosition(virtual, floating, {
        strategy: "fixed",
        placement: "bottom-start",
        middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
      }).then(({ x, y }) => {
        floating.style.left = `${x}px`;
        floating.style.top = `${y}px`;
      });
    };
    return autoUpdate(virtual, floating, place);
  }, [editor, anchorPos]);

  if (!picker) return null;

  const sizeLabel = (rows: number, columns: number) => {
    if (rows === 1 && columns === 1) return t("editor.table.sizeOneRowOneCol");
    if (rows === 1) return t("editor.table.sizeOneRow", { columns });
    if (columns === 1) return t("editor.table.sizeOneCol", { rows });
    return t("editor.table.size", { rows, columns });
  };

  const confirm = (rows: number, columns: number) => {
    const pos = Math.min(Math.max(picker.anchorPos, 0), editor.state.doc.content.size);
    closePicker();
    insertEmptyTable(editor, rows, columns, { from: pos, to: pos });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      confirm(picker.rows, picker.columns);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      event.stopPropagation();
      setPicker((prev) =>
        prev ? { ...prev, columns: Math.min(TABLE_GRID_MAX_COLUMNS, prev.columns + 1) } : null,
      );
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      setPicker((prev) => (prev ? { ...prev, columns: Math.max(1, prev.columns - 1) } : null));
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      setPicker((prev) =>
        prev ? { ...prev, rows: Math.min(TABLE_GRID_MAX_ROWS, prev.rows + 1) } : null,
      );
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      setPicker((prev) => (prev ? { ...prev, rows: Math.max(1, prev.rows - 1) } : null));
    }
  };

  const label = sizeLabel(picker.rows, picker.columns);

  return createPortal(
    <div
      ref={popoverRef}
      data-testid="table-grid-picker"
      className="editor-menu table-grid-picker"
      role="dialog"
      aria-label={t("editor.table.pickSize")}
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          popoverRef.current?.contains(event.relatedTarget)
        ) {
          return;
        }
        closePicker();
      }}
    >
      <div className="table-grid-header" data-testid="table-grid-size" aria-live="polite">
        {label}
      </div>
      <div className="table-grid">
        {Array.from({ length: TABLE_GRID_MAX_ROWS }, (_, rowIndex) => {
          const row = rowIndex + 1;
          return (
            <div key={row} className="table-grid-row">
              {Array.from({ length: TABLE_GRID_MAX_COLUMNS }, (_, colIndex) => {
                const column = colIndex + 1;
                const active = row <= picker.rows && column <= picker.columns;
                const edge = row === picker.rows && column === picker.columns;
                return (
                  <button
                    key={column}
                    type="button"
                    tabIndex={edge ? 0 : -1}
                    aria-pressed={active}
                    aria-label={sizeLabel(row, column)}
                    data-testid={`table-grid-cell-${row}-${column}`}
                    data-active={active ? "true" : undefined}
                    data-edge={edge ? "true" : undefined}
                    className="table-grid-cell"
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerMove={() => {
                      if (!movedRef.current) return;
                      setPicker((prev) =>
                        prev && (prev.rows !== row || prev.columns !== column)
                          ? { ...prev, rows: row, columns: column }
                          : prev,
                      );
                    }}
                    onKeyDown={onKeyDown}
                    onClick={() => confirm(row, column)}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
