import { create } from "zustand";

/** What takes the focus where one arrives: the card itself, its Next, or still the Note's text. */
export type WalkFocus = "card" | "next" | "note";

interface Walking {
  /** The mark whose card was reached from the check card or from another place's (#5037). */
  markKey: string;
  focus: WalkFocus;
}

/** By tab, else by Mind: the place needing a look one has gone to, while its card is open (`lookWalk.ts`). */
export const useWalking = create<{ at: Readonly<Record<string, Walking>> }>()(() => ({ at: {} }));

export function setWalking(place: string, walking: Walking | null): void {
  useWalking.setState(({ at }) => {
    const { [place]: before, ...rest } = at;
    if (walking) return { at: { ...rest, [place]: walking } };
    return before ? { at: rest } : { at };
  });
}

export const walkingAt = (place: string, markKey: string): Walking | null => {
  const walking = useWalking.getState().at[place];
  return walking?.markKey === markKey ? walking : null;
};

/** The same sentence under the id its new check has: it stays the place gone to. */
export function carryWalking(place: string, markKey: string): void {
  const walking = useWalking.getState().at[place];
  if (walking) setWalking(place, { ...walking, markKey });
}
