import { displayName } from "../../shared/documentNames";
import { translate } from "../../shared/i18n";
import { HEARD_FROM, helpKindsFor, helpLabel, isMeetingHelpKind } from "../../shared/meetingHelp";
import { mindScopeIn } from "../../shared/mindScope";
import { saysMe } from "../../shared/saysMe";
import { folderScope, hasSearchScope } from "../../shared/searchScope";
import { SPEAKER_ME, SPEAKER_THEM } from "../../shared/speakers";
import { transcriptCueLines } from "../../shared/units";
import { createMeetingNotesContext } from "../agents/meetingNotesTemplate";
import type { ConversationAskResult, Document, SearchScope } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { MemoCue } from "../meetings/memo";
import { LIVE_TRANSCRIPT_WAIT_MS } from "./helpers";
import type { Stage24 } from "./setupMeetingHelp";

export function setupMeetingAsk(ctx: Stage24) {
  const {
    askInCall,
    bind,
    constrainedScope,
    content,
    documents,
    events,
    late,
    liveCall,
    meetings,
    minds,
    settings,
    skills,
    transcripts,
    walledFolderId,
  } = ctx;
  const askMeetingHelp = async (given: unknown): Promise<ConversationAskResult> => {
    const input = isRecord(given) ? given : {};
    const meeting = liveCall(input.meetingId);
    const { kind } = input;
    if (!isMeetingHelpKind(kind) || !helpKindsFor(meeting.helpTemplate).includes(kind)) {
      throw new InvalidInputError({ key: "error.meeting.helpButton" });
    }
    const result = await askInCall(meeting, translate(settings.get().language, helpLabel(kind)), {
      conversationId: input.conversationId,
      kind,
    });
    if (result.asked) {
      const from = HEARD_FROM[kind];
      const newest = (speaker?: string) => transcripts?.newestLine(meeting.id, speaker) ?? null;
      meetings.helped(meeting.id, {
        kind,
        question: null,
        conversationId: result.conversation.id,
        answerId: result.answerId,
        heard:
          from === undefined
            ? null
            : from === "anyone"
              ? newest()
              : (newest(from === "me" ? SPEAKER_ME : SPEAKER_THEM) ?? newest()),
      });
    }
    return result;
  };
  const askMeetingQuestion = async (given: unknown): Promise<ConversationAskResult> => {
    const input = isRecord(given) ? given : {};
    const meeting = liveCall(input.meetingId);
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (text === "") throw new InvalidInputError({ key: "error.meeting.questionEmpty" });
    const result = await askInCall(meeting, text, { typed: true });
    if (result.asked) {
      meetings.helped(meeting.id, {
        kind: "question",
        question: text,
        conversationId: result.conversation.id,
        answerId: result.answerId,
        heard: null,
      });
    }
    return result;
  };
  /**
   * Resolves once a Document is no longer queued or being read, at `version` when given, or is
   * removed; `ms` null waits as long as it takes.
   */
  const settled = (documentId: string, ms: number | null, version?: string, staleHash?: string) =>
    new Promise<void>((resolve) => {
      const waiting = (document: Pick<Document, "status" | "contentHash" | "fileStatus">) =>
        document.fileStatus === "available" &&
        (document.status === "queued" ||
          document.status === "extracting" ||
          (document.status !== "failed" &&
            ((version !== undefined && document.contentHash !== version) ||
              (staleHash !== undefined && document.contentHash === staleHash))));
      let document: Document | null = null;
      try {
        document = documents.get(documentId);
      } catch {
        // Deleted meanwhile: there is nothing to wait for.
      }
      if (!document || !waiting(document)) {
        resolve();
        return;
      }
      const done = () => {
        if (timer !== null) clearTimeout(timer);
        for (const stop of stops) stop();
        resolve();
      };
      const timer = ms === null ? null : setTimeout(done, ms);
      const stops = [
        events.on("document.status", (changed) => {
          if (changed.id === documentId && !waiting(changed)) done();
        }),
        // A Document removed, with its Note or its Folder, has no status again (#1741).
        events.on("documents.removed", (ids) => {
          if (ids.includes(documentId)) done();
        }),
      ];
    });
  /** Resolves once a Document's newest version has its Passages, or after `ms` with the last version's. */
  const extracted = (documentId: string, ms: number, staleHash?: string) =>
    settled(documentId, ms, undefined, staleHash);
  /** Resolves once a Document's newest version is read: its Passages are then the file's text. */
  const processed = (documentId: string, staleHash?: string) =>
    settled(documentId, null, undefined, staleHash);
  bind({ processed });
  /**
   * Where a Meeting's claims are checked: the Search scope the User chose for its Note, else the
   * Note's Folder, never every Document by default. Null: a Note in no Folder, with none chosen,
   * whose claims aren't checked (#2306). `scope` null: every Document, chosen.
   */
  const claimScope = (mindId: string): { scope: SearchScope | null } | null => {
    const { folderId } = minds.get(mindId);
    const chosen = content.readSettings(mindId, mindScopeIn);
    if (chosen === null) return folderId === null ? null : { scope: folderScope(folderId) };
    if (hasSearchScope(chosen)) return { scope: constrainedScope(chosen, mindId) };
    const wall = walledFolderId(folderId);
    return { scope: wall === null ? null : folderScope(wall) };
  };
  async function transcriptCues(documentId: string, expected?: string) {
    await extracted(documentId, LIVE_TRANSCRIPT_WAIT_MS, expected);
    const version = documents.currentVersion(documentId);
    if (!version) return [];
    const passages = await documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
    const covering = (page: number) =>
      passages.filter(
        (passage) =>
          passage.pageFrom !== null &&
          passage.pageTo !== null &&
          page >= passage.pageFrom &&
          page <= passage.pageTo,
      );
    const cues: (MemoCue & { target: string })[] = [];
    for (const unit of documents.pageTexts(documentId, version, null, null)) {
      if (unit.page === null) continue;
      const candidates = covering(unit.page);
      const [first] = candidates;
      if (!first) continue;
      for (const anchor of unit.anchors ?? []) {
        const text = unit.text.slice(anchor.start, anchor.end);
        // A Passage's pages can cover the Unit while its text holds only part of it (#2031).
        const passage = candidates.find((each) => each.text.includes(text)) ?? first;
        cues.push({
          target: anchor.target,
          text,
          passageId: passage.passageId,
          page: unit.page,
          at: { start: anchor.start, end: anchor.end },
        });
      }
    }
    return cues;
  }
  bind({ transcriptCues });
  /** A saved Transcript's Passages once its newest lines are read, or after a short wait. */
  const savedTranscript = async (documentId: string) => {
    const meeting = meetings.list().find((each) => each.transcript?.documentId === documentId);
    const version = meeting ? await transcripts?.refresh(meeting.id) : null;
    await extracted(documentId, LIVE_TRANSCRIPT_WAIT_MS, version ?? undefined);
    return documents.passagesBetween(documentId, 0, Number.MAX_SAFE_INTEGER);
  };
  const meetingNotesContext = createMeetingNotesContext({
    listMeetings: () => meetings.list(),
    isLive: (meeting) => late.isLive(meeting),
    documentName: (documentId) => {
      const [transcript] = documents.getMany([documentId]);
      return transcript ? displayName(transcript) : null;
    },
    hasNoMe: (meetingId, documentId) => {
      const version = documents.currentVersion(documentId);
      const read = version
        ? transcriptCueLines(documents.pageTexts(documentId, version, null, null))
        : [];
      // Just after Stop its file isn't read yet: its lines are still the recording's.
      const said = read.length > 0 ? read : (transcripts?.confirmedCues(meetingId) ?? []);
      const lines = said.flatMap((line) => {
        const label = "label" in line ? line.label : line.speaker;
        return label ? [{ startMs: line.startMs, label }] : [];
      });
      return lines.length > 0 && !saysMe(documents.speakersOf(documentId), lines);
    },
    listSkills: () => skills.list(),
    skillDraft: (skillId) => skills.draftOf(skillId),
    passagesOf: savedTranscript,
    language: () => settings.get().language,
  });
  const meetingWriteupTemplate = meetingNotesContext.writeupTemplate;
  return {
    askMeetingHelp,
    askMeetingQuestion,
    claimScope,
    extracted,
    meetingNotesContext,
    meetingWriteupTemplate,
    processed,
    savedTranscript,
    settled,
    transcriptCues,
  };
}

export type Stage25 = Stage24 & ReturnType<typeof setupMeetingAsk>;
