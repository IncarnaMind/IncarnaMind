import { CANVAS_IN_CHANNEL } from "../shared/canvases";

/** Cap on flushing open Canvases' gathered `localStorage` before quit, so a hung page never blocks exit. */
export const CANVAS_QUIT_FLUSH_MS = 250;

/** Minimal guest handle needed to flush gathered `localStorage` before an ordinary quit. */
export interface CanvasQuitGuest {
  isDestroyed(): boolean;
  send(channel: string, message: unknown): void;
  executeJavaScript(code: string): Promise<unknown>;
}

/**
 * Holds an ordinary `before-quit` once while open Canvases flush their gathered `localStorage`,
 * then quits again. Never holds a quit for an update install (`closingForUpdate`), because macOS
 * takes a held quit as cancelling the install.
 */
export function createCanvasQuitFlush(
  liveGuests: () => CanvasQuitGuest[],
  quit: () => void,
  closingForUpdate: () => boolean = () => false,
  limitMs = CANVAS_QUIT_FLUSH_MS,
) {
  let flushing = false;
  let flushed = false;
  return (event: { defaultPrevented: boolean; preventDefault(): void }): boolean => {
    if (event.defaultPrevented || flushed || closingForUpdate()) return false;
    const live = liveGuests().filter((each) => !each.isDestroyed());
    if (live.length === 0) return false;
    event.preventDefault();
    if (flushing) return true;
    flushing = true;
    const flushingAll = Promise.allSettled(
      live.map((guest) => {
        guest.send(CANVAS_IN_CHANNEL, { kind: "flush" });
        return Promise.race([
          guest.executeJavaScript("0").catch(() => undefined),
          new Promise<void>((done) => setTimeout(done, limitMs)),
        ]);
      }),
    );
    void flushingAll.finally(() => {
      flushing = false;
      flushed = true;
      setTimeout(() => {
        flushed = false;
      }, 2_000).unref?.();
      setTimeout(() => {
        if (!closingForUpdate()) quit();
      }, 0);
    });
    return true;
  };
}
