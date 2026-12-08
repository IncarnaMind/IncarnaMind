import type { Meeting } from "../../../../core/api";
import { shortcutLabel } from "../../commands/keymap";
import { commands } from "../../commands/registry";
import { useT } from "../../i18n";
import { isLive, isWaitingForPermission, useMeetings, useMeetingTime } from "../../meetings";
import { clockTime } from "../../meetingTime";
import { useAppStore } from "../../store";
import {
  BookmarkLineIcon,
  CopyLineIcon,
  MoreLineIcon,
  PauseLineIcon,
  ResumeLineIcon,
  ScreenLineIcon,
  SettingsLineIcon,
} from "../icons";
import { CallHelpToggle } from "../MeetingBar";
import { MenuItemParts } from "../MenuItemParts";
import { menuFrameClass, menuItemClass, menuRuleClass, menuTitleClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import {
  applyMeetingWriteupTemplate,
  canChooseMeetingTemplate,
  MeetingTemplateRows,
} from "./MeetingTemplatePicker";
import { MicrophoneButton } from "./MicrophoneButton";

/**
 * The time recorded, in the sheet's head while it records: the control holds no time (#3762).
 * While the system's prompt is open nothing is recorded yet, and it says so instead.
 */
export function SheetTime({ meeting }: { meeting: Meeting }) {
  const t = useT();
  const time = clockTime(useMeetingTime(meeting));
  const waiting = isWaitingForPermission(meeting);
  return (
    <span data-testid="meeting-sheet-time" className="meeting-sheet-meta">
      <span
        aria-hidden="true"
        data-status={waiting ? "waiting" : meeting.status}
        className="recording-dot"
      />
      {waiting ? (
        <span data-testid="meeting-sheet-waiting">{t("meetings.bar.waiting")}</span>
      ) : (
        <span role="timer">{time}</span>
      )}
    </span>
  );
}

export function SheetFoot({
  meeting,
  onCopy,
}: {
  meeting: Meeting;
  onCopy: (() => Promise<void>) | null;
}) {
  const t = useT();
  const { pause, resume, chooseScreen } = useMeetings.getState();
  const recording = meeting.status === "recording";
  const shortcut = shortcutLabel("meeting.pauseResume");
  const markShortcut = shortcutLabel("meeting.mark");
  return (
    <footer data-testid="meeting-sheet-foot" data-live="" className="meeting-sheet-foot">
      <MicrophoneButton
        meeting={meeting}
        testId="meeting-sheet-mic"
        className="meeting-button meeting-button--words"
        worded
      />
      <button
        type="button"
        data-testid={recording ? "meeting-sheet-pause" : "meeting-sheet-resume"}
        aria-label={t(recording ? "meetings.bar.pause" : "meetings.bar.resume", { shortcut })}
        title={t(recording ? "meetings.bar.pause" : "meetings.bar.resume", { shortcut })}
        onClick={() => void (recording ? pause(meeting.id) : resume(meeting.id))}
        className="meeting-button meeting-button--words"
      >
        {recording ? <PauseLineIcon /> : <ResumeLineIcon />}
        <span className="meeting-button-word">
          {t(recording ? "meetings.foot.pause" : "meetings.foot.resume")}
        </span>
      </button>
      <button
        type="button"
        data-testid="meeting-sheet-mark"
        disabled={!recording}
        aria-label={t("meetings.mark.title", { shortcut: markShortcut })}
        title={t("meetings.mark.title", { shortcut: markShortcut })}
        onClick={() => void commands.run("meeting.mark")}
        className="meeting-button meeting-button--words"
      >
        <BookmarkLineIcon />
        <span className="meeting-button-word">{t("meetings.mark")}</span>
      </button>
      <button
        type="button"
        data-testid="meeting-sheet-screen"
        disabled={!recording}
        aria-label={t("meetings.screen.offer")}
        title={t("meetings.screen.offer")}
        onClick={() => void chooseScreen(meeting.id)}
        className="meeting-button meeting-button--words"
      >
        <ScreenLineIcon />
        <span className="meeting-button-word">{t("meetings.foot.screen")}</span>
      </button>
      <CallHelpToggle />
      <span className="ml-auto" />
      <SheetMore meeting={meeting} onCopy={onCopy} />
    </footer>
  );
}

/**
 * Copy transcript, the template and, while it records, Language behind one ⋯ at the foot's end:
 * the sheet is never wider than the text.
 */
export function SheetMore({
  meeting,
  onCopy,
  onRefill,
}: {
  meeting: Meeting;
  onCopy?: (() => Promise<void>) | null;
  onRefill?: () => void;
}) {
  const t = useT();
  const menu = usePopoverMenu({ align: "end", focus: "first" });
  const live = isLive(meeting);
  const showTemplates = live || canChooseMeetingTemplate(meeting);
  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        data-testid="meeting-sheet-more"
        aria-label={t("meetings.bar.more")}
        title={t("meetings.bar.more")}
        className="meeting-button meeting-button--icon meeting-sheet-more"
      >
        <MoreLineIcon />
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("meetings.bar.more")}
        className={`${menuFrameClass} w-64 max-w-[calc(100vw-16px)]`}
      >
        {menu.open && (
          <>
            {onCopy && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="meeting-sheet-copy"
                  onClick={() => {
                    menu.close();
                    void onCopy();
                  }}
                  className={`${menuItemClass} pl-2`}
                >
                  <MenuItemParts icon={CopyLineIcon} label={t("meetings.foot.copyTranscript")} />
                </button>
                {showTemplates && <hr className={menuRuleClass} />}
              </>
            )}
            {showTemplates && (
              <>
                <p className={menuTitleClass}>{t("meetings.template.chip")}</p>
                <MeetingTemplateRows
                  meeting={meeting}
                  onChoose={(id) => {
                    menu.close();
                    void applyMeetingWriteupTemplate(meeting.id, id).then((applied) => {
                      if (applied && !live) onRefill?.();
                    });
                  }}
                />
              </>
            )}
            {live && (
              <>
                <hr className={menuRuleClass} />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    menu.close();
                    useAppStore.getState().openSettings("meetings");
                  }}
                  className={`${menuItemClass} pl-2`}
                >
                  <MenuItemParts
                    icon={SettingsLineIcon}
                    label={`${t("meetings.foot.languageTip")}…`}
                  />
                </button>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
