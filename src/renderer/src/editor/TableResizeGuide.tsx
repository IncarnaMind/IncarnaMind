import type { Editor } from "@tiptap/react";
import { type RefObject, useEffect, useState } from "react";
import type { TableResizeGuide } from "./tableResize";

export function TableResizeGuideLayer({
  editor,
  containerRef,
}: {
  editor: Editor;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const [guide, setGuide] = useState<TableResizeGuide | null>(null);
  useEffect(() => {
    editor.storage.tableResize.onGuide = setGuide;
    return () => {
      editor.storage.tableResize.onGuide = null;
    };
  }, [editor]);
  if (!guide) return null;
  return (
    <ResizeGuideOverlay
      guide={guide}
      containerRef={containerRef}
      onPointerDown={(event) => {
        if (!guide.dragging) editor.storage.tableResize.startHoverDrag?.(event);
      }}
      onDoubleClick={(event) => {
        if (!guide.dragging) editor.storage.tableResize.autoFitHover?.(event);
      }}
      onPointerLeave={() => {
        if (!guide.dragging) editor.storage.tableResize.leaveHover?.();
      }}
    />
  );
}

export function ResizeGuideOverlay({
  guide,
  containerRef,
  onPointerDown,
  onDoubleClick,
  onPointerLeave,
}: {
  guide: TableResizeGuide;
  containerRef: RefObject<HTMLDivElement | null>;
  onPointerDown?: (event: PointerEvent) => void;
  onDoubleClick?: (event: MouseEvent) => void;
  onPointerLeave?: () => void;
}) {
  const frame = containerRef.current?.parentElement;
  if (!frame) return null;
  const origin = guide.origin ?? frame.getBoundingClientRect();
  const isHorizontal = guide.kind === "row";
  const left = guide.x - origin.left;
  const top = guide.y - origin.top;
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer-only edge resize guide; keyboard resize lives in the Table Size menu (#4045). */}
      <div
        data-testid="table-resize-guide"
        data-dragging={guide.dragging ? "true" : undefined}
        className={`table-resize-guide table-resize-guide--${isHorizontal ? "row" : "col"}`}
        onPointerDown={onPointerDown ? (e) => onPointerDown(e.nativeEvent) : undefined}
        onDoubleClick={onDoubleClick ? (e) => onDoubleClick(e.nativeEvent) : undefined}
        onPointerLeave={onPointerLeave}
        style={
          isHorizontal
            ? { left: `${left}px`, top: `${top}px`, width: `${guide.length}px` }
            : { left: `${left}px`, top: `${top}px`, height: `${guide.length}px` }
        }
      />
      {guide.dragging && guide.label && (
        <span
          data-testid="table-resize-badge"
          className="table-resize-badge"
          style={
            isHorizontal
              ? { left: `${left + guide.length + 8}px`, top: `${top - 10}px` }
              : {
                  left: `${left}px`,
                  top: `${Math.max(4, top - 28)}px`,
                  transform: "translateX(-50%)",
                }
          }
        >
          {guide.label}
        </span>
      )}
    </>
  );
}
