import { readFile, stat } from "node:fs/promises";
import { silentLogger } from "../activityLog";
import { serviceOf } from "../agents";
import { hashBytes, isGone } from "../documents/files";
import { errorCodeOf } from "../errors";
import { BRIEF_DISMISSED, readMeetingBriefHistory } from "../meetings/brief";
import { createLiveSummaries } from "../meetings/liveSummary";
import * as briefPrep from "../meetings/prepareBrief";
import { meetingSummaryRoute } from "../meetings/summaryRoute";
import { meetingSummarySources } from "../meetings/summarySources";
import { LIVE_TRANSCRIPT_WAIT_MS } from "./helpers";
import type { StageOnDisk } from "./setupHandedOnDisk";

export function setupMeetingSummaries(ctx: StageOnDisk) {
  const {
    adapters,
    agents,
    calendars,
    chat,
    citing,
    consent,
    content,
    db,
    documents,
    extracted,
    late,
    liveDocument,
    meetings,
    now,
    ownModelIn,
    readableMindName,
    settings,
    settled,
    transcriptCues,
    transcripts,
    walledDocument,
    walledFolder,
  } = ctx;
  const summaryRoute = meetingSummaryRoute({
    settings: () => settings.get().device,
    model: (mindId) => ownModelIn(mindId) ?? settings.get().user.chatModel,
    chat,
    get: (id) => meetings.get(id),
    documentPresent: (id) => !!liveDocument(id),
    insideWall: (mindId, documentId) =>
      walledFolder(mindId) !== null || walledDocument(documentId) !== null,
    client: (mindId, documentId, route) =>
      agents.askable(mindId, documentId).find((pair) => pair.id === route)?.client ?? null,
    agent: adapters.summarizeWithMeetingAgent,
  });
  const liveSummaries = createLiveSummaries({
    ...summaryRoute,
    cues: (id) => transcripts?.confirmedCues(id) ?? [],
    saved: (id) => meetings.storedSummary(id),
    save: (id, value) => meetings.setSummary(id, value),
    failed(meetingId, error) {
      (adapters.log ?? silentLogger).warn("meeting.summaryFailed", {
        meetingId,
        kind: error instanceof Error ? error.name : "unknown",
      });
    },
  });
  function meetingSummaryDocument(meetingId: string, documentId: string) {
    const meeting = meetings.get(meetingId);
    const doc = liveDocument(documentId);
    if (
      meeting.kind !== "meeting" ||
      meeting.status !== "stopped" ||
      doc?.kind !== "transcript" ||
      meetings.transcriptOf(meetingId) !== documentId ||
      (doc.meetingMindId !== null && doc.meetingMindId !== meeting.mindId) ||
      walledDocument(documentId) !== walledFolder(meeting.mindId)
    )
      return null;
    return doc;
  }
  /** Each saved Transcript file's size, time and hash, as `savedTranscriptRead` last read it. */
  const savedTranscripts = new Map<string, { size: number; mtimeMs: number; hash: string }>();
  /**
   * Waits, until `deadline` (on `performance.now()`), for a stopped Meeting's Transcript Document to
   * read its file as it is: the one Stop saved, or the lines so far while that is still made. Its summary goes on from the saved lines before that reading (#1741),
   * and its items' sources are looked up in the Document: an earlier version lacks the last lines
   * they quote. Past the wait, or with the file unreadable, they come from the version last read.
   */
  async function savedTranscriptRead(meetingId: string, documentId: string, deadline: number) {
    const doc = meetingSummaryDocument(meetingId, documentId);
    const state = meetings.get(meetingId).transcript?.state;
    if (!doc || (state !== "saved" && state !== "finishing")) return;
    let hash: string;
    try {
      const file = await stat(doc.path);
      const seen = savedTranscripts.get(documentId);
      if (seen?.size === file.size && seen.mtimeMs === file.mtimeMs) hash = seen.hash;
      else {
        hash = hashBytes(await readFile(doc.path));
        savedTranscripts.set(documentId, { size: file.size, mtimeMs: file.mtimeMs, hash });
      }
    } catch (error) {
      if (!isGone(error)) unreadTranscript(meetingId, error);
      return;
    }
    if (hash === documents.currentVersion(documentId)) return;
    documents.checkNow(doc.path).catch((error: unknown) => unreadTranscript(meetingId, error));
    await settled(documentId, Math.max(0, deadline - performance.now()), hash);
  }
  const unreadTranscript = (meetingId: string, error: unknown) =>
    adapters.log?.warn("meetings.savedTranscript.unread", { meetingId, code: errorCodeOf(error) });
  /**
   * `waitForSaved`: within the same few seconds, first wait for the Library to read the file Stop
   * saved.
   */
  async function meetingItemSources(meetingId: string, itemId: number, waitForSaved: boolean) {
    const documentId = meetings.transcriptOf(meetingId);
    if (!documentId) return null;
    const deadline = performance.now() + LIVE_TRANSCRIPT_WAIT_MS;
    if (waitForSaved) await savedTranscriptRead(meetingId, documentId, deadline);
    const waitMs = Math.max(0, deadline - performance.now());
    const line = meetings.summaryItemEvidence(meetingId, itemId)?.line;
    if (line) {
      const sources = await late.candidateReviews.transcriptActionSources(
        meetingId,
        documentId,
        line,
        waitMs,
      );
      return meetings.summaryItemEvidence(meetingId, itemId)?.documentId === documentId
        ? { documentId, sources }
        : null;
    }
    await extracted(documentId, waitMs);
    if (!meetingSummaryDocument(meetingId, documentId)) return null;
    const evidence = meetings.summaryItemEvidence(meetingId, itemId);
    const version = documents.currentVersion(documentId);
    if (!evidence || evidence.documentId !== documentId || !version) return null;
    const units = documents.pageTexts(documentId, version, null, null);
    return {
      documentId,
      sources: meetingSummarySources(units, evidence.quotes),
    };
  }
  function upcomingBriefEvent(mindId: string) {
    const event = calendars.noteEvent(mindId, true);
    if (
      !event?.eventId ||
      event.endsAt <= now() ||
      !readableMindName(mindId) ||
      content.readSettings(mindId, (state) => state.get(BRIEF_DISMISSED) === true)
    )
      return null;
    const started = db.get(
      "SELECT 1 FROM meetings WHERE mind_id = ? AND deleted_at IS NULL AND status <> 'ready'",
      [mindId],
    );
    return started ? null : { ...event, eventId: event.eventId };
  }
  function earlierBriefMeetings(mindId: string) {
    const event = upcomingBriefEvent(mindId);
    if (!event) return [];
    const wall = walledFolder(mindId);
    return calendars.earlierMeetings(event, mindId).flatMap((id) => {
      const meeting = meetings.get(id);
      const title = readableMindName(meeting.mindId);
      const documentId = meetings.transcriptOf(id);
      if (!title || !documentId || walledFolder(meeting.mindId) !== wall) return [];
      const doc = meetingSummaryDocument(id, documentId);
      return doc && !doc.notCited && doc.fileStatus === "available"
        ? [{ ...meeting, title, documentId }]
        : [];
    });
  }
  function meetingBriefHistory(mindId: string) {
    return readMeetingBriefHistory({
      earlier: () => earlierBriefMeetings(mindId),
      currentVersion: (id) => documents.currentVersion(id),
      indexed: transcriptCues,
      // The brief and its Keep look each earlier Transcript up as the Library last read it, never
      // waiting for the file Stop saved (#1741).
      itemSources: (meetingId, itemId) => meetingItemSources(meetingId, itemId, false),
      log: adapters.log ?? silentLogger,
      cite: citing.citeUnit,
    });
  }
  const ownBriefAgentAllowed = briefPrep.briefAgentAllowed(consent, serviceOf);
  const briefPairing = (mindId: string, chosen: string | null, hasModel: boolean, id?: string) =>
    briefPrep.briefAgentPairing(agents.askable(mindId), chosen, hasModel, ownBriefAgentAllowed, id);
  return {
    briefPairing,
    earlierBriefMeetings,
    liveSummaries,
    meetingBriefHistory,
    meetingItemSources,
    meetingSummaryDocument,
    summaryRoute,
    upcomingBriefEvent,
  };
}

export type Stage32 = StageOnDisk & ReturnType<typeof setupMeetingSummaries>;
