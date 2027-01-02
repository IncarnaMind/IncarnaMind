import {
  createContext,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { LayoutTab, Meeting, TabItem } from "../../../../core/api";
import { useAllView } from "../../allView";
import { useCanvases } from "../../canvases";
import { shortcutLabel } from "../../commands/keymap";
import { withKeys } from "../../editor/withShortcut";
import { useT } from "../../i18n";
import { folderName } from "../../linkedFolders";
import { isLive, isWaitingForPermission, useMeetingOf, useMeetingTime } from "../../meetings";
import { clockTime } from "../../meetingTime";
import { useMindStatus } from "../../mindStatus";
import { useAppStore } from "../../store";
import { tabTitle } from "../../tabs";
import {
  CloseLineIcon,
  DocumentLineIcon,
  GridLineIcon,
  HomeLineIcon,
  MindLineIcon,
  PinLineIcon,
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
  const folderId = useAllView((state) =>
    item.kind === "library" && state.folderIds.size === 1
      ? ([...state.folderIds][0] ?? null)
      : null,
  );
  return useAppStore((state) => {
    if (folderId) {
      const group = state.library?.groups.find((each) => each.id === folderId);
      if (group) return group.name;
      const linked = state.linkedFolders.find((each) => each.id === folderId);
      if (linked) return folderName(linked.path);
      const diskFolder = state.folders.find((each) => each.id === folderId);
      if (diskFolder) return diskFolder.name;
    }
    return tabTitle(state, item, t);
  });
}

/**
 * A tab's icon: a Mind's (or what it is busy with), or the sidebar's for All, Home or a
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
  if (item.kind === "library") return <GridLineIcon />;
  if (item.kind === "home") return <HomeLineIcon />;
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

/** Whether a Mind's tab shows a live recording clock right now. */
export function useHasMeetingTabTime(mindId: string | null): boolean {
  const meeting = useMeetingOf(mindId ?? "");
  return mindId !== null && isLive(meeting) && !isWaitingForPermission(meeting);
}

/** Measures a tab's trailing controls while a live clock widens them, so the title reserves the same room. */
export function useTabTailWidth(
  tail: RefObject<HTMLSpanElement | null>,
  hasLiveTime: boolean,
): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!hasLiveTime) {
      setWidth(null);
      return;
    }
    const element = tail.current;
    if (!element) return;
    const measure = () => setWidth(element.offsetWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [tail, hasLiveTime]);
  return width;
}

/** Trailing tab controls (recording timer and close/unpin) rendered outside role="tab" (#3600). */
export function TabTail({
  tab,
  title,
  timeId,
  tailRef,
  onShow,
}: {
  tab: LayoutTab;
  title: string;
  timeId?: string;
  tailRef: RefObject<HTMLSpanElement | null>;
  onShow(): void;
}) {
  const t = useT();
  const { changeLayout, closeTab } = useAppStore.getState();
  const pressedUndrawnClose = useRef(false);
  return (
    <span ref={tailRef} className="tab-tail">
      {tab.item.kind === "mind" && <MeetingTabTime mindId={tab.item.mindId} id={timeId} />}
      {tab.pinned ? (
        <button
          type="button"
          tabIndex={-1}
          data-testid="tab-unpin"
          aria-label={t("tabs.unpin", { title })}
          title={t("tabs.unpin", { title })}
          onClick={(event) => {
            event.stopPropagation();
            void changeLayout({ type: "pin", tabId: tab.id, pinned: false });
          }}
          className="tab-close"
        >
          <PinLineIcon />
        </button>
      ) : (
        <button
          type="button"
          // The tab is the keyboard stop; ⌘W closes it from there.
          tabIndex={-1}
          data-testid="tab-close"
          aria-label={t("tabs.close", { title })}
          title={withKeys(t, t("tabs.close", { title }), shortcutLabel("tab.close"))}
          onPointerDown={(event) => {
            // A tap is hit-tested before it hovers the tab, so it can land on a ✕ not yet drawn;
            // the tab's hover then draws it under the finger before the click arrives.
            pressedUndrawnClose.current = getComputedStyle(event.currentTarget).opacity === "0";
          }}
          onClick={(event) => {
            event.stopPropagation();
            // A press from the keyboard or a screen reader counts no clicks and closes, as its name says.
            const onTheTab = pressedUndrawnClose.current && event.detail > 0;
            pressedUndrawnClose.current = false;
            if (onTheTab) onShow();
            else closeTab(tab.id);
          }}
          className="tab-close"
        >
          <CloseLineIcon />
        </button>
      )}
    </span>
  );
}

/** A Mind's Meeting time on its tab, ticking while it records; nothing when it has none live. */
export function MeetingTabTime({ mindId, id }: { mindId: string; id?: string }) {
  const meeting = useMeetingOf(mindId);
  if (!isLive(meeting) || isWaitingForPermission(meeting)) return null;
  return <LiveMeetingTime meeting={meeting} id={id} />;
}

function LiveMeetingTime({ meeting, id }: { meeting: Meeting; id?: string }) {
  const t = useT();
  const time = clockTime(useMeetingTime(meeting));
  const status = t(
    meeting.status === "recording" ? "meetings.bar.recording" : "meetings.bar.paused",
  );
  return (
    <span
      id={id}
      role="timer"
      aria-live="off"
      aria-label={t("tabs.recordingTime", { status, time })}
      data-testid="mind-tab-time"
      className="tab-time"
    >
      {time}
    </span>
  );
}
