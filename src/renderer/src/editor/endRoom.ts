/** The Note's scroller, as far as the room at its end needs it. */
export interface EndRoomScroller {
  readonly scrollHeight: number;
  readonly scrollTop: number;
  readonly clientHeight: number;
  readonly style: Pick<CSSStyleDeclaration, "getPropertyValue" | "setProperty" | "removeProperty">;
  addEventListener(type: "scroll", listener: () => void): void;
  removeEventListener(type: "scroll", listener: () => void): void;
}

const ROOM = "--change-card-room";
const pending = new WeakMap<EndRoomScroller, () => void>();

const heldOn = (scroller: EndRoomScroller) =>
  Number.parseFloat(scroller.style.getPropertyValue(ROOM)) || 0;

/**
 * Holds `px` of room at the Note's end while a narrow window's change card docks there, so the
 * change's last line still scrolls up clear of it (#4111). It only grows while held: shrunk under
 * the User at the Note's end, the text would move.
 */
export function holdEndRoom(scroller: EndRoomScroller, px: number): void {
  pending.get(scroller)?.();
  scroller.style.setProperty(ROOM, `${Math.max(heldOn(scroller), Math.ceil(px))}px`);
}

/** Gives the room back once none of it is in sight, so the text doesn't move as the card goes. */
export function releaseEndRoom(scroller: EndRoomScroller): void {
  pending.get(scroller)?.();
  const room = heldOn(scroller);
  if (room <= 0) return;
  const stop = () => {
    scroller.removeEventListener("scroll", release);
    pending.delete(scroller);
  };
  const release = () => {
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < room) return;
    scroller.style.removeProperty(ROOM);
    stop();
  };
  release();
  if (heldOn(scroller) > 0) {
    scroller.addEventListener("scroll", release);
    pending.set(scroller, stop);
  }
}
