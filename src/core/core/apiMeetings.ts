import { isMeetingTemplate } from "../../shared/meetingHelp";
import { InvalidInputError, isRecord, NotFoundError, TranslatableError } from "../errors";
import { helpTemplateForWriteup } from "../meetings/writeupTemplates";
import { KEEPS_UP } from "../transcription/model";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiMeetings(
  ctx: Stage36,
): Pick<
  Core,
  | "getMeetingSummaryItemSources"
  | "canReviewMeetingSummaryCandidates"
  | "getMeetingSummaryCandidates"
  | "reviewMeetingSummaryCandidates"
  | "addMeetingTranscriptAction"
  | "undoAddMeetingTranscriptAction"
  | "addMeetingSummaryCandidate"
  | "undoAddMeetingSummaryCandidate"
  | "updateMeetingSummaryContent"
  | "correctMeetingSummaryItem"
  | "retryMeetingSummary"
  | "stopMeetingNotes"
  | "fillMeetingNotes"
  | "undoMeetingFill"
  | "followMeetingFillUndo"
  | "deleteMeetingAudio"
  | "keepMeetingAudio"
  | "writeMeetingRecording"
  | "readMeetingAudio"
  | "retryTranscript"
  | "listShareableWindows"
  | "readSharedScreen"
  | "declineSharedScreen"
  | "stopSharedScreen"
  | "getSharedScreen"
  | "getMeetingSpeakerReview"
  | "reviewMeetingSpeakers"
  | "cancelMeetingSpeakerReview"
  | "listTranscriptionServices"
  | "setTranscriptionKey"
  | "getTranscriptionModel"
  | "downloadTranscriptionModel"
  | "getTranscriptionSpeed"
  | "removeTranscriptionKey"
  | "allowTranscriptionWords"
  | "openAudioSettings"
  | "askMeetingHelp"
  | "askMeetingQuestion"
  | "setMeetingWriteupTemplate"
  | "setMeetingTemplate"
  | "setMeetingMicrophone"
  | "addQuickNote"
  | "setQuickNoteDraft"
  | "addQuickNoteDraft"
  | "getQuickNoteDraft"
  | "getMeetingOffers"
  | "takeMeetingOffer"
  | "declineMeetingOffer"
  | "keepRecordingAfterCall"
  | "getOpenAtLogin"
  | "setOpenAtLogin"
  | "openLoginItemSettings"
> {
  const {
    adapters,
    addQuickNoteDraft,
    askMeetingHelp,
    askMeetingQuestion,
    candidateReviews,
    cloudTranscription,
    events,
    late,
    linesOf,
    liveSummaries,
    loginItemState,
    meetingFill,
    meetingItemSources,
    meetingOf,
    meetingOffers,
    meetings,
    noteTimeOf,
    retryMeetingFill,
    quickNoteDrafts,
    recordsOrPaused,
    screens,
    settings,
    settingsChanged,
    skills,
    speakerReview,
    speeds,
    transcriptionModel,
    writeQuickNote,
  } = ctx;
  return {
    getMeetingSummaryItemSources: (meetingId, itemId) =>
      meetingItemSources(meetingId, itemId, true),
    canReviewMeetingSummaryCandidates: async (meetingId) => candidateReviews.canReview(meetingId),
    getMeetingSummaryCandidates: candidateReviews.get,
    reviewMeetingSummaryCandidates: candidateReviews.review,
    addMeetingTranscriptAction: candidateReviews.addTranscriptAction,
    undoAddMeetingTranscriptAction: async (meetingId, itemId) =>
      meetings.undoAddTranscriptAction(meetingId, itemId),
    addMeetingSummaryCandidate: candidateReviews.add,
    undoAddMeetingSummaryCandidate: candidateReviews.undo,
    updateMeetingSummaryContent: async (meetingId, expected, content) =>
      meetings.updateSummaryContent(meetingId, expected, content),
    correctMeetingSummaryItem: async (meetingId, expected, replacement) =>
      meetings.correctSummaryItem(meetingId, expected, replacement),
    retryMeetingSummary: async (meetingId) => {
      const meeting = meetings.get(meetingId);
      liveSummaries.retry(meeting);
      return meetings.get(meeting.id);
    },
    stopMeetingNotes: async (meetingId) => meetingFill.stop(meetings.get(meetingId).id),
    fillMeetingNotes: async (meetingId) => retryMeetingFill(meetings.get(meetingId).id),
    undoMeetingFill: async (meetingId) => meetingFill.undo(meetings.get(meetingId).id),
    followMeetingFillUndo: async (input) => {
      const invalid = () => new InvalidInputError({ key: "error.meeting.fillUndo" });
      if (!isRecord(input)) throw invalid();
      const { id } = meetings.get(input.meetingId);
      if (typeof input.undone !== "boolean") throw invalid();
      return meetingFill.followUndo(id, input.undone);
    },
    deleteMeetingAudio: async (meetingId) => meetings.deleteAudio(meetingId),
    keepMeetingAudio: async (input) => meetings.keepAudio(input),
    writeMeetingRecording: (meetingId, path) => meetings.writeRecording(meetingId, path),
    readMeetingAudio: async (input) => meetings.readAudio(input),
    retryTranscript: async (meetingId) => meetings.retryTranscript(meetingId),
    listShareableWindows: async (meetingId) => {
      if (!screens) throw new InvalidInputError({ key: "error.meeting.noSharedScreen" });
      if (typeof meetingId !== "string") throw new NotFoundError({ key: "error.meeting.notFound" });
      if (meetingOf(meetingId).status !== "recording")
        throw new InvalidInputError({ key: "error.meeting.notRecording" });
      return screens.windows(meetingId);
    },
    readSharedScreen: async (input) => {
      if (!screens) throw new InvalidInputError({ key: "error.meeting.noSharedScreen" });
      if (!isRecord(input) || typeof input.meetingId !== "string") {
        throw new InvalidInputError({ key: "error.meeting.noWindow" });
      }
      if (meetingOf(input.meetingId).status !== "recording") {
        throw new InvalidInputError({ key: "error.meeting.notRecording" });
      }
      await screens.read(input.meetingId, input.windowId);
      return meetingOf(input.meetingId);
    },
    declineSharedScreen: async (meetingId) => {
      screens?.decline(meetingId);
      return meetingOf(meetingId);
    },
    stopSharedScreen: async (meetingId) => {
      screens?.stop(meetingId);
      return meetingOf(meetingId);
    },
    getSharedScreen: async (input) => {
      if (!isRecord(input) || typeof input.screen !== "string") {
        throw new InvalidInputError({ key: "error.meeting.screenNotKept" });
      }
      const from = typeof input.from === "number" ? input.from : 0;
      const to = typeof input.to === "number" ? input.to : 0;
      return screens?.frame(input.screen, from, to) ?? null;
    },
    getMeetingSpeakerReview: (id) => speakerReview.quote(id),
    reviewMeetingSpeakers: (input) => speakerReview.review(input),
    cancelMeetingSpeakerReview: async (id) => speakerReview.cancel(id),
    listTranscriptionServices: () => cloudTranscription.list(),
    setTranscriptionKey: async (input) => {
      const listed = await cloudTranscription.setKey(input);
      // A new key for the service a Meeting is sending to takes over from its next audio.
      late.transcriptionGateChanged();
      return listed;
    },
    getTranscriptionModel: async () => transcriptionModel?.status() ?? null,
    downloadTranscriptionModel: async () => transcriptionModel?.retry(),
    getTranscriptionSpeed: async () => {
      const ratio = transcriptionModel && speeds.read()[transcriptionModel.definition.id];
      return { keepsUp: typeof ratio === "number" ? ratio <= KEEPS_UP : null };
    },
    removeTranscriptionKey: async (route) => {
      const listed = await cloudTranscription.removeKey(route);
      const dropped = late.transcriptionGateChanged();
      settingsChanged();
      await dropped;
      return listed;
    },
    allowTranscriptionWords: () => cloudTranscription.allowWords(),
    openAudioSettings: (source) => meetings.openSettings(source),
    askMeetingHelp,
    askMeetingQuestion,
    setMeetingWriteupTemplate: async (meetingId, templateId) => {
      if (
        templateId !== null &&
        !skills
          .list()
          .some((skill) => skill.id === templateId && skill.meetingTemplate && skill.enabled)
      ) {
        throw new InvalidInputError({ key: "error.meeting.template" });
      }
      const meeting = meetings.get(meetingId);
      if (
        meeting.kind === "meeting" &&
        meeting.status === "stopped" &&
        meeting.transcript?.state === "saved"
      ) {
        return meetingFill.refill(meetingId, templateId);
      }
      return meetings.setWriteupTemplate(meetingId, templateId);
    },
    setMeetingTemplate: async (input) => {
      const { meetingId, template } = isRecord(input) ? input : {};
      if (template !== null && !isMeetingTemplate(template)) {
        throw new InvalidInputError({ key: "error.meeting.template" });
      }
      const writeup =
        template === null
          ? null
          : skills
              .list()
              .find(
                (skill) =>
                  skill.builtIn &&
                  skill.meetingTemplate &&
                  skill.enabled &&
                  helpTemplateForWriteup(skill.name) === template,
              )?.id;
      return meetings.setTemplate(meetingId, template, writeup);
    },
    setMeetingMicrophone: async (input) => meetings.setMicrophonePaused(input),
    addQuickNote: async (input) => {
      const { meetingId, text, atMs } = isRecord(input) ? input : {};
      const lines = linesOf(text);
      if (lines.length === 0) throw new InvalidInputError({ key: "error.meeting.quickNoteEmpty" });
      const time = noteTimeOf(atMs);
      const meeting = meetings.get(meetingId);
      if (!recordsOrPaused(meeting)) {
        throw new InvalidInputError({ key: "error.meeting.notBeingRecorded" });
      }
      return writeQuickNote(meeting, lines, time);
    },
    setQuickNoteDraft: async (input) => {
      const { meetingId, text, atMs } = isRecord(input) ? input : {};
      const time = noteTimeOf(atMs);
      const meeting = meetings.get(meetingId);
      // A "/" search is not a line.
      const line = typeof text === "string" && !text.startsWith("/") && linesOf(text).length > 0;
      if (line && recordsOrPaused(meeting)) quickNoteDrafts.set(meeting.id, { text, atMs: time });
      else quickNoteDrafts.delete(meeting.id);
    },
    addQuickNoteDraft: async (meetingId) => addQuickNoteDraft(meetings.get(meetingId).id),
    getQuickNoteDraft: async (meetingId) => {
      const meeting = meetings.get(meetingId);
      const draft = quickNoteDrafts.get(meeting.id);
      return draft && recordsOrPaused(meeting) ? { ...draft } : null;
    },
    getMeetingOffers: async () => meetingOffers.get(),
    takeMeetingOffer: async (offerId) => {
      const { meetingId, joinUrl } = meetingOffers.take(String(offerId));
      const meeting = meetings.get(meetingId);
      if (joinUrl) {
        try {
          await adapters.browser.open(joinUrl);
        } catch (error) {
          throw new TranslatableError({ key: "error.meetingOffer.link" }, { cause: error });
        }
      }
      return meeting;
    },
    declineMeetingOffer: async (input) => {
      const offerId = isRecord(input) ? String(input.offerId) : "";
      const always = isRecord(input) && input.always === true;
      const offer = meetingOffers.decline(offerId, always);
      const app = offer?.kind === "call" ? offer.app : null;
      const off = settings.get().device.callOffersOff;
      if (!always || !app || off.includes(app)) return;
      events.emit(
        "settings.changed",
        settings.update({ device: { callOffersOff: [...off, app] } }),
      );
    },
    keepRecordingAfterCall: async (meetingId) =>
      meetingOffers.keepRecording(meetings.get(meetingId).id),
    getOpenAtLogin: async () => loginItemState(),
    setOpenAtLogin: async (on) => {
      const loginItem = adapters.loginItem;
      if (!loginItem) throw new InvalidInputError({ key: "error.openAtLogin.unsupported" });
      return loginItem.set(on === true);
    },
    openLoginItemSettings: async () => {
      await adapters.loginItem?.openSettings();
    },
  };
}
