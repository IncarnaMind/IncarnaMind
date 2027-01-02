import { rm } from "node:fs/promises";
import { silentLogger } from "../activityLog";
import { unsavedReason } from "../unsavedChanges";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiLifecycle(
  ctx: Stage36,
): Pick<
  Core,
  | "getAgentLaunch"
  | "listAgentActivity"
  | "reconcileDocuments"
  | "systemSleeping"
  | "sessionEnding"
  | "systemAwake"
  | "checkWatchedFolders"
  | "windowCalled"
  | "windowGone"
  | "windowReloaded"
  | "dropLayout"
  | "on"
  | "onAnyEvent"
  | "dataFlows"
  | "networkTraffic"
  | "retention"
  | "citedPageImage"
  | "prepareChatModel"
  | "close"
> {
  const {
    activity,
    adapters,
    agents,
    aiUse,
    answers,
    background,
    batches,
    calendars,
    candidateReviews,
    canvases,
    chat,
    chatGpt,
    checkItems,
    checkpoints,
    checks,
    citationStyles,
    citedIn,
    citedPages,
    closingWork,
    consent,
    content,
    db,
    decksBeingWritten,
    documents,
    edits,
    embeddingModel,
    events,
    filesClosing,
    handOver,
    keepUnsentLine,
    layouts,
    leftEmptyNotes,
    libraryCopies,
    lifetime,
    liveSummaries,
    meetingFill,
    meetingOffers,
    meetings,
    mindIndex,
    modelSpend,
    noteConversationSearch,
    outputs,
    ownAiConversations,
    privacy,
    publicFetcher,
    purgedCleanup,
    quickNoteDrafts,
    reframed,
    rerankingModel,
    retention,
    skills,
    sleep,
    speakerModel,
    startupWork,
    stopTrackingUsage,
    suggestions,
    textRecognitionModel,
    transcripts,
    unsaved,
    windows,
    wordConversions,
    wordImports,
  } = ctx;
  let closing: Promise<void> | null = null;
  return {
    getAgentLaunch: (pairingId) => agents.launch(pairingId),
    listAgentActivity: async (pairingId) => agents.activity(pairingId),
    reconcileDocuments: async () => {
      await documents.linkedFolders.sync();
      documents.awake();
      citedPages.retryOutOfReach();
    },
    systemSleeping: () => {
      sleep.sleep();
      meetings.sleeping();
    },
    sessionEnding: () => {
      content.storeWaiting();
      // A disk that refuses the Meeting's save mustn't keep the host from recording the end.
      try {
        meetings.sleeping();
      } catch (error) {
        (adapters.log ?? silentLogger).error("meeting.sessionEndSaveFailed", {
          error: error instanceof Error ? error.name : "unknown",
          reason: unsavedReason(error),
        });
      }
      try {
        documents.endReading();
        wordImports.sessionEnding();
      } catch (error) {
        (adapters.log ?? silentLogger).error("documents.sessionEndSaveFailed", {
          error: error instanceof Error ? error.name : "unknown",
          reason: unsavedReason(error),
        });
      }
      return unsaved.atEnd();
    },
    systemAwake: () => {
      sleep.wake();
      meetings.awake();
      calendars.awake();
      meetingOffers.refresh();
      documents.linkedFolders.checkWatchedFolders();
      documents.awake();
      citedPages.awake();
      libraryCopies.awake();
      purgedCleanup.awake();
      events.emit("system.awake", null);
    },
    checkWatchedFolders: () => {
      documents.linkedFolders.checkWatchedFolders();
      documents.awake();
    },
    windowCalled: (window, method, input) => windows.called(window, method, input),
    windowGone: (window) => windows.gone(window),
    windowReloaded: (window) => windows.reloaded(window),
    dropLayout: (windowId) => leftEmptyNotes.windowClosed(windowId, () => layouts.drop(windowId)),
    on: (event, listener) => events.on(event, listener),
    onAnyEvent: (listener) => events.onAny(listener),
    dataFlows: consent.registry,
    networkTraffic: privacy.traffic,
    retention,
    citedPageImage: (citation) => citedPages.image(citation),
    prepareChatModel: (choice) => chat.prepareModel(choice),
    close: () => {
      if (closing) return closing;
      // As if each tab closed, before anything below stops (#1337).
      leftEmptyNotes.quitting();
      layouts.close();
      sleep.close();
      lifetime.abort();
      libraryCopies.close();
      purgedCleanup.close();
      // First, so no layout reads a Document after the database below has closed.
      const filesDone = filesClosing.closingFiles();
      checkItems.close();
      candidateReviews.close();
      // What a Meeting has captured is saved before anything else stops, a line left unsent too.
      for (const meetingId of [...quickNoteDrafts.keys()]) keepUnsentLine(meetingId);
      liveSummaries.close();
      meetingOffers.close();
      meetings.close();
      calendars.close();
      transcripts?.close();
      speakerModel?.close();
      // Notes being filled in are left as they were: the next start says so.
      meetingFill.close();
      // Outside agents can't reach the core while it closes.
      const warmDone = ownAiConversations
        .closeWarm()
        .catch((error: unknown) => console.error(error));
      const agentsDone = agents.close().catch((error: unknown) => console.error(error));
      // First, so stopping the Answers below starts no background work.
      citedPages.close();
      background.close();
      // An import goes on from where it got to at the next start.
      wordImports.close();
      const signInDone = chatGpt.cancelSignIn().catch(() => undefined);
      // Answers being written keep what they have, marked "stopped"; Tool calls waiting for
      // the User's approval are denied, and Skill scripts running are stopped.
      answers.stopAll();
      const fetcherDone = publicFetcher.close().catch((error: unknown) => console.error(error));
      suggestions.stop();
      edits.stopAll();
      checks.stopAll();
      adapters.analysisRuntime?.close();
      batches.close();
      skills.close();
      modelSpend.close();
      stopTrackingUsage();
      consent.close();
      outputs.close();
      citationStyles.close();
      canvases.close();
      documents.close();
      embeddingModel.close();
      rerankingModel.close();
      textRecognitionModel?.close();
      activity.stop();
      checkpoints.close();
      aiUse.close();
      mindIndex.close();
      noteConversationSearch.close();
      citedIn.close();
      reframed.close();
      events.clear();
      content.closeAll();
      unsaved.quit();
      // The Word import screen's temporary .docx copies go with the app.
      const conversionDirs = [...wordConversions.values()];
      wordConversions.clear();
      const dbPending: Promise<unknown>[] = [];
      if (filesDone) dbPending.push(filesDone);
      if (decksBeingWritten.size > 0) dbPending.push(Promise.allSettled([...decksBeingWritten]));
      const docsDone = documents.closing();
      if (docsDone) dbPending.push(docsDone);
      const handOverDone = handOver.closing();
      if (handOverDone) dbPending.push(handOverDone);
      const workDone = closingWork.settled();
      if (workDone) dbPending.push(workDone);
      const otherPending: Promise<unknown>[] = [warmDone, agentsDone, signInDone, fetcherDone];
      const startupDone = startupWork.settled();
      if (startupDone) otherPending.push(startupDone);
      const handOverSettling = handOver.settling();
      if (handOverSettling) otherPending.push(handOverSettling);
      for (const folder of conversionDirs) {
        otherPending.push(rm(folder, { recursive: true, force: true }).catch(() => undefined));
      }
      if (dbPending.length === 0) {
        db.close();
        closing = Promise.allSettled(otherPending).then(() => undefined);
      } else {
        closing = (async () => {
          await Promise.allSettled(dbPending);
          const lateFiles = filesClosing.closingFiles();
          if (lateFiles) await lateFiles.catch(() => undefined);
          const lateWork = closingWork.settled();
          if (lateWork) await lateWork.catch(() => undefined);
          db.close();
          await Promise.allSettled(otherPending);
        })();
      }
      return closing;
    },
  };
}
