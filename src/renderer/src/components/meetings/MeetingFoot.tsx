import { isMacOS } from "@tiptap/core";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import type { Meeting } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { useConnectedAgentsRead, useNoteAgentsRead, useReadAgentsToAsk } from "../../askYourAi";
import { shortcutLabel } from "../../commands/keymap";
import { useT } from "../../i18n";
import { currentTabOf } from "../../layoutSlice";
import { setTemplateProblem, useTemplateProblem } from "../../meetingNotesAsked";
import { isLive, isWaitingForPermission, useMeetingOf, useMeetings } from "../../meetings";
import {
  focusTaken,
  showMeetingNoteView,
  useMeetingNoteView,
  useMeetingViewFocus,
} from "../../meetingViews";
import { isGoing, setColumnOpen, useActiveConversation } from "../../ownAiInNote";
import { useRequests } from "../../requests";
import { useAppStore, type ViewerTarget } from "../../store";
import { openTranscriptBeside } from "../../transcripts";
import { TranscriptHeadLine } from "../../viewer/TranscriptHeadLine";
import {
  MeetingTranscriptView,
  type SheetTranscriptActions,
  type SpeakerReviewOpener,
} from "../../viewer/TranscriptView";
import { type ViewerFrame, ViewerFrameContext } from "../../viewer/ViewerHeader";
import {
  meetingWriteNotesRequest,
  useNotesAsked,
  writeMeetingNotes,
} from "../../writeMeetingNotes";
import { CallEndingLine } from "../CallEndingLine";
import { CaptureDetails, CaptureDetailsToggle, CaptureProblem } from "../CaptureDetails";
import {
  ChevronDownLineIcon,
  OpenBesideLineIcon,
  ResumeLineIcon,
  SearchLineIcon,
  StopLineIcon,
} from "../icons";
import { MeetingLines } from "../MeetingBar";
import { MeetingAudioLine, raiseMeetingDetails } from "../MeetingInMind";
import { ProblemLine } from "../ProblemLine";
import { SharedScreenLine } from "../SharedScreenLine";
import { TipPopover } from "../TipPopover";
import { TranscriptLines } from "../TranscriptLines";
import { useTabPlace } from "../tabs/tabItems";
import { buttonStyle } from "../ui";
import { useTip } from "../useTip";
import { CaptureLine } from "./CaptureLine";
import { LevelBars, levelName } from "./LevelBars";
import { MeetingAgentUnavailable } from "./MeetingAgentNotes";
import { SheetFoot, SheetMore, SheetTime } from "./MeetingSheetFoot";
import { canChooseMeetingTemplate } from "./MeetingTemplatePicker";

/**
 * The sheet's own state beside the tab's view (the Transcript is the view the sheet shows): the
 * first tip seen, the place a Citation asked it to open at, and `refocus`, which counts each fold
 * that gives the focus back to the control's chevron, by tab.
 */
const useSheet = create<{
  tipSeen: boolean;
  cited: ViewerTarget | null;
  refocus: Record<string, number>;
}>(() => ({ tipSeen: false, cited: null, refocus: {} }));

/** The Transcript is the tab's view the sheet shows over the Note: ⌘K and ⌥⌘← ⌥⌘→ raise it too. */
export const useSheetOpen = (tabId: string | undefined, mindId: string) =>
  useMeetingNoteView(tabId, mindId) === "transcript";

/** Opened upward the conversation would lie over the sheet; in the window's column it stays beside. */
function clearSheetOfConversation(): void {
  if (!document.querySelector('[data-testid="note-column"]')) setColumnOpen(false);
}

function setSheet(tabId: string, mindId: string, open: boolean): void {
  if (open) clearSheetOfConversation();
  useSheet.setState((state) => ({ tipSeen: true, cited: open ? state.cited : null }));
  showMeetingNoteView(tabId, mindId, open ? "transcript" : "notes");
}

/** Folds the sheet from inside it (Esc, Hide): the focus goes back to the chevron it rose from. */
function foldSheet(tabId: string, mindId: string): void {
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

/** Whether the meeting's control stands at the Note's foot: from the first second on, as the meeting's one place. */
export function useMeetingFootShown(mindId: string): boolean {
  const meeting = useMeetingOf(mindId);
  return !!meeting && meeting.kind === "meeting" && meeting.status !== "ready";
}

const MICROPHONE_PROBLEMS: Partial<Record<Meeting["sources"]["microphone"], MessageKey>> = {
  denied: "meetings.foot.micDenied",
  silent: "meetings.foot.micSilent",
  unavailable: "meetings.foot.micMissing",
  ended: "meetings.foot.micEnded",
};

/**
 * The meeting's one control at the Note's foot, left of the Note's input (#3762): the live dot,
 * the time and the level bars, which open the Transcript over the Note, and Stop. After Stop, the
 * time it ran and Resume, with Write notes above.
 */
export function MeetingFoot({ mindId }: { mindId: string }) {
  const meeting = useMeetingOf(mindId);
  return meeting ? <Foot mindId={mindId} meeting={meeting} /> : null;
}

/**
 * ⌘K's Delete audio asks where the audio's line is: the sheet rises in the tab in front with its
 * recording details open at the question. Folded with the question still open, the audio is kept,
 * as Keep it does.
 */
function useAudioQuestionInSheet(meeting: Meeting, tabId: string, open: boolean): void {
  const asked = useRequests((state) => state.deleteAudio?.meetingId === meeting.id);
  const inFront = useAppStore((state) => currentTabOf(state.layout)?.id === tabId);
  const recording = meeting.status === "recording";
  const raised = useRef(false);
  const { id, mindId } = meeting;
  useEffect(() => {
    if (!asked || !inFront || recording) return;
    raised.current = true;
    raiseMeetingDetails(tabId, { id, mindId });
  }, [asked, inFront, recording, tabId, id, mindId]);
  const wasOpen = useRef(open);
  useEffect(() => {
    const folded = wasOpen.current && !open;
    wasOpen.current = open;
    if (!folded || !raised.current) return;
    raised.current = false;
    const requests = useRequests.getState();
    if (requests.deleteAudio?.meetingId === id) requests.clear("deleteAudio");
  }, [open, id]);
}

function Foot({ mindId, meeting }: { mindId: string; meeting: Meeting }) {
  const t = useT();
  const tabId = useTabPlace()?.tabId ?? "";
  const open = useSheetOpen(tabId, mindId);
  const refocus = useSheet((state) => state.refocus[tabId] ?? 0);
  const live = isLive(meeting);
  const paused = meeting.status === "paused";
  const waiting = isWaitingForPermission(meeting);
  const { stop, resume, openSettings } = useMeetings.getState();
  const keys = shortcutLabel("meeting.nextView");
  const micProblem = live ? MICROPHONE_PROBLEMS[meeting.sources.microphone] : undefined;
  const micWaiting = live && meeting.sources.microphone === "late";
  useAudioQuestionInSheet(meeting, tabId, open);
  const writable = !live && meeting.fill?.state === "own-ai";
  const notesAsked = useNotesAsked(meeting, writable);
  const { ask: activeAsk } = useActiveConversation(mindId);
  const conversationBusy = isGoing(activeAsk);
  // Pressed and gone nowhere: the line above the input says why, or, where the AI chosen for the
  // notes can't read them, the card over the control does.
  const [unsent, setUnsent] = useState(false);
  const templateProblem = useTemplateProblem(meeting.id);
  useReadAgentsToAsk(mindId);
  const connectedAgents = useConnectedAgentsRead(mindId);
  const noteAgents = useNoteAgentsRead(mindId);
  const hasOwnAi =
    (connectedAgents !== null && connectedAgents.length > 0) ||
    (noteAgents !== null && noteAgents.length > 0);
  const chatReadiness = useAppStore((state) => state.chatReadiness);
  const hasModel = chatReadiness?.ready === true;
  const ownAiRoutesNote =
    hasOwnAi &&
    chatReadiness != null &&
    !chatReadiness.ready &&
    chatReadiness.reason === "no-provider";
  const localModeCleared = useAppStore(
    (state) => state.embedding != null && state.embedding.localOnly !== true,
  );
  const templateFillProblemActive =
    templateProblem?.kind === "fill-problem" &&
    meeting.fill?.state === "off" &&
    (templateProblem.problem.kind === "no-model"
      ? !(hasModel || ownAiRoutesNote)
      : templateProblem.problem.kind === "local-mode"
        ? !localModeCleared
        : true);
  useEffect(() => {
    if (templateProblem?.kind === "fill-problem" && !templateFillProblemActive) {
      setTemplateProblem(meeting.id, null);
    }
  }, [meeting.id, templateProblem, templateFillProblemActive]);
  const skills = useAppStore((state) => state.skills);
  const openAiSettings = useAppStore((state) => state.openSettings);
  const notesAgentId = meeting.fill?.agentId ?? null;
  const writeNotes = () => {
    if (conversationBusy) return;
    setSheet(tabId, mindId, false);
    writeMeetingNotes(meeting, meetingWriteNotesRequest(meeting, skills, t), notesAgentId)
      .then((went) => setUnsent(!went))
      .catch(useAppStore.getState().reportError);
  };
  return (
    <div data-beside-conversation="" className="meeting-foot-stack">
      <div className="meeting-foot-over">
        {live && !open && (
          <div className="meeting-foot-card">
            <TranscriptLines meeting={meeting} over problemsOnly />
          </div>
        )}
        {/* With the sheet up, its own line says it. */}
        {(micProblem || micWaiting) && !open && (
          <div data-testid="meeting-foot-problem" className="meeting-foot-tip meeting-foot-problem">
            <ProblemLine
              role={micProblem ? "alert" : "status"}
              testId="meeting-foot-problem-line"
              action={
                micProblem && {
                  label: t(
                    isMacOS()
                      ? "meetings.line.openSettings.mac"
                      : "meetings.line.openSettings.other",
                  ),
                  testId: "meeting-foot-problem-settings",
                  onClick: () => void openSettings(meeting.id, "microphone"),
                }
              }
            >
              {t(micProblem ?? "meetings.foot.micWaiting")}
            </ProblemLine>
          </div>
        )}
        {/*
         * Every problem keeps its card over the control (#1252); while none shows, one quiet line:
         * the Transcript's status, else what the call captures. After Stop the page says the
         * Transcript's and the recording's lines itself (MeetingInMind); with the sheet up, the sheet.
         */}
        {live && !open && (
          <MeetingLines
            meeting={meeting}
            cards
            fallback={
              !micProblem &&
              !micWaiting &&
              !meeting.transcript?.problem && (
                <TranscriptLines
                  meeting={meeting}
                  over
                  fallback={<CaptureLine meeting={meeting} />}
                />
              )
            }
          />
        )}
        {!open && (
          <>
            {/* With no AI to ask at all, the line at the Note's foot says why (#4319). */}
            {writable && unsent && notesAgentId && hasOwnAi && (
              <div className="meeting-foot-card">
                <MeetingAgentUnavailable meeting={meeting} agentId={notesAgentId} role="alert" />
              </div>
            )}
            {!live &&
              templateProblem?.kind === "agent-unavailable" &&
              !(writable && unsent && notesAgentId === templateProblem.agentId) && (
                <div className="meeting-foot-card">
                  <MeetingAgentUnavailable
                    meeting={meeting}
                    agentId={templateProblem.agentId}
                    role="alert"
                  />
                </div>
              )}
            {!live && templateFillProblemActive && templateProblem?.kind === "fill-problem" && (
              <div className="meeting-foot-card">
                <ProblemLine
                  role="alert"
                  testId="meeting-template-problem"
                  action={
                    templateProblem.problem.kind === "no-model"
                      ? {
                          label: t(
                            templateProblem.problem.agent
                              ? "meetings.notesAgent.settings"
                              : "agents.install.connectYourAi",
                          ),
                          onClick: () => openAiSettings("ai"),
                        }
                      : undefined
                  }
                >
                  {templateProblem.problem.kind === "no-model"
                    ? templateProblem.problem.agent
                      ? t("meetings.fill.problem.agentUnreached", {
                          agent: templateProblem.problem.agent,
                        })
                      : t("meetings.fill.failed", { reason: t("meetings.fill.problem.noModel") })
                    : templateProblem.problem.message}
                </ProblemLine>
              </div>
            )}
            <SharedScreenLine meeting={meeting} />
            <div className="meeting-foot-card">
              <CallEndingLine meeting={meeting} />
            </div>
            {live && (
              <div className="meeting-foot-card">
                <CaptureProblem
                  meeting={meeting}
                  className="meeting-line"
                  onDetails={() => raiseMeetingDetails(tabId, meeting)}
                />
              </div>
            )}
          </>
        )}
      </div>
      {writable && notesAsked === false && (
        <button
          type="button"
          data-testid="meeting-write-notes"
          disabled={conversationBusy}
          onClick={writeNotes}
          className={buttonStyle("primary")}
        >
          {t("meetings.foot.writeNotes")}
        </button>
      )}
      <fieldset
        data-testid="meeting-foot"
        data-status={meeting.status}
        aria-label={t("meetings.bar.label")}
        className="meeting-foot"
      >
        {live ? (
          <>
            {paused ? (
              <SlotButton
                testId="meeting-foot-resume-recording"
                tip={t("meetings.command.resume")}
                onClick={() => void resume(meeting.id)}
              >
                <ResumeLineIcon />
              </SlotButton>
            ) : waiting ? (
              // The system's prompt is open: nothing is heard yet, so no bars move.
              <SlotLevel tip={t("meetings.bar.waiting")}>
                <span
                  role="img"
                  aria-label={t("meetings.bar.waiting")}
                  data-status="waiting"
                  className="recording-dot"
                />
              </SlotLevel>
            ) : (
              <SlotLevel tip={t(levelName(meeting))}>
                <LevelBars meeting={meeting} />
              </SlotLevel>
            )}
            <SlotButton
              testId="meeting-foot-transcript"
              expanded={open}
              focusOn={refocus}
              tip={t(open ? "meetings.foot.hide" : "meetings.foot.show", { keys })}
              onClick={() => setSheet(tabId, mindId, !open)}
            >
              <ChevronDownLineIcon className={open ? "" : "rotate-180"} />
            </SlotButton>
            <SlotButton
              testId="meeting-foot-stop"
              tip={t("meetings.bar.stopLabel")}
              onClick={() => void stop(meeting.id)}
            >
              <StopLineIcon />
            </SlotButton>
          </>
        ) : (
          <SlotButton
            testId="meeting-foot-transcript"
            wide
            expanded={open}
            focusOn={refocus}
            tip={t(open ? "meetings.foot.hide" : "meetings.foot.show", { keys })}
            onClick={() => setSheet(tabId, mindId, !open)}
          >
            <span>{t("meetings.views.transcript")}</span>
            <ChevronDownLineIcon className={open ? "" : "rotate-180"} />
          </SlotButton>
        )}
      </fieldset>
    </div>
  );
}

/**
 * The level bars' slot. Not a control, so no Tab stop: the bars give a screen reader their name,
 * and the pointer gets it as their title.
 */
function SlotLevel({ tip, children }: { tip: string; children: ReactNode }) {
  return (
    <span data-testid="meeting-foot-level" title={tip} className="meeting-foot-slot">
      {children}
    </span>
  );
}

/**
 * One of the control's icon slots: its name is its tip, the app's shared one, and its accessible
 * name. Its press does what it does and puts the tip away, and so does the focus put back on it.
 */
function SlotButton({
  testId,
  tip,
  expanded,
  wide = false,
  focusOn = 0,
  onClick,
  children,
}: {
  testId: string;
  tip: string;
  expanded?: boolean;
  wide?: boolean;
  /** Each time it grows while the button is shown, the button takes the focus. */
  focusOn?: number;
  onClick(): void;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const named = useTip(trigger);
  const { quiet } = named;
  const seen = useRef(focusOn);
  useEffect(() => {
    if (focusOn <= seen.current) return;
    seen.current = focusOn;
    quiet();
    trigger.current?.focus();
  }, [focusOn, quiet]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-testid={testId}
        aria-label={tip}
        aria-expanded={expanded}
        onPointerDown={quiet}
        onClick={() => {
          quiet();
          onClick();
        }}
        onFocus={named.show}
        onBlur={named.blur}
        onPointerMove={named.point}
        onPointerLeave={named.leave}
        className={`meeting-foot-slot ${wide ? "meeting-foot-slot--wide" : ""}`}
      >
        {children}
      </button>
      {named.shown && trigger.current && (
        <TipPopover anchor={trigger.current} tip={named}>
          {tip}
        </TipPopover>
      )}
    </>
  );
}

/**
 * The Transcript as a sheet over the Note, risen from the meeting's control, so the Note and its
 * input stay (#3762): its name, Open beside and Hide; one line to tell everyone; the words said;
 * and, at its foot, every control of the recording, each with its name.
 */
export function MeetingSheet({ mindId }: { mindId: string }) {
  const t = useT();
  const meeting = useMeetingOf(mindId);
  const place = useTabPlace();
  const tabId = place?.tabId ?? "";
  const open = useSheetOpen(tabId, mindId);
  const documentId = meeting?.transcript?.documentId;
  const file = useAppStore((state) => state.documents.find((each) => each.id === documentId));
  const cited = useSheet((state) => state.cited);
  // A Citation pressed opens the sheet at its line, which the Transcript washes as a found quote.
  const target = useMemo<ViewerTarget>(
    () =>
      cited && cited.documentId === documentId
        ? cited
        : { documentId: documentId ?? "", request: 0 },
    [cited, documentId],
  );
  const frame = useMemo<ViewerFrame>(
    () => ({
      document: file,
      tabId,
      target,
      embedded: true,
      preview: false,
      keep: () => undefined,
    }),
    [file, tabId, target],
  );
  const detailsShown = useMeetings(
    (state) => meeting !== undefined && state.detailsShown[meeting.id] === true,
  );
  const resumeRefused = useMeetings((state) =>
    meeting === undefined ? undefined : state.resumeProblems[meeting.id],
  );
  const sheet = useRef<HTMLElement>(null);
  const [added, setAdded] = useState<MessageKey | null>(null);
  const [review, setReview] = useState<SpeakerReviewOpener | null>(null);
  const [sheetActions, setSheetActions] = useState<SheetTranscriptActions | null>(null);
  const [micPausedInView, setMicPausedInView] = useState(false);
  // ⌘K's Show the Transcript and ⌥⌘→ take the User to it, as they took them to the old view.
  const focusAsked = useMeetingViewFocus(tabId, "transcript");
  useEffect(() => {
    if (focusAsked === null || !sheet.current) return;
    sheet.current.focus();
    focusTaken(focusAsked);
  }, [focusAsked]);
  useEffect(() => {
    if (!open) return;
    // Esc closes the innermost thing open: a menu or a dialog over the sheet takes it first.
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (document.querySelector("dialog:modal") !== null) return;
      event.preventDefault();
      foldSheet(tabId, mindId);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open, tabId, mindId]);
  if (!meeting || !open) return null;
  const live = isLive(meeting);
  return (
    // On the text's measure, as the row under it is: the place is a column container as the page is.
    <div className="meeting-sheet-place">
      <div className="mind-measure">
        <section
          ref={sheet}
          data-testid="meeting-sheet"
          data-live={live || undefined}
          data-document-id={documentId ?? undefined}
          aria-label={t("meetings.views.transcript")}
          tabIndex={-1}
          className="meeting-sheet viewer-pane [container:viewer/inline-size]"
        >
          <header className="meeting-sheet-head">
            <h2 className="meeting-sheet-title">{t("meetings.views.transcript")}</h2>
            {live && <SheetTime meeting={meeting} />}
            {added && (
              <span role="status" data-testid="transcript-added" className="meeting-sheet-meta">
                {t(added)}
              </span>
            )}
            <div className="ml-auto flex items-center gap-1">
              {sheetActions && (
                <button
                  type="button"
                  data-testid="meeting-sheet-find"
                  aria-label={t("viewer.find.label")}
                  title={t("viewer.find.label")}
                  onClick={() => sheetActions.openFind()}
                  className="meeting-sheet-icon"
                >
                  <SearchLineIcon />
                </button>
              )}
              <CaptureDetailsToggle meeting={meeting} />
              <button
                type="button"
                data-testid="meeting-sheet-beside"
                disabled={!documentId}
                aria-label={t("meetings.views.besideCommand")}
                title={t(
                  documentId ? "meetings.views.besideCommand" : "meetings.bar.transcriptSoon",
                )}
                onClick={() => openTranscriptBeside({ meeting, tabId, groupId: place?.groupId })}
                className="meeting-sheet-icon"
              >
                <OpenBesideLineIcon />
              </button>
              <button
                type="button"
                data-testid="meeting-sheet-hide"
                aria-label={t("meetings.foot.hide", { keys: shortcutLabel("meeting.nextView") })}
                title={t("meetings.foot.hide", { keys: shortcutLabel("meeting.nextView") })}
                onClick={() => foldSheet(tabId, mindId)}
                className="meeting-sheet-icon"
              >
                <ChevronDownLineIcon />
              </button>
            </div>
          </header>
          {detailsShown && (
            <div data-testid="meeting-sheet-details" className="meeting-sheet-details">
              {meeting.status !== "recording" && <MeetingAudioLine meeting={meeting} raisedToAsk />}
              <CaptureDetails meeting={meeting} />
            </div>
          )}
          {live ? (
            <p className="meeting-sheet-consent">{t("meetings.foot.tell")}</p>
          ) : (
            <div className="meeting-sheet-consent">
              <TranscriptHeadLine
                playable={meeting.transcript?.state === "saved" && meeting.audio.kept && !!file}
              />
            </div>
          )}
          {/* What the control says over itself while the sheet is down, the sheet says while up. */}
          {live ? (
            <div data-testid="meeting-sheet-lines" className="meeting-sheet-lines empty:hidden">
              <MeetingLines meeting={meeting} hideMicPaused={micPausedInView} />
              <TranscriptLines meeting={meeting} />
              <CaptureProblem meeting={meeting} className="meeting-line" />
            </div>
          ) : (
            resumeRefused && (
              <div data-testid="meeting-sheet-lines" className="meeting-sheet-lines">
                <ProblemLine testId="meeting-sheet-problem" className="meeting-line">
                  {resumeRefused}
                </ProblemLine>
              </div>
            )
          )}
          <div className="meeting-sheet-body">
            <ViewerFrameContext.Provider value={frame}>
              <MeetingTranscriptView
                key={meeting.id}
                meeting={meeting}
                document={file}
                target={target}
                bare
                onAdded={setAdded}
                onReview={setReview}
                onSheetActions={setSheetActions}
                onMicPausedVisible={setMicPausedInView}
              />
            </ViewerFrameContext.Provider>
          </div>
          {live ? (
            <SheetFoot meeting={meeting} onCopy={sheetActions?.copyTranscript ?? null} />
          ) : (
            <footer data-testid="meeting-sheet-foot" className="meeting-sheet-foot">
              <button
                type="button"
                data-testid="meeting-sheet-resume-meeting"
                aria-label={t("meetings.foot.resumeTip")}
                title={t("meetings.foot.resumeTip")}
                onClick={() => void useMeetings.getState().resume(meeting.id)}
                className="meeting-button meeting-button--words"
              >
                <ResumeLineIcon />
                <span className="meeting-button-word">{t("meetings.foot.resume")}</span>
              </button>
              {review && (
                <button
                  type="button"
                  data-testid="meeting-sheet-review-speakers"
                  // The review opens in the sheet's own Transcript, at the top of its lines.
                  onClick={() => review.open()}
                  className="meeting-button"
                >
                  <span>{t("meetings.review.open")}</span>
                </button>
              )}
              {(canChooseMeetingTemplate(meeting) || sheetActions?.copyTranscript) && (
                <>
                  <span className="ml-auto" />
                  <SheetMore
                    meeting={meeting}
                    onCopy={sheetActions?.copyTranscript ?? null}
                    onRefill={() => showMeetingNoteView(tabId, mindId, "notes", { focus: true })}
                  />
                </>
              )}
            </footer>
          )}
        </section>
      </div>
    </div>
  );
}
