/**
 * The parts of the window that fail on their own, and the window itself (#1500): a tab's content
 * and a Settings page each fail alone too (#1732).
 */
export const PANEL_NAMES = [
  "window",
  "sidebar",
  "card",
  "tab",
  "assistant",
  "overlays",
  "settings",
] as const;

export type PanelName = (typeof PANEL_NAMES)[number];

/** How a test makes a panel fail: one tab's content only, and from an effect rather than a draw. */
export interface PanelFaultOptions {
  tabId?: string;
  inEffect?: boolean;
}

export const isPanelName = (value: unknown): value is PanelName =>
  PANEL_NAMES.some((name) => name === value);
