import { readFile } from "node:fs/promises";
import { translate } from "../../shared/i18n";
import { meetingSummaryModelRoute } from "../../shared/meetingSummary";
import { mindScopeIn } from "../../shared/mindScope";
import { hasSearchScope } from "../../shared/searchScope";
import { silentLogger } from "../activityLog";
import { addCitedVersions, type CitedVersions } from "../answers/citedVersions";
import { keywordSearch, windowedPassagesBySeq } from "../documents/search";
import { InvalidInputError } from "../errors";
import { QUESTIONS_DISMISSED } from "../meetings/brief";
import { briefDocuments } from "../meetings/briefDocuments";
import { completeBriefAnswer, generateBriefQuestions } from "../meetings/briefQuestions";
import { createMeetingCandidateReview } from "../meetings/candidateReviews";
import * as briefPrep from "../meetings/prepareBrief";
import { LIVE_TRANSCRIPT_WAIT_MS } from "./helpers";
import type { Stage32 } from "./setupMeetingSummaries";

export function setupMeetingBriefs(ctx: Stage32) {
  const {
    adapters,
    agents,
    bind,
    briefPairing,
    chat,
    citing,
    content,
    db,
    documents,
    earlierBriefMeetings,
    embedding,
    events,
    evidence,
    extracted,
    givenMindName,
    library,
    lifetime,
    liveSummaries,
    meetingBriefHistory,
    meetingSummaryDocument,
    meetings,
    minds,
    ownModelIn,
    resolveScope,
    settings,
    summaryRoute,
    transcripts,
    upcomingBriefEvent,
    wall,
    walledFolder,
  } = ctx;
  const briefPreparation = briefPrep.createBriefPreparation({
    events,
    lifetime: lifetime.signal,
    questionsHidden: (mindId) =>
      content.readSettings(mindId, (state) => state.get(QUESTIONS_DISMISSED) === true),
    context(mindId) {
      const event = upcomingBriefEvent(mindId);
      if (!event) return null;
      const side = walledFolder(mindId);
      const chosen = settings.get().device.meetingNotesAgentId;
      const choice = ownModelIn(mindId) ?? settings.get().user.chatModel;
      const model =
        !chosen && choice && chat.canPrepareMeetingSummary(choice, side !== null)
          ? chat.describeModel(choice)
          : null;
      const pairing =
        !side && !embedding.localOnly() && adapters.summarizeWithMeetingAgent
          ? briefPairing(mindId, chosen, choice !== null)
          : null;
      const route = pairing
        ? { id: pairing.id, label: pairing.name, external: true, client: true as const }
        : model
          ? {
              id: meetingSummaryModelRoute(model.choice, model.service?.id),
              label: model.service ? `${model.name} · ${model.service.name}` : model.name,
              external: !!model.service,
            }
          : null;
      const mayRead = (id: string, noteId = mindId) =>
        !pairing || agents.askable(noteId, id).some((p) => p.id === pairing.id);
      const attached = content.read(mindId, (blocks) => {
        const cited: CitedVersions = new Map();
        addCitedVersions(blocks, cited);
        return [...cited.keys()];
      });
      const folder = minds.get(mindId).folderId;
      const selected = content.readSettings(mindId, mindScopeIn);
      const direct = [
        ...new Set([
          ...attached,
          ...(folder ? library.treeDocumentIds(folder) : []),
          ...(selected && hasSearchScope(selected) ? (resolveScope(selected, mindId) ?? []) : []),
        ]),
      ];
      const permitted = evidence.scope(mindId, direct).documentIds ?? direct;
      const walls = wall.walledByDocument();
      const current = briefDocuments(
        documents.getMany(
          permitted.filter((id) => (walls[id]?.wallId ?? null) === side && mayRead(id)),
        ),
        event.title,
      );
      const prior = earlierBriefMeetings(mindId)
        .filter((call) => mayRead(call.documentId, call.mindId))
        .map((call) => ({
          id: call.id,
          documentId: call.documentId,
          title: givenMindName(call.mindId) || translate(settings.get().language, "mind.untitled"),
          contentHash: documents.currentVersion(call.documentId) ?? "",
          items: call.summary?.items ?? [],
        }));
      return {
        event,
        route,
        documents: current
          .map(({ doc, invited }) => ({
            id: doc.id,
            title: doc.name,
            contentHash: doc.contentHash,
            invited,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
        prior,
        language: settings.get().language,
      };
    },
    history: meetingBriefHistory,
    search: (query, ids) => windowedPassagesBySeq(db, keywordSearch(db, query, 12, ids)),
    first: (id) => documents.passagesBetween(id, 0, 0),
    passage: (id) => documents.passage(id),
    cite: (id, quote) => {
      const current = documents.passage(id);
      return current && completeBriefAnswer(current.text, quote)
        ? citing.citeQuote(id, quote)
        : null;
    },
    async generate(mindId, route, packet, check, signal) {
      const chosen = settings.get().device.meetingNotesAgentId;
      const choice = ownModelIn(mindId) ?? settings.get().user.chatModel;
      if (chosen || (!choice && route.client)) {
        const agent = briefPairing(mindId, chosen, choice !== null, route.id);
        if (!adapters.summarizeWithMeetingAgent || !agent)
          throw new InvalidInputError({ key: "error.meeting.briefChanged" });
        check();
        return adapters.summarizeWithMeetingAgent({
          client: agent.client,
          purpose: "meeting-brief",
          ...packet,
          signal,
        });
      }
      if (!choice) throw new InvalidInputError({ key: "error.meeting.briefChanged" });
      const prepared = await chat.prepareModel(choice, "chat", "off", { background: true });
      check();
      if (
        meetingSummaryModelRoute(
          { providerId: prepared.provider.id, modelId: prepared.modelId },
          prepared.provider.service?.id,
        ) !== route.id
      )
        throw new InvalidInputError({ key: "error.meeting.briefChanged" });
      return generateBriefQuestions(prepared, packet, signal);
    },
  });
  const candidateReviews = createMeetingCandidateReview({
    transcriptIsFinishing: (meetingId) => transcripts?.isFinishing(meetingId) ?? false,
    pendingSpeakers: (meetingId) => transcripts?.pendingSpeakers(meetingId) ?? null,
    meetings,
    documents,
    summaryRoute,
    meetingSummaryDocument,
    walledFolder,
    language: () => settings.get().language,
    extract: (documentId, ms = LIVE_TRANSCRIPT_WAIT_MS) => extracted(documentId, ms),
    readTranscript: async (documentId) => readFile(await documents.filePath(documentId)),
    closed: () => lifetime.signal.aborted,
    failed(meetingId, error) {
      (adapters.log ?? silentLogger).warn("meeting.candidateReviewFailed", {
        meetingId,
        kind: error instanceof Error ? error.name : "unknown",
      });
    },
  });
  bind({ candidateReviews });
  events.on("meetings.changed", (list) => {
    liveSummaries.changed(list);
    candidateReviews.changed();
  });
  events.on("document.status", (document) => {
    candidateReviews.changed();
    if (document.kind === "transcript") meetings.candidateReviewTranscriptChanged(document.id);
  });
  const summaryAccessChanged = () => {
    liveSummaries.changed(meetings.list(), true);
    candidateReviews.changed();
  };
  for (const event of [
    "settings.changed",
    "privacy.changed",
    "dataFlows.changed",
    "agents.changed",
    "minds.changed",
    "library.assignments",
    "library.changed",
    "documents.removed",
  ] as const)
    events.on(event, summaryAccessChanged);
  liveSummaries.changed(meetings.list());
  return { briefPreparation, candidateReviews };
}

export type Stage33 = Stage32 & ReturnType<typeof setupMeetingBriefs>;
