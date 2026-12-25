/**
 * A Citation's card opens when its marker is hovered or focused, or when the
 * pointer is over its words in the cluster a neighbour draws. The one asking
 * lives outside the marker's node view, so it tells the marker with this
 * event, which the node view listens to.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const PEEK = "citation-peek";
const SHIFT_PRESS_TAKEN = "citation-shift-press-taken";
const PRESS = "citation-press";
const OPEN_MENU = '[aria-haspopup="menu"][aria-expanded="true"]';

export function useCitationPeek() {
  const [peeking, setPeeking] = useState(false);
  /** Shown only because of the keyboard's focus: no pointer, no pin asks for it. */
  const [byKeyboard, setByKeyboard] = useState(false);
  const askers = useRef(new Set<string>());
  const timer = useRef<number | undefined>(undefined);
  const settle = useCallback(() => {
    const asked = [...askers.current];
    const keyboardOnly =
      asked.length > 0 && asked.every((each) => each === "focus" || each === "card-focus");
    // On a Mac a menu opened by a right-click doesn't end the hover under it, and a card shown
    // then would lie over the menu and take its presses (#5185).
    const overMenu = !keyboardOnly && document.querySelector(OPEN_MENU) !== null;
    setPeeking((shown) => asked.length > 0 && (shown || !overMenu));
    setByKeyboard(keyboardOnly);
  }, []);
  /** `now`: the keyboard's focus shows or hides the card at once; the pointer waits (#3102). */
  const hold = useCallback(
    (source: string, on: boolean, now = false) => {
      if (on) askers.current.add(source);
      else askers.current.delete(source);
      window.clearTimeout(timer.current);
      if (now) settle();
      else timer.current = window.setTimeout(settle, askers.current.size > 0 ? 120 : 200);
    },
    [settle],
  );
  /** Lets go of what the pointer holds, as another control's keyboard focus takes over (#3102). */
  const dropPointer = useCallback(() => {
    for (const source of [...askers.current]) {
      if (source !== "focus" && source !== "card-focus") askers.current.delete(source);
    }
    window.clearTimeout(timer.current);
    settle();
  }, [settle]);
  const clear = useCallback(() => {
    askers.current.clear();
    window.clearTimeout(timer.current);
    setPeeking(false);
    setByKeyboard(false);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { peeking, byKeyboard, hold, dropPointer, clear };
}

export interface Peek {
  /** Who asks: the card stays open while anyone does. */
  source: string;
  on: boolean;
}

export const peekCitation = (marker: EventTarget, source: string, on: boolean) =>
  marker.dispatchEvent(new CustomEvent<Peek>(PEEK, { detail: { source, on } }));

/** Listens on a marker for those asking to show or hide its card. */
export function onPeek(marker: EventTarget, listener: (peek: Peek) => void): () => void {
  const handle = (event: Event) => {
    if (event instanceof CustomEvent) listener(event.detail as Peek);
  };
  marker.addEventListener(PEEK, handle);
  return () => marker.removeEventListener(PEEK, handle);
}

/**
 * Tells a Citation's marker that `ShiftClickSelection` took a Shift-press on it (#3697).
 * Dispatched directly on the marker before `view.dispatch` can reparent the node view inside
 * an inline decoration (which would stop `mousedown` from bubbling to React's `onMouseDown`).
 */
export const notifyShiftPressTaken = (marker: EventTarget) =>
  marker.dispatchEvent(new CustomEvent(SHIFT_PRESS_TAKEN));

/** Listens on a marker for a Shift-press taken by the editor to extend the selection. */
export function onShiftPressTaken(marker: EventTarget, listener: () => void): () => void {
  marker.addEventListener(SHIFT_PRESS_TAKEN, listener);
  return () => marker.removeEventListener(SHIFT_PRESS_TAKEN, listener);
}

/**
 * The card the pointer over a Citation's marker asks for: the marker's own, which it holds with
 * `hold`, or, over a neighbour's words in the cluster the marker draws, that neighbour's.
 */
export function pointedCard(
  own: () => EventTarget | null,
  hold: (source: string, on: boolean) => void,
) {
  let pointed: EventTarget | null = null;
  const ask = (target: EventTarget, on: boolean) => {
    if (target === own()) hold("pointer", on);
    else peekCitation(target, "cluster", on);
  };
  return {
    /** The pointer is over `target`'s words, or no one's: that card shows and the one it left goes. */
    pointAt(target: EventTarget | null) {
      if (target === pointed) return;
      const before = pointed;
      pointed = target;
      if (before) ask(before, false);
      if (target) ask(target, true);
    },
    /**
     * The keyboard's focus took over (#3102): a neighbour's card the pointer asked for goes, so the
     * next move over its words asks for it again. The marker's own hold goes only when the focus
     * went to another control (`ownToo`); the caller drops it.
     */
    keyboardTookOver(ownToo: boolean) {
      if (pointed !== null && pointed !== own()) {
        peekCitation(pointed, "cluster", false);
        pointed = null;
      } else if (ownToo) pointed = null;
    },
  };
}

/** Citations side by side whose words were pressed together: their cards, one at a time. */
export interface CitationRun {
  /** This card's place among them, from 1, and how many there are. */
  at: number;
  total: number;
  /** The step that showed this card from its neighbour's, whose control keeps the focus. */
  came?: -1 | 1;
  /** Shows the card of the Citation before (-1) or after (1) this one instead. */
  go(step: -1 | 1): void;
}

/**
 * The words a Citation follows were pressed (#4155): its card opens at once and stays, as a
 * press on its marker keeps it. Null closes it, as Esc would.
 */
export const pressCitation = (marker: EventTarget, press: { run: CitationRun | null } | null) =>
  marker.dispatchEvent(new CustomEvent(PRESS, { detail: press }));

/** Listens on a marker for a press on its words (`pressCitation`). */
export function onPressCitation(
  marker: EventTarget,
  listener: (press: { run: CitationRun | null } | null) => void,
): () => void {
  const handle = (event: Event) => {
    if (event instanceof CustomEvent) listener(event.detail as { run: CitationRun | null } | null);
  };
  marker.addEventListener(PRESS, handle);
  return () => marker.removeEventListener(PRESS, handle);
}
