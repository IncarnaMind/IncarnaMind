import { NO_SCOPE } from "../../shared/searchScope";
import { silentLogger } from "../activityLog";
import { isMemo, linkTranscript, meetingRecord } from "../meetings";
import { listParts, meetingFolder } from "../meetings/audioFiles";
import { linkedTranscriptOf } from "../meetings/oneItem";
import { createSharedScreens } from "../meetings/screens";
import { createTranscripts } from "../meetings/transcript";
import { givenLinesOf, meetingWords } from "../meetings/words";
import { unlessRefused } from "../refusedWrites";
import { inToldSpelling, wordsInToldSpelling } from "../transcription/spelling";
import type { Stage21 } from "./setupTranscriptionModels";

export function setupTranscripts(ctx: Stage21) {
  const {
    adapters,
    bind,
    captureHealth,
    cloudTranscription,
    dataDir,
    db,
    documents,
    events,
    late,
    library,
    meetingsChanged,
    modelInUseIn,
    now,
    paceTimers,
    resolveScope,
    settings,
    speakerPass,
    speeds,
    textRecognitionModel,
    timings,
    transcriber,
    transcriptName,
    transcriptionModel,
    walledDocument,
    walledFolder,
  } = ctx;
  let loadedInScript: typeof import("../transcription/script").inScript | null = null;
  let scriptLoad: Promise<boolean> | null = null;
  const transcripts =
    transcriber &&
    transcriptionModel &&
    createTranscripts({
      dataDir,
      transcriber,
      model: transcriptionModel,
      timers: paceTimers,
      cloud: cloudTranscription,
      ...(speakerPass && { speakers: speakerPass }),
      documents: {
        add: (meetingId, id, file) => {
          const meeting = meetingRecord(db, meetingId);
          const name = transcriptName(meeting);
          const link = () => linkTranscript(db, meetingId, id);
          if (meeting?.deletedAt) {
            documents.addDeletedTranscript(id, name, file, link, meeting.deletedAt);
            return;
          }
          documents.addSnapshot(id, name, file, link, "transcript");
        },
        check: (path) => documents.check(path),
        checkNow: async (documentId, path) => {
          if (documentId) {
            const staleHash = await documents.refreshSnapshot(documentId, path);
            // Its last line read already, only the recording ended: what was found nowhere in it
            // is asked again now (#5048).
            const [read] = staleHash === null ? documents.getMany([documentId]) : [];
            if (read) events.emit("document.status", read);
            await late.processed(documentId, staleHash ?? undefined);
            return;
          }
          await documents.checkNow(path);
        },
        refresh: async (documentId, path, waitForPassages) => {
          const staleHash = await documents.refreshSnapshot(documentId, path);
          if (waitForPassages) await late.processed(documentId, staleHash ?? undefined);
          return staleHash;
        },
        find: (id) => {
          try {
            return documents.get(id);
          } catch {
            return null;
          }
        },
        ofMeeting: (meetingId) => linkedTranscriptOf(db, meetingId),
        setSpeakers: (id, speakers) => {
          const updated = documents.setToldApart(id, speakers);
          if (updated) events.emit("documents.speakersChanged", [updated]);
        },
      },
      partsOf: (meetingId) => listParts(meetingFolder(dataDir, meetingId)),
      audioDeleted: (meetingId) =>
        late.listMeetings?.().find((each) => each.id === meetingId)?.audio.deletedAt != null,
      decoded: (modelId, decodeMs, audioSeconds) =>
        timings.step("transcribe", modelId, decodeMs, audioSeconds),
      recordSpeed: (modelId, ratio) =>
        unlessRefused(db, "Keeping how fast speech is read", () => speeds.record(modelId, ratio)),
      health: captureHealth,
      memo: (meetingId) => isMemo(db, meetingId),
      wordsOf: (meetingId, first) =>
        meetingWords(
          {
            db,
            meetingId,
            userName: settings.get().user.authorName,
            userWords: settings.get().user.meetingWords,
            folderName: (folderId) =>
              library.folders().find((folder) => folder.id === folderId)?.name ?? null,
            folderDocuments: (folderId) => library.treeDocumentIds(folderId),
            givenLines: (mindId) => late.content.peek(mindId, givenLinesOf),
            attendees: (mindId) => late.calendars.attendeesOf(mindId),
          },
          first,
        ),
      prepareLineText: () => {
        if (loadedInScript) return Promise.resolve(true);
        scriptLoad ??= import("../transcription/script")
          .then((mod) => {
            loadedInScript = mod.inScript;
            return true;
          })
          .catch((error: unknown) => {
            scriptLoad = null;
            (adapters.log ?? silentLogger).warn("transcript.scriptLoadFailed", {
              error: error instanceof Error ? error.name : "unknown",
            });
            return false;
          });
        return scriptLoad;
      },
      lineText: (text, words) => {
        const spelled = inToldSpelling(text, words);
        return loadedInScript
          ? loadedInScript(spelled, settings.get().chineseScript, words)
          : spelled;
      },
      lineWords: (text, heard, words) =>
        wordsInToldSpelling(text, heard, words).map((word) =>
          loadedInScript ? loadedInScript(word, settings.get().chineseScript, words) : word,
        ),
      purgedPaths: () =>
        db
          .all<{ path: string }>(
            `SELECT path FROM documents
             WHERE kind = 'transcript' AND source_kind = 'data-folder' AND purged_at IS NOT NULL
               AND path IS NOT NULL`,
          )
          .map((row) => row.path),
      saved: (meetingId) => late.transcriptSaved(meetingId),
      written: (meetingId) => late.transcriptWritten(meetingId),
      changed: meetingsChanged,
      log: adapters.log ?? silentLogger,
    });
  // The shared screen (ADR-0031): one window a recording Meeting reads, in memory only.
  const screenCapture = adapters.screenCapture;
  const screens =
    screenCapture && textRecognitionModel
      ? createSharedScreens({
          capture: screenCapture,
          reader: textRecognitionModel,
          now,
          asks: () => settings.get().device.meetingScreenAsk,
          pictureLimit: () => settings.get().device.meetingScreenPictureLimit,
          providerId: (mindId) => modelInUseIn(mindId)?.providerId ?? null,
          searchLibrary: async (meetingId, text) => {
            const scope = resolveScope(NO_SCOPE, late.meetingOf(meetingId).mindId);
            const found = await documents.search(text, {
              mode: "keyword",
              limit: 5,
              ...(scope && { documentIds: scope }),
            });
            return found.flatMap((passage) => documents.passage(passage.passageId) ?? []);
          },
          passage(meetingId, passageId) {
            const found = documents.passage(passageId);
            return found &&
              !documents.get(found.documentId).notCited &&
              documents.searchableCount([found.documentId]) > 0 &&
              walledDocument(found.documentId) === walledFolder(late.meetingOf(meetingId).mindId)
              ? found
              : null;
          },
          changed: meetingsChanged,
          log: adapters.log ?? silentLogger,
        })
      : undefined;
  events.on("textRecognitionModel.status", () => {
    if (screens?.waitingForModel()) meetingsChanged();
  });
  if (transcripts) bind({ readsTimedByWriter: (path) => transcripts.timesReads(path) });
  transcripts?.dropPurged();
  return { screens, transcripts };
}

export type Stage22 = Stage21 & ReturnType<typeof setupTranscripts>;
