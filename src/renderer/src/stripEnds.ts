import { files } from "./core";
import { groupsMergedAt } from "./groupWidths";
import { windowButtonsReach } from "./windowButtons";

/**
 * What the first group's strip keeps before its tabs (`.tab-strip > .sidebar-toggle` in
 * styles.css): the sidebar's 28px button with its 8px and 6px, and on macOS, where the button
 * stands in the sidebar while it shows, the traffic lights' 76px beside it while it is hidden.
 */
export const firstGroupLead = (sidebarHidden: boolean): number =>
  files.titleBar !== "inset" ? 42 : sidebarHidden ? 76 + 34 : 0;

/**
 * What the last group's strip keeps for Windows' window buttons past the 4px every strip ends with
 * (`.tab-strip` in styles.css).
 */
export const lastGroupTrail = (): number =>
  files.titleBar === "overlay" ? Math.max(0, windowButtonsReach().right - 4) : 0;

/** What the window keeps free on each side of the card (`.workbench` in styles.css). */
export const CARD_GAP = 8;

/**
 * Whether `groups` groups share one strip even with the sidebar folded away. The fold is decided on
 * this, not on the card as it is: folding widens the card, so its own answer would undo itself.
 */
export const mergedWhenFolded = (windowWidth: number, groups: number, trail: number): boolean =>
  groupsMergedAt(windowWidth, windowWidth - 2 * CARD_GAP, groups, firstGroupLead(true), trail);
