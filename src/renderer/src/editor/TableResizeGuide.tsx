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
  return <ResizeGuideOverlay guide={guide} containerRef={containerRef} />;
}

export function ResizeGuideOverlay({
  guide,
  containerRef,
}: {
  guide: TableResizeGuide;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const frame = containerRef.current?.parentElement;
  if (!frame) return null;
  const origin = guide.origin ?? frame.getBoundingClientRect();
  const isHorizontal = guide.kind === "row";
  const left = guide.x - origin.left;
  const top = guide.y - origin.top;
  return (
    <>
      <div
        data-testid="table-resize-guide"
        data-dragging={guide.dragging ? "true" : undefined}
        className={`table-resize-guide table-resize-guide--${isHorizontal ? "row" : "col"}`}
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
