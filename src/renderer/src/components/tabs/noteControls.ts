import { create } from "zustand";

/** The two places a Note's own controls stand in the strip that shows its tab (#3765). */
export interface NoteControlsPlace {
  /** After the strip's spacer: the check, the comments and Show conversation. */
  controls?: HTMLElement;
  /** At the strip's end, where the strip's own ⋯ stands for any other tab: the Note's ⋯. */
  more?: HTMLElement;
  /** Whether the Note's own ⋯ is mounted in `more`; false until the Note has loaded (#3815). */
  moreFilled?: boolean;
}

/**
 * Where each Note tab's own controls stand while it is the tab its strip shows: the page has no
 * row of its own, so its controls are in one row with the tabs (#3765).
 */
export const useNoteControls = create<{ byTab: Readonly<Record<string, NoteControlsPlace>> }>(
  () => ({ byTab: {} }),
);

/** Sets or takes away one of the places for `tabId`'s controls. */
export function placeNoteControls(
  tabId: string,
  which: "controls" | "more",
  element: HTMLElement | null,
): void {
  useNoteControls.setState((state) => {
    const was = state.byTab[tabId] ?? {};
    if ((was[which] ?? null) === element) return state;
    const { [which]: _gone, ...kept } = was;
    if (which === "more" && !element) delete kept.moreFilled;
    const next = element ? { ...kept, [which]: element } : kept;
    const { [tabId]: _tab, ...others } = state.byTab;
    return {
      byTab: Object.keys(next).length > 0 ? { ...others, [tabId]: next } : others,
    };
  });
}

/** Marks whether `tabId`'s Note has mounted its own ⋯ in the strip's `more` slot. */
export function setNoteMoreFilled(tabId: string, filled: boolean): void {
  useNoteControls.setState((state) => {
    const was = state.byTab[tabId] ?? {};
    if (Boolean(was.moreFilled) === filled) return state;
    const { moreFilled: _gone, ...kept } = was;
    const next = filled ? { ...kept, moreFilled: true } : kept;
    const { [tabId]: _tab, ...others } = state.byTab;
    return {
      byTab: Object.keys(next).length > 0 ? { ...others, [tabId]: next } : others,
    };
  });
}
