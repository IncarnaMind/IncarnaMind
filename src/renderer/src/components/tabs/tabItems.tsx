import { createContext, useContext } from "react";
import type { Meeting, TabItem } from "../../../../core/api";
import { useCanvases } from "../../canvases";
import { useT } from "../../i18n";
import { isLive, isWaitingForPermission, useMeetingOf, useMeetingTime } from "../../meetings";
import { clockTime } from "../../meetingTime";
import { useMindStatus } from "../../mindStatus";
import { useAppStore } from "../../store";
import { tabTitle } from "../../tabs";
import {
  ArtifactsLineIcon,
  DocumentLineIcon,
  HomeLineIcon,
  LibraryLineIcon,
  MindLineIcon,
} from "../icons";

/** The tab a piece of UI is in, and its group: a Citation in a Mind opens beside that group. */
export interface TabPlace {
  tabId: string;
  groupId: string;
}

export const TabPlaceContext = createContext<TabPlace | null>(null);

/** The tab this is drawn in, if it is in one. */
export const useTabPlace = () => useContext(TabPlaceContext);

export function useTabTitle(item: TabItem): string {
  const t = useT();
  // A Canvas's title is the Canvases' list's, apart from the app's store.
  useCanvases((state) => (item.kind === "canvas" ? state.canvases : null));
  return useAppStore((state) => tabTitle(state, item, t));
}

/**
 * A tab's icon: a Mind's (or what it is busy with), or the sidebar's for the Library, Home or a
 * Document. Unlike a sidebar row, every tab keeps one: a tab short of room folds to it.
 */
export function TabIcon({ item }: { item: TabItem }) {
  const kind = useAppStore((state) =>
    item.kind === "document"
      ? (state.documents.find((each) => each.id === item.documentId)?.kind ?? "pdf")
      : null,
  );
  if (item.kind === "mind") return <MindIcon mindId={item.mindId} />;
  if (item.kind === "figures") return <DocumentLineIcon kind="csv" />;
  if (item.kind === "library") return <LibraryLineIcon />;
  if (item.kind === "home") return <HomeLineIcon />;
  if (item.kind === "artifacts") return <ArtifactsLineIcon />;
  if (item.kind === "canvas") return <DocumentLineIcon kind="html" />;
  return <DocumentLineIcon kind={kind ?? "pdf"} />;
}

function MindIcon({ mindId }: { mindId: string }) {
  const t = useT();
  const status = useMindStatus(mindId);
  const meeting = useMeetingOf(mindId);
  // A Meeting recording: a small red dot (the owner's choice), grey while paused or waiting.
  if (isLive(meeting)) {
    const waiting = isWaitingForPermission(meeting);
    return (
      <span
        role="img"
        data-testid="mind-tab-recording"
        data-status={waiting ? "waiting" : meeting.status}
        aria-label={t(
          waiting
            ? "meetings.bar.waiting"
            : meeting.status === "recording"
              ? "meetings.bar.recording"
              : "meetings.bar.paused",
        )}
        className="recording-dot"
      />
    );
  }
  if (status === null) return <MindLineIcon />;
  return (
    <span
      role="img"
      data-testid="mind-tab-status"
      data-status={status}
      aria-label={status === "writing" ? t("tabs.writing") : t("approvals.answer.waiting")}
      className="tab-dot"
    />
  );
}

/** A Mind's Meeting time on its tab, ticking while it records; nothing when it has none live. */
export function MeetingTabTime({ mindId }: { mindId: string }) {
  const meeting = useMeetingOf(mindId);
  if (!isLive(meeting) || isWaitingForPermission(meeting)) return null;
  return <LiveMeetingTime meeting={meeting} />;
}

function LiveMeetingTime({ meeting }: { meeting: Meeting }) {
  return (
    <span role="timer" data-testid="mind-tab-time" className="tab-time">
      {clockTime(useMeetingTime(meeting))}
    </span>
  );
}
