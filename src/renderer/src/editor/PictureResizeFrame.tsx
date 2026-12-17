import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useT } from "../i18n";
import { asOneStep } from "./editorUndo";
import { PictureSizePopover } from "./PictureSizePopover";
import {
  actualPictureSize,
  EXPORT_PICTURE_MAX_WIDTH,
  fitPictureSize,
  PICTURE_RESIZE_LARGE_STEP,
  PICTURE_RESIZE_STEP,
  PICTURE_SIZE_EVENT,
  type PictureCorner,
  type PictureSize,
  pictureMetrics,
  selectedResizablePicture,
  sizeFromCornerDrag,
  sizeFromStep,
} from "./pictureResize";
import { editorLengthUnit } from "./tableResizeDom";

const CORNERS: readonly PictureCorner[] = ["nw", "ne", "sw", "se"];

export interface PictureResizeFrameProps {
  editor: Editor;
  node: ProseMirrorNode;
  getPos: () => number | undefined;
  imageRef: RefObject<HTMLImageElement | null>;
  selected: boolean;
  editable: boolean;
  inline?: boolean;
  updateAttributes: (attrs: Record<string, unknown>) => void;
  onReturnFocus: () => void;
  children: ReactNode;
  overlay?: ReactNode;
}

export function PictureResizeFrame({
  editor,
  node,
  getPos,
  imageRef,
  selected,
  editable,
  inline = false,
  updateAttributes,
  onReturnFocus,
  children,
  overlay,
}: PictureResizeFrameProps) {
  const t = useT();
  const [draftSize, setDraftSize] = useState<PictureSize | null>(null);
  const [sizingOpen, setSizingOpen] = useState(false);
  const draftRef = useRef<PictureSize | null>(null);
  const cleanupDrag = useRef<(() => void) | null>(null);
  const frameRef = useRef<HTMLDivElement & HTMLSpanElement>(null);
  const seHandleRef = useRef<HTMLSpanElement>(null);
  const keepHandleFocusRef = useRef(false);

  useEffect(() => () => cleanupDrag.current?.(), []);

  useEffect(() => {
    if (!selected || !editable || editor.isDestroyed) {
      setSizingOpen(false);
    }
  }, [editor, selected, editable]);

  useLayoutEffect(() => {
    if (!editable || editor.isDestroyed) return;
    const onOpen = () => {
      const picture = selectedResizablePicture(editor);
      if (picture && picture.pos === getPos()) setSizingOpen(true);
    };
    editor.view.dom.addEventListener(PICTURE_SIZE_EVENT, onOpen);
    return () => {
      if (!editor.isDestroyed) editor.view.dom.removeEventListener(PICTURE_SIZE_EVENT, onOpen);
    };
  }, [editor, editable, getPos]);

  const savedWidth =
    typeof node.attrs.width === "number" && node.attrs.width > 0 ? node.attrs.width : undefined;
  const savedHeight =
    typeof node.attrs.height === "number" && node.attrs.height > 0 ? node.attrs.height : undefined;
  const displayWidth = draftSize?.width ?? savedWidth;
  const displayHeight = draftSize?.height ?? (savedWidth !== undefined ? savedHeight : undefined);

  useLayoutEffect(() => {
    if (!keepHandleFocusRef.current || !selected) return;
    keepHandleFocusRef.current = false;
    const handle = seHandleRef.current;
    if (handle && document.activeElement !== handle) handle.focus();
  });

  const commitSize = (size: PictureSize) => {
    if (size.width === savedWidth && size.height === savedHeight) return;
    const handleWasFocused =
      seHandleRef.current !== null && document.activeElement === seHandleRef.current;
    if (handleWasFocused) keepHandleFocusRef.current = true;
    const at = getPos();
    asOneStep(editor, () => {
      if (at !== undefined && !editor.isDestroyed && editor.state.doc.nodeAt(at)) {
        const tr = editor.state.tr.setNodeMarkup(at, undefined, {
          ...node.attrs,
          width: size.width,
          height: size.height,
        });
        if (tr.doc.nodeAt(at)) tr.setSelection(NodeSelection.create(tr.doc, at));
        editor.view.dispatch(tr);
      } else {
        updateAttributes({ width: size.width, height: size.height });
      }
    });
    if (handleWasFocused) {
      requestAnimationFrame(() => {
        if (seHandleRef.current && document.activeElement !== seHandleRef.current) {
          seHandleRef.current.focus();
        }
      });
    }
  };

  const startDrag = (corner: PictureCorner, event: React.PointerEvent<HTMLElement>) => {
    if (!editable || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const { current, drawn, minWidth, maxWidth } = pictureMetrics(node, imageRef.current);
    const startX = event.clientX;
    const startY = event.clientY;
    draftRef.current = null;

    const stop = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      cleanupDrag.current = null;
      const finalSize = draftRef.current;
      draftRef.current = null;
      setDraftSize(null);
      if (
        commit &&
        finalSize &&
        (finalSize.width !== current.width || finalSize.height !== current.height)
      ) {
        commitSize(finalSize);
      }
    };
    const onMove = (move: PointerEvent) => {
      const next = sizeFromCornerDrag(
        corner,
        drawn,
        { dx: move.clientX - startX, dy: move.clientY - startY },
        maxWidth,
        minWidth,
        current,
      );
      if (next.width === current.width && next.height === current.height) {
        if (draftRef.current !== null) {
          draftRef.current = null;
          setDraftSize(null);
        }
        return;
      }
      draftRef.current = next;
      setDraftSize(next);
    };
    const onUp = () => stop(true);
    const onCancel = () => stop(false);
    const onKey = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      stop(false);
    };

    cleanupDrag.current?.();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    cleanupDrag.current = () => stop(false);
  };

  const onHandleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (
      !editable ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.nativeEvent.isComposing
    )
      return;
    const step = event.shiftKey ? PICTURE_RESIZE_LARGE_STEP : PICTURE_RESIZE_STEP;
    const { current, natural, aspect, minWidth, maxWidth } = pictureMetrics(node, imageRef.current);
    if (
      event.key === "ArrowRight" ||
      event.key === "ArrowDown" ||
      event.key === "+" ||
      event.key === "="
    ) {
      event.preventDefault();
      event.stopPropagation();
      commitSize(sizeFromStep(current, aspect, step, maxWidth, minWidth));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "-") {
      event.preventDefault();
      event.stopPropagation();
      commitSize(sizeFromStep(current, aspect, -step, maxWidth, minWidth));
    } else if (event.key === "0") {
      event.preventDefault();
      event.stopPropagation();
      commitSize(actualPictureSize(natural, maxWidth));
    } else if (event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      commitSize(fitPictureSize(aspect, maxWidth));
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      setSizingOpen(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onReturnFocus();
    }
  };

  const showHandles = selected && editable;
  const metrics = showHandles ? pictureMetrics(node, imageRef.current) : null;
  const Tag = inline ? "span" : "div";

  const hasStoredRatio = displayWidth !== undefined && displayHeight !== undefined;

  return (
    <Tag
      ref={frameRef}
      className={inline ? "mind-picture-frame mind-picture-frame--inline" : "mind-picture-frame"}
      data-picture-resizing={draftSize ? "true" : undefined}
      data-stored-ratio={hasStoredRatio ? "true" : undefined}
      style={
        displayWidth !== undefined
          ? {
              width: `${displayWidth}px`,
              ...(displayHeight !== undefined && {
                aspectRatio: `${displayWidth} / ${displayHeight}`,
              }),
            }
          : undefined
      }
    >
      {children}
      {!draftSize && overlay}
      {showHandles &&
        CORNERS.map((corner) => {
          if (corner === "se") {
            const currentWidth = draftSize?.width ?? metrics?.current.width ?? 0;
            const currentHeight = draftSize?.height ?? metrics?.current.height ?? 0;
            return (
              <span
                key={corner}
                ref={seHandleRef}
                role="slider"
                tabIndex={0}
                data-picture-resize={corner}
                data-testid={`picture-resize-${corner}`}
                className={`mind-picture-handle mind-picture-handle--${corner}`}
                aria-label={t("editor.picture.resize")}
                aria-valuemin={metrics?.minWidth ?? 1}
                aria-valuemax={metrics?.maxWidth ?? EXPORT_PICTURE_MAX_WIDTH}
                aria-valuenow={currentWidth}
                aria-valuetext={`${currentWidth} × ${currentHeight}`}
                title={t("editor.picture.resize")}
                onPointerDown={(event) => startDrag(corner, event)}
                onKeyDown={onHandleKeyDown}
              />
            );
          }
          return (
            <button
              key={corner}
              type="button"
              data-picture-resize={corner}
              data-testid={`picture-resize-${corner}`}
              className={`mind-picture-handle mind-picture-handle--${corner}`}
              tabIndex={-1}
              aria-label={t("editor.picture.resize")}
              title={t("editor.picture.resize")}
              onPointerDown={(event) => startDrag(corner, event)}
            />
          );
        })}
      {draftSize && (
        <span
          className="mind-picture-size-badge"
          data-testid="picture-size-badge"
          aria-live="polite"
        >
          {draftSize.width} × {draftSize.height}
        </span>
      )}
      {sizingOpen && metrics && frameRef.current && (
        <PictureSizePopover
          anchor={frameRef.current}
          current={metrics.current}
          aspect={metrics.aspect}
          minWidth={metrics.minWidth}
          maxWidth={metrics.maxWidth}
          unit={editorLengthUnit(imageRef.current)}
          onApply={(size) => {
            setSizingOpen(false);
            commitSize(size);
            onReturnFocus();
          }}
          onClose={() => {
            setSizingOpen(false);
            onReturnFocus();
          }}
        />
      )}
    </Tag>
  );
}
