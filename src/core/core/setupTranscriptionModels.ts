import { translate } from "../../shared/i18n";
import { silentLogger } from "../activityLog";
import type { LiveTranscript } from "../answers/liveTranscript";
import type { CallHelpKind } from "../api";
import type { meetingRecord } from "../meetings";
import { listParts, meetingFolder } from "../meetings/audioFiles";
import { createCaptureHealth } from "../meetings/health";
import { memoTitle } from "../meetings/memo";
import { createSpeakerPass } from "../meetings/speakerPass";
import { createCloudTranscription } from "../transcription/cloud/routes";
import { createTranscriptionModel } from "../transcription/model";
import { createSpeakerModel, speakerThreads } from "../transcription/speakerModel";
import { transcriptionSpeeds } from "../transcription/speeds";
import type { Stage20 } from "./setupStartup";

export function setupTranscriptionModels(ctx: Stage20) {
  const {
    adapters,
    bind,
    chat,
    consent,
    dataDir,
    embedding,
    events,
    givenMindName,
    late,
    meter,
    modelSources,
    now,
    secrets,
    settings,
  } = ctx;
  // Transcripts (#136): a Meeting is transcribed on this computer as it records, where this copy can.
  bind({ listMeetings: undefined });
  /** See `AnswersOptions.meetingHelp`; set once Meetings are. */
  bind({
    meetingHelpOf: (
      _mindId: string,
      _question: { id?: string; text: string },
    ): CallHelpKind | null => null,
  });
  /** See `AnswersOptions.liveTranscript`; set once Meetings are. */
  bind({
    liveTranscriptOf: async (_mindId: string, _question: string): Promise<LiveTranscript | null> =>
      null,
  });
  /** See `AnswersOptions.noteCall`; set once Meetings are. */
  bind({
    noteCallOf: (_mindId: string): { live: boolean; transcript: string | null } | null => null,
  });
  bind({ transcriptSaved: (_meetingId: string) => {} });
  // A pass run again at start, by the Meetings' sweep, begins before the notes can hear of it.
  const writtenAtStart: string[] = [];
  bind({
    transcriptWritten: (meetingId: string) => {
      writtenAtStart.push(meetingId);
    },
  });
  /**
   * "Transcript · {meeting}", named for its note as an AI may read it, in Recently deleted too, in
   * the interface's language.
   */
  const transcriptName = (meeting: ReturnType<typeof meetingRecord>) => {
    const language = settings.get().language;
    // A voice memo's Mind is named by its note, which is written from the saved Transcript.
    const title =
      (meeting ? givenMindName(meeting.mindId) : "") ||
      (meeting?.kind === "memo"
        ? memoTitle(language, Date.parse(meeting.startedAt ?? meeting.createdAt))
        : "");
    return title
      ? translate(language, "meetings.transcript.name", { meeting: title })
      : translate(language, "meetings.transcript.nameAlone");
  };
  const meetingsChanged = () => {
    if (late.listMeetings) events.emit("meetings.changed", late.listMeetings());
  };
  const captureHealth = createCaptureHealth({
    dataDir,
    now,
    log: adapters.log ?? silentLogger,
    changed: meetingsChanged,
  });
  const transcriber = adapters.transcriber;
  bind({ transcriber });
  const speeds = transcriptionSpeeds(settings);
  const transcriptionModel =
    transcriber &&
    createTranscriptionModel({
      dataDir,
      transcriber,
      sources: modelSources,
      ...(adapters.transcriptionModelSource && { source: adapters.transcriptionModelSource }),
      speed: speeds.read,
      emitStatus: (status) => {
        events.emit("transcriptionModel.status", status);
        meetingsChanged();
      },
      log: adapters.log ?? silentLogger,
    });
  // Where meeting audio is transcribed (#141): this computer, or the cloud service the User chose.
  const cloudTranscription = createCloudTranscription({
    settings,
    secrets,
    consent,
    meter,
    localOnly: () => embedding.localOnly(),
    providerKey: (catalogId) => chat.apiKeyOf(catalogId),
    languages: () => [settings.get().language, ...adapters.systemLanguages()],
    log: adapters.log ?? silentLogger,
    ...(adapters.transcriptionKeyFetch && { fetch: adapters.transcriptionKeyFetch }),
    vadFile: async () => {
      if (!transcriptionModel) throw new Error("This copy can't transcribe.");
      return transcriptionModel.vadFile();
    },
  });
  bind({ recording: false });
  const speakerModel =
    adapters.speakerSeparator &&
    createSpeakerModel({
      dataDir,
      sources: modelSources,
      ...(adapters.speakerModelSource && { source: adapters.speakerModelSource }),
      threads: () =>
        speakerThreads({
          cores: adapters.cores,
          recording: late.recording,
          onBattery: adapters.onBattery?.(),
        }),
      log: adapters.log ?? silentLogger,
    });
  const speakerPass =
    adapters.speakerSeparator &&
    speakerModel &&
    createSpeakerPass({
      separator: adapters.speakerSeparator,
      model: speakerModel,
      partsOf: (meetingId) => listParts(meetingFolder(dataDir, meetingId)),
      log: adapters.log ?? silentLogger,
    });
  return {
    captureHealth,
    cloudTranscription,
    meetingsChanged,
    speakerModel,
    speakerPass,
    speeds,
    transcriber,
    transcriptName,
    transcriptionModel,
    writtenAtStart,
  };
}

export type Stage21 = Stage20 & ReturnType<typeof setupTranscriptionModels>;
