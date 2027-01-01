import { setMindModel } from "../../shared/mindModel";
import { silentLogger } from "../activityLog";
import { outsideWallGateFor } from "../answers/checks/outsideWall";
import { saidBetween } from "../answers/cueMarks";
import { withoutOverlap } from "../answers/documentText";
import type { AgentPairing } from "../api";
import { createMeetingFill, reasonAlone } from "../meetings/fill";
import type { Stage25 } from "./setupMeetingAsk";

export function setupMeetingFill(ctx: Stage25) {
  const {
    adapters,
    answers,
    bind,
    chat,
    checkpoints,
    checks,
    citing,
    claimScope,
    content,
    documents,
    embedding,
    evidence,
    late,
    meetingWriteupTemplate,
    meetings,
    minds,
    modelInUseIn,
    notesReady,
    ownModelIn,
    savedTranscript,
    scopeDocuments,
    settings,
    transcriptCues,
    writtenAtStart,
    hasWallOutside,
    mayRecheckIn,
    walledDocument,
    walledFolder,
    walledFolderName,
  } = ctx;
  /** See `OwnAiConversations.runsOn`; set once the Notes' conversations are. */
  bind({ ownAiRunsOn: async (_mindId: string): Promise<AgentPairing | null> => null });
  // After Stop, the notes filled in from the Transcript (#142), on the Answers route.
  const meetingFill = createMeetingFill({
    localOnly: () => embedding.localOnly(),
    noteTitle: (mindId) => minds.locate(mindId),
    wallGateFor: (mindId) =>
      outsideWallGateFor(mindId, {
        documents,
        hasWallOutside,
        mayRecheckIn,
        walledDocument,
        walledFolder,
        walledFolderName,
      }),
    notesAgentId: () => settings.get().device.meetingNotesAgentId,
    content,
    meetings,
    userName: () => settings.get().user.authorName,
    writeupTemplate: meetingWriteupTemplate,
    transcript: async (documentId) => {
      const passages = await savedTranscript(documentId);
      // Passages overlap for search: sent whole, the model read two lines in five twice (#3151).
      return adapters.notesLinesRepeated?.() ? passages : withoutOverlap(passages);
    },
    said: ({ documentId, contentHash, pageFrom, pageTo, text }) =>
      saidBetween(text, documents.pageTexts(documentId, contentHash, pageFrom, pageTo)),
    async route(mindId) {
      const language = settings.get().language;
      // Filling in never picks a cloud service for a Note whose own model, on this computer, is gone (#2853).
      if (chat.waitsForRemovedModel(ownModelIn(mindId))) {
        const fallback = settings.get().user.chatModel;
        const modelName = fallback ? (chat.describeModel(fallback)?.name ?? fallback.modelId) : "";
        return {
          problem: {
            kind: "model-removed",
            message: reasonAlone(language, "meetings.fill.problem.modelRemoved", {
              model: modelName,
            }),
            ...(fallback && { model: fallback }),
          },
        };
      }
      const choice = await chat.answeringModel(modelInUseIn(mindId) ?? undefined);
      const readiness = await chat.readiness(choice);
      // Filling in never asks: a service the User hasn't allowed yet waits for an Answer to ask.
      if (
        (readiness.ready && readiness.consent === "needed") ||
        (!readiness.ready && readiness.reason === "consent-declined")
      ) {
        const service = readiness.provider.service?.name ?? readiness.provider.kind;
        const serviceId = readiness.provider.service?.id;
        return {
          problem: {
            kind: "not-allowed",
            message: reasonAlone(language, "meetings.fill.problem.notAllowed", { service }),
            service,
            ...(serviceId && { serviceId, flow: "chat" as const }),
          },
        };
      }
      if (!readiness.ready) {
        if (readiness.reason === "local-mode") {
          return {
            problem: {
              kind: "local-mode",
              message: reasonAlone(language, "meetings.fill.problem.localMode"),
            },
          };
        }
        const noModel = {
          kind: "no-model" as const,
          message: reasonAlone(language, "meetings.fill.problem.noModel"),
        };
        if (readiness.reason !== "no-provider") return { problem: noModel };
        // Write notes runs the User's own AI as the Note's input does, on one that runs here in the
        // background first; one asked only in its own app keeps its link (ADR-0034). Never one that
        // doesn't read this Note: the line says so instead (#3762).
        const agentId =
          settings.get().device.meetingNotesAgentId ??
          ((await late.ownAiRunsOn(mindId)) ?? late.agents.askable(mindId)[0])?.id;
        if (agentId) return { agentId, problem: noModel };
        const connected = late.agents.askable(null);
        const away = connected.find((each) => each.client === "claude-code") ?? connected[0];
        if (!away) return { problem: noModel };
        return {
          problem: {
            ...noModel,
            message: reasonAlone(language, "meetings.fill.problem.agentUnreached", {
              agent: away.name,
            }),
            agent: away.name,
          },
        };
      }
      const model = { providerId: readiness.provider.id, modelId: readiness.modelId };
      const prepared = await chat.prepareModel(model, "chat", undefined, { background: true });
      return {
        model,
        local: chat.metered(model)?.billing === "free",
        windowTokens: prepared.window?.tokens ?? null,
      };
    },
    answers,
    checkable({ mindId, transcriptId }) {
      const place = claimScope(mindId);
      if (!place) return false;
      // Read as the check reads it, so the two never disagree on whether there is anything.
      const scope = evidence.scope(mindId, scopeDocuments(place.scope), {
        documentIds: [transcriptId],
      });
      return documents.searchableCount(scope.documentIds ?? undefined) > 0;
    },
    async supports({ claim, mindId, transcriptId, model, signal }) {
      const place = claimScope(mindId);
      // With no scope the fill never asks (`checkable`), and nothing is listed.
      if (!place) return true;
      const result = await checks.checkClaim(
        {
          claim,
          scope: place.scope,
          mindId,
          checked: { documentIds: [transcriptId] },
          model,
        },
        signal,
        { background: true },
      );
      return result.verdict === "supported";
    },
    citeUnit: (passageId, quote, page, at) => citing.citeUnit(passageId, quote, page, at),
    cues: transcriptCues,
    checkpoint: (mindId) => checkpoints.save(mindId, "enhance"),
    startsBeforeSpeakers: () => adapters.notesBeforeSpeakers?.() ?? true,
    language: () => settings.get().language,
    filled: notesReady.filled,
    log: adapters.log ?? silentLogger,
  });
  bind({ meetingFill });
  bind({ transcriptSaved: (meetingId) => meetingFill.transcriptSaved(meetingId) });
  bind({ transcriptWritten: (meetingId) => meetingFill.transcriptWritten(meetingId) });
  bind({ syncMeetingTemplate: (mindId) => meetingFill.syncOwnAiTemplate(mindId) });
  meetingFill.resume();
  for (const meetingId of writtenAtStart.splice(0)) meetingFill.transcriptWritten(meetingId);
  const retryMeetingFill = (meetingId: string) => {
    const meeting = meetings.get(meetingId);
    if (
      meetings.storedFill(meeting.id)?.problem?.kind === "model-removed" ||
      chat.waitsForRemovedModel(ownModelIn(meeting.mindId))
    ) {
      content.editSettings(meeting.mindId, (mindSettings) => {
        if (mindSettings.doc) setMindModel(mindSettings.doc, null);
      });
    }
    return meetingFill.retry(meeting.id);
  };
  return { meetingFill, retryMeetingFill };
}

export type Stage26 = Stage25 & ReturnType<typeof setupMeetingFill>;
