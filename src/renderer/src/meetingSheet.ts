import { create } from "zustand";
import { currentTabOf } from "./layoutSlice";
import { useMeetings } from "./meetings";
import { showMeetingNoteView, useMeetingNoteView } from "./meetingViews";
import { setColumnOpen } from "./ownAiInNote";
import { useAppStore, type ViewerTarget } from "./store";

/**
 * The sheet's own state beside the tab's view (the Transcript is the view the sheet shows): the
 * first tip seen, the place a Citation asked it to open at, and `refocus`, which counts each fold
 * that gives the focus back to the control's chevron, by tab.
 */
export const useSheet = create<{
  tipSeen: boolean;
  cited: ViewerTarget | null;
  refocus: Record<string, number>;
}>(() => ({ tipSeen: false, cited: null, refocus: {} }));

/** The Transcript is the tab's view the sheet shows over the Note: ⌘K and ⌥⌘← ⌥⌘→ raise it too. */
export const useSheetOpen = (tabId: string | undefined, mindId: string) =>
  useMeetingNoteView(tabId, mindId) === "transcript";

/** Opened upward the conversation would lie over the sheet; in the window's column it stays beside. */
function clearSheetOfConversation(): void {
  if (typeof document !== "undefined" && !document.querySelector('[data-testid="note-column"]')) {
    setColumnOpen(false);
  }
}

export function setSheet(tabId: string, mindId: string, open: boolean): void {
  if (open) clearSheetOfConversation();
  useSheet.setState((state) => ({ tipSeen: true, cited: open ? state.cited : null }));
  showMeetingNoteView(tabId, mindId, open ? "transcript" : "notes");
}

/** Folds the sheet from inside it (Esc, Hide): the focus goes back to the chevron it rose from. */
export function foldSheet(tabId: string, mindId: string): void {
  useSheet.setState((state) => ({
    cited: null,
    refocus: { ...state.refocus, [tabId]: (state.refocus[tabId] ?? 0) + 1 },
  }));
  showMeetingNoteView(tabId, mindId, "notes");
}

/**
 * A Citation of a meeting's Transcript, pressed in a reply: the sheet rises over that meeting's
 * Note at the line cited, washed as a found quote is. False when the Citation isn't to a meeting's
 * Transcript shown in this window, so the caller opens it as any Citation.
 */
export function showCitedInTranscript(cited: ViewerTarget): boolean {
  const meeting = useMeetings
    .getState()
    .meetings.find((each) => each.transcript?.documentId === cited.documentId);
  if (meeting?.kind !== "meeting") return false;
  const { layout } = useAppStore.getState();
  const current = currentTabOf(layout);
  const tab =
    current?.item.kind === "mind" && current.item.mindId === meeting.mindId
      ? current
      : layout?.groups
          .flatMap((group) => group.tabs)
          .find((each) => each.item.kind === "mind" && each.item.mindId === meeting.mindId);
  if (!tab) return false;
  clearSheetOfConversation();
  useSheet.setState((state) => ({
    tipSeen: true,
    cited: { ...cited, request: (state.cited?.request ?? 0) + 1 },
  }));
  showMeetingNoteView(tab.id, meeting.mindId, "transcript");
  return true;
}
