import { type MessageKey, type MessageParams, translate } from "../../shared/i18n";
import { formatLocation } from "../../shared/locations";
import { silentLogger } from "../activityLog";
import { createAnswers } from "../answers";
import { createAskedChanges } from "../answers/applyAsked";
import { outsideWallGateFor } from "../answers/checks/outsideWall";
import type { ChatModelChoice } from "../api";
import { inCurrency } from "../cost/price";
import { callOfTranscript, otherCallTranscripts } from "../meetings";
import { FILL_PARTS_AT_ONCE } from "../meetings/fill";
import { withoutDateSuffix } from "../providers/catalog";
import {
  answersInOneReply,
  offersQuickHelp,
  writesThenCites,
} from "../providers/catalog/answerPaths";
import { classifyProviderError } from "../providers/providerErrors";
import { createRepliesOut } from "../runs/replies";
import { refreshNoteOutput } from "../versions/wire";
import type { Stage7 } from "./setupScope";

export function setupAnswers(ctx: Stage7) {
  const {
    adapters,
    aiOutputs,
    annotations,
    answerEngine,
    background,
    bind,
    chat,
    checkpoints,
    content,
    conversations,
    db,
    documents,
    events,
    late,
    meter,
    mindExists,
    minds,
    now,
    paceTimers,
    publishConversation,
    readableMindName,
    recordAllAiUse,
    searchDocuments,
    settings,
    unscopedDocuments,
    wall,
    writableMind,
  } = ctx;
  bind({ api: null });
  const askedChanges = createAskedChanges(content, {
    now,
    requireMind: (mindId) => writableMind(mindId).id,
    recordAiUse: (inputs) => recordAllAiUse(inputs),
    checkpoint: (mindId, requests) => checkpoints.saveBeforeAccept(mindId, requests),
    afterApply: (mindId, turnId) =>
      refreshNoteOutput(db, mindId, turnId, content.storedState(mindId), now(), aiOutputs.notify),
    reportError: (mindId, error) =>
      console.error(`AI use recording failed for Mind ${mindId}:`, error),
  });
  /**
   * Call help's models their provider refused, by provider and model (#2526), until the provider
   * is saved again, so each press doesn't wait on the refusal first.
   */
  const refusedHelp = new Set<string>();
  const helpKey = ({ providerId, modelId }: ChatModelChoice) => `${providerId}\n${modelId}`;
  /**
   * The quick model call help may be set to answer on under `answers`, where the list beside the
   * catalog offers one for its provider (#2526); null where none is, or the provider refused it.
   */
  const offeredHelp = (answers: ChatModelChoice | null): ChatModelChoice | null => {
    const fastest = chat.fastestHelpModel(answers);
    if (
      !answers ||
      !fastest ||
      (fastest.providerId === answers.providerId &&
        withoutDateSuffix(fastest.modelId) === withoutDateSuffix(answers.modelId)) ||
      refusedHelp.has(helpKey(fastest))
    ) {
      return null;
    }
    const asked = chat.describeModel(answers);
    const quick = chat.describeModel(fastest);
    return asked &&
      quick &&
      offersQuickHelp(
        { catalogId: asked.catalogId, modelId: answers.modelId },
        { catalogId: quick.catalogId, modelId: fastest.modelId },
      )
      ? fastest
      : null;
  };
  // An Answer marks its provider while it is written, and a write's check waits behind it (#2830).
  const repliesOut = createRepliesOut();
  const capLeft = () => {
    const { cap, spentTowardCap, setAsideTowardCap } = meter.summary();
    if (!cap) return null;
    const used = (spentTowardCap?.amount ?? 0) + (setAsideTowardCap?.amount ?? 0);
    return { currency: cap.currency, amount: cap.amount - used };
  };
  const answers = createAnswers({
    content,
    events,
    repliesOut,
    timers: paceTimers,
    waiting: (id, until) =>
      events.emit("rateLimit.waiting", {
        id,
        resumesAt: until === null ? null : new Date(until).toISOString(),
      }),
    engine: answerEngine,
    readableMindName,
    wallGateFor: (mindId) =>
      outsideWallGateFor(mindId, {
        documents,
        hasWallOutside: wall.hasWallOutside,
        mayRecheckIn: wall.mayRecheckIn,
        walledDocument: wall.walledDocument,
        walledFolder: wall.walledFolder,
        walledFolderName: wall.walledFolderName,
      }),
    liveTranscript: (mindId, question) => late.liveTranscriptOf(mindId, question),
    noteCall: (mindId) => late.noteCallOf(mindId),
    meetingHelp: (mindId, question) => late.meetingHelpOf(mindId, question),
    otherCallTranscripts: (mindId) => otherCallTranscripts(db, mindId),
    helpFormJudged: () => adapters.helpFormJudged?.() ?? false,
    quotesAsGiven: () => adapters.quotesAsGiven?.() ?? false,
    callsUnmarked: () => adapters.callsUnmarked?.() ?? false,
    providerExists: (providerId) => chat.exists(providerId),
    checkAnswer: (input) => late.checks.checkAnswer(input),
    estimateAnswerCheck: (input) => late.checks.estimateAnswerCheck(input),
    defaultModel: () => settings.get().user.chatModel,
    readsImages: (choice) => chat.readsImages(choice),
    readiness: async (choice) => chat.readiness(await chat.answeringModel(choice)),
    prepareModel: (choice, thinking, options) =>
      chat.prepareModel(choice, "chat", thinking, options),
    // A Meeting's notes read up to FILL_PARTS_AT_ONCE parts at once and each sets its whole reply
    // aside: under a cap that can't hold them the notes keep the room every call has, where a
    // wider one would be refused. The prompt is counted as long as the reply, far above a part's.
    capHolds(choice, outputTokens) {
      const left = capLeft();
      const metered = left && chat.metered(choice);
      if (!left || !metered) return true;
      const reply = { inputTokens: outputTokens, outputTokens };
      const estimate = meter.estimateRead(metered, {
        likely: [reply],
        most: Array.from({ length: FILL_PARTS_AT_ONCE }, () => reply),
      });
      const most = estimate.billing === "per-token" ? (estimate.upTo?.cost ?? null) : null;
      return !most || inCurrency(most.amount, most.currency, left.currency) <= left.amount;
    },
    helpModel(answers) {
      if (settings.get().user.callHelpModel !== "fastest") return null;
      return offeredHelp(answers);
    },
    helpModelGaveWay(model, answers, error, why) {
      const { kind, status } = classifyProviderError(error);
      (adapters.log ?? silentLogger).warn("callHelp.modelGaveWay", {
        model: model.modelId,
        answeredOn: answers.modelId,
        why,
        kind,
        status,
      });
    },
    helpModelRefused: (model) => void refusedHelp.add(helpKey(model)),
    writesThenCites: ({ provider, modelId }, flow) =>
      writesThenCites({ catalogId: provider.catalogId, modelId }, flow, adapters.answerPaths),
    // The ChatGPT plan has no catalog entry of its own: it serves OpenAI's models through the same API.
    answersInOneReply: ({ provider, modelId }, flow) =>
      answersInOneReply(
        { catalogId: provider.kind === "chatgpt" ? "openai" : provider.catalogId, modelId },
        flow,
        adapters.answerPaths,
      ),
    async prepareQuickModel(answers, prepared, own = false, preparation) {
      const quick = own ? null : chat.quickTasksModel(answers);
      // An Answer on this computer keeps its small calls there too.
      const stayHere =
        !quick ||
        (prepared.provider.service === null && chat.describeModel(quick)?.service !== null);
      // Even the Answers model is prepared again: as the Answer's it thinks, and that fills a small call.
      return (await chat.prepareModel(stayHere ? answers : quick, "chat", "off", preparation))
        .model;
    },
    documents: {
      searchableCount: (documentIds) => documents.searchableCount(documentIds ?? undefined),
      // The Library's count is what its page shows: the examples until the User has a Document of
      // their own, and theirs alone from then on (#1942); a meeting is a Note, its Transcript no
      // Document of the page's (#2528).
      libraryCount: () => {
        const example = new Set(late.examples.made().documentIds);
        const all = documents.ids({ listed: true });
        const own = all.filter((id) => !example.has(id));
        return own.length > 0 ? own.length : all.length;
      },
      names: () => documents.names(),
      searchableNames: (documentIds, limit) =>
        documents.searchableNames(documentIds ?? undefined, limit),
      searchableBySize: (documentIds) => documents.searchableBySize(documentIds ?? undefined),
      passage: (passageId) => documents.passage(passageId),
      passagesBetween: (documentId, from, to) => documents.passagesBetween(documentId, from, to),
      passagesCovering: (documentId, from, to, overlapping) =>
        documents.passagesCovering(documentId, from, to, overlapping),
      searchableLanguages: (documentIds) => documents.searchableLanguages(documentIds ?? undefined),
      unread: (documentIds, place) =>
        place
          ? ctx.unreadFor({
              kind: "note",
              mindId: place.mindId,
              ...(place.wallId !== undefined && { wallId: place.wallId }),
              scope: null,
            })
          : documents.unreadFiles(documentIds ?? undefined),
      reading: (documentIds) => documents.readingNames(documentIds ?? undefined),
      search: searchDocuments,
      highlightText: (documentIds, query) => {
        const wanted = documentIds === null ? null : new Set(documentIds);
        const matches = annotations
          .search(query, 8)
          .filter((match) => wanted === null || wanted.has(match.documentId));
        if (matches.length === 0) return "";
        const lines = matches.map((match) => {
          const where = match.location
            ? formatLocation(
                match.location,
                (key: MessageKey, params?: MessageParams) => translate("en", key, params),
                {
                  speakers:
                    match.location.kind === "time" ? documents.speakersOf(match.documentId) : null,
                  plainSection: true,
                },
              )
            : "";
          const note = match.note === null ? "" : ` — the User's note: ${match.note}`;
          return `- ${match.documentName}${where ? `, ${where}` : ""}: “${match.excerpt}”${note}`;
        });
        return `The User's own highlights and notes on these words, already checked against the Documents:\n${lines.join("\n")}`;
      },
      citationSource: (passageId) => documents.citationSource(passageId),
      pageTexts: (documentId, contentHash, from, to) =>
        documents.pageTexts(documentId, contentHash, from, to),
      documentDate: (documentId) => documents.documentDate(documentId),
      speakers: (documentId) => documents.speakersOf(documentId),
      callOf: (documentId) => {
        const call = callOfTranscript(db, documentId);
        return (
          call && {
            note:
              minds.locate(call.mindId)?.name ||
              translate(settings.get().language, "mind.untitled"),
            startedAt: call.startedAt,
          }
        );
      },
    },
    // Every window hears of each message as it is added or written.
    conversations: {
      add: (input, answerModel, read, emit = true, askedIn, pressed) => {
        const added = conversations.add(input, answerModel, read, askedIn, pressed);
        if (emit) publishConversation(added.turn);
        return added;
      },
      publish: publishConversation,
      discard: (added) => conversations.discard(added),
      questionOf: (input) => conversations.questionOf(input),
      restartAnswer: (answerId, answerModel, read, emit = true, pressed) => {
        const turn = conversations.restartAnswer(answerId, answerModel, read, pressed);
        if (emit) events.emit("conversation.message", turn.answer);
        return turn;
      },
      writeAnswer: (answerId, write) => {
        const answer = conversations.writeAnswer(answerId, write);
        if (answer) events.emit("conversation.message", answer);
        return answer !== null;
      },
      answer: (answerId) => conversations.answer(answerId),
      writeCitations: (answerId, text, citations, marked, uncited) => {
        const answer = conversations.writeCitations(answerId, text, citations, marked, uncited);
        if (answer) events.emit("conversation.message", answer);
        return answer !== null;
      },
    },
    wall,
    mindFolder: (mindId) => (mindExists(mindId) ? minds.get(mindId).folderId : null),
    unscopedDocuments,
    interfaceLanguage: () => settings.get().language,
    emptyScopeAnswer: () => translate(settings.get().language, "scope.answer.empty"),
    liveTextBehind: (lines) =>
      translate(
        settings.get().language,
        lines ? "meetings.help.textBehind.some" : "meetings.help.textBehind",
      ),
    onWritingChange: (writing) => background.setAnswering(writing),
    reportError: (error) => console.error(error),
  });
  bind({ answers });
  return { answers, askedChanges, capLeft, offeredHelp, refusedHelp, repliesOut };
}

export type Stage8 = Stage7 & ReturnType<typeof setupAnswers>;
