import type { Meeting } from "../../core/api";
import { useMeetings } from "./meetings";
import { hasMeetingViews, meetingNoteViewFor, showMeetingNoteView } from "./meetingViews";
import { useAppStore } from "./store";

/** The tab in view with a call's Note, whose Transcript sheet its recording details are in. */
function sheetTabOf(meeting: Meeting): string | undefined {
  if (!hasMeetingViews(meeting)) return undefined;
  const shown = (useAppStore.getState().layout?.groups ?? []).map((group) =>
    group.tabs.find((tab) => tab.id === group.activeTabId),
  );
  return shown.find((tab) => tab?.item.kind === "mind" && tab.item.mindId === meeting.mindId)?.id;
}

/** Whether a Meeting's recording details are on screen: a call's only while its sheet is raised. */
export function detailsInView(meeting: Meeting): boolean {
  if (!useMeetings.getState().detailsShown[meeting.id]) return false;
  const tabId = sheetTabOf(meeting);
  return !tabId || meetingNoteViewFor(tabId, meeting.mindId) === "transcript";
}

/** Shows a Meeting's recording details, raising a call's sheet for them, or hides them. */
export function toggleDetails(meeting: Meeting): void {
  const show = !detailsInView(meeting);
  useMeetings.getState().showDetails(meeting.id, show);
  const tabId = sheetTabOf(meeting);
  if (show && tabId) showMeetingNoteView(tabId, meeting.mindId, "transcript");
}
