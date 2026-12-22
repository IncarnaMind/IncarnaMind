import { useSyncExternalStore } from "react";
import { groupsMergedAt } from "./groupWidths";
import { useCardWidth } from "./layoutSlice";

const subscribeToResize = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};

/** The window's width, followed as it is resized. */
export const useWindowWidth = () =>
  useSyncExternalStore(subscribeToResize, () => window.innerWidth);

/**
 * Whether there is no room for groups side by side: they merge into one
 * strip, in a narrow window or a narrow card (`groupsMergedAt`).
 */
export function useGroupsMerged(): boolean {
  const windowWidth = useWindowWidth();
  // Only a change of the answer draws again, not every pixel the card is resized by.
  return useCardWidth((state) =>
    groupsMergedAt(windowWidth, state.width, state.groups, state.lead, state.trail),
  );
}
