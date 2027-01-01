import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createWheelZoom, MAX_ZOOM, MIN_ZOOM, stepZoom } from "../viewer/zoom";

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

/** The picture viewer's zoom: 1 fits the picture, and each picture stepped to starts there. */
export function usePictureZoom(
  scroller: RefObject<HTMLElement | null>,
  open: boolean,
  picture: number | undefined,
) {
  const [zoom, setZoom] = useState(1);
  const zoomNow = useRef(1);
  zoomNow.current = zoom;
  const zoomDrawn = useRef(1);
  /** The pointer, and the point of the picture under it at zoom 1, which stays there. */
  const held = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the picture changes, not when the zoom does
  useEffect(() => {
    held.current = null;
    setZoom(1);
  }, [picture]);

  useLayoutEffect(() => {
    zoomDrawn.current = zoom;
    const element = scroller.current;
    const point = held.current;
    held.current = null;
    if (!element || !point) return;
    const box = element.getBoundingClientRect();
    element.scrollLeft = point.left * zoom - (point.x - box.left);
    element.scrollTop = point.top * zoom - (point.y - box.top);
  }, [zoom, scroller]);

  const zoomTo = useCallback(
    (next: number, pointer?: { x: number; y: number }) => {
      const bounded = Math.min(Math.max(next, MIN_ZOOM), MAX_ZOOM);
      // A pinch sends its next wheel before the picture is drawn at this zoom.
      zoomNow.current = bounded;
      held.current = null;
      const element = scroller.current;
      if (element && pointer) {
        const box = element.getBoundingClientRect();
        held.current = {
          ...pointer,
          left: (element.scrollLeft + pointer.x - box.left) / zoomDrawn.current,
          top: (element.scrollTop + pointer.y - box.top) / zoomDrawn.current,
        };
      }
      setZoom(bounded);
    },
    [scroller],
  );

  const zoomSteps = useCallback(
    (steps: number) => {
      const box = scroller.current?.getBoundingClientRect();
      zoomTo(
        stepZoom(zoomNow.current, steps),
        box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : undefined,
      );
    },
    [scroller, zoomTo],
  );

  // Ctrl (or ⌘ on macOS) with the wheel and a pinch zoom about the pointer; a plain wheel scrolls.
  useEffect(() => {
    const element = scroller.current;
    if (!open || !element) return;
    const gesture = createWheelZoom({ mac: IS_MAC });
    const onKey = (event: KeyboardEvent) => gesture.keyChanged(event);
    const onBlur = () => gesture.blur();
    const onWheel = (event: WheelEvent) => {
      if (!gesture.isZoom(event)) return;
      event.preventDefault();
      event.stopPropagation();
      zoomTo(gesture.zoom(event, zoomNow.current), { x: event.clientX, y: event.clientY });
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onBlur);
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onBlur);
      element.removeEventListener("wheel", onWheel);
    };
  }, [open, scroller, zoomTo]);

  return { zoom, zoomTo, zoomSteps };
}
