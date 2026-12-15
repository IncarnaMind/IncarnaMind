/**
 * Timed wait after two animation frames before `webContents.capturePage()` copies the surface
 * (#1741). This is a wait, not a presentation signal: the renderer has no event for "the frame
 * was presented" to Viz, and two `requestAnimationFrame` callbacks can fire 1–8 ms apart before
 * Viz swaps the hidden-overlay frame in. A compositor slower than this wait can still capture the
 * prior frame with the overlay in it.
 */
export const CAPTURE_PRESENT_SETTLE_MS = 100;

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/**
 * Waits two animation frames, a timed settle (`CAPTURE_PRESENT_SETTLE_MS`), and a final animation
 * frame after an overlay is hidden before `capturePage()` reads the surface. Because the renderer
 * has no event for a frame being presented to Viz, this is a bounded wait rather than a signal.
 */
export async function afterOverlayHidden(settleMs = CAPTURE_PRESENT_SETTLE_MS): Promise<void> {
  await nextFrame();
  await nextFrame();
  await new Promise<void>((done) => setTimeout(done, settleMs));
  await nextFrame();
}

/**
 * Hides `selector` inside `container` synchronously, waits until the hidden frame is presented,
 * and calls `run` if `container` is still in the document.
 */
export function afterHiddenIn(
  container: HTMLElement | null,
  selector: string,
  run: () => void,
  settleMs = CAPTURE_PRESENT_SETTLE_MS,
): void {
  const overlay = container?.querySelector<HTMLElement>(selector);
  if (overlay) overlay.style.visibility = "hidden";
  void afterOverlayHidden(settleMs).then(() => {
    if (container?.isConnected) run();
  });
}

/** The part of an element the viewer actually shows: what a capture may take of it (#118). */
export function visiblePartOf(element: HTMLElement): DOMRect {
  const own = element.getBoundingClientRect();
  const view = element.ownerDocument.defaultView;
  let left = Math.max(own.left, 0);
  let top = Math.max(own.top, 0);
  let right = Math.min(own.right, view?.innerWidth ?? own.right);
  let bottom = Math.min(own.bottom, view?.innerHeight ?? own.bottom);
  for (let node = element.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    const clips =
      style.overflowX !== "visible" ||
      style.overflowY !== "visible" ||
      style.overflow !== "visible";
    if (!clips) continue;
    const box = node.getBoundingClientRect();
    left = Math.max(left, box.left);
    top = Math.max(top, box.top);
    right = Math.min(right, box.right);
    bottom = Math.min(bottom, box.bottom);
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}
