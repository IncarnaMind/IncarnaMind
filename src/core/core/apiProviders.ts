import type { OlderKeyJob } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import { isChatModelChoice } from "../settings";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiProviders(
  ctx: Stage36,
): Pick<
  Core,
  | "getEmbeddingModel"
  | "downloadEmbeddingModel"
  | "getTextRecognitionModel"
  | "downloadTextRecognitionModel"
  | "getEmbeddingSettings"
  | "saveEmbeddingProvider"
  | "cancelEmbeddingSwitch"
  | "testEmbeddingConnection"
  | "retryEmbedding"
  | "setLocalOnly"
  | "getRerankSettings"
  | "downloadRerankingModel"
  | "saveRerankSettings"
  | "removeRerankSettings"
  | "getOlderKeys"
  | "switchToAccountKey"
  | "testRerankConnection"
  | "listChatProviders"
  | "saveChatProvider"
  | "deleteChatProvider"
  | "testChatConnection"
  | "testChatProvider"
  | "getModelRoles"
  | "getChatReadiness"
  | "listChatModels"
  | "setChatModelInMenu"
  | "listNoteModelPicks"
  | "forgetNoteModelPicks"
  | "restoreNoteModelPicks"
  | "getCostSummary"
  | "estimateRun"
> {
  const {
    chat,
    checkDecisionKeyGone,
    cloudTranscription,
    dataFlowsChanged,
    decisionHosts,
    decisionsChanged,
    embedding,
    embeddingModel,
    embeddingSettings,
    filesClosing,
    hostsOnKeyOf,
    late,
    loggingTest,
    meter,
    noteModelPicks,
    offeredHelp,
    readinessChanged,
    refusedHelp,
    rerank,
    rerankChanged,
    setLocalOnly,
    settingsChanged,
    textRecognitionModel,
    textRecognitionUnavailable,
  } = ctx;
  return {
    getEmbeddingModel: async () => embeddingModel.status(),
    downloadEmbeddingModel: async () => embeddingModel.retry(),
    getTextRecognitionModel: async () =>
      textRecognitionModel?.status() ?? textRecognitionUnavailable,
    downloadTextRecognitionModel: async () =>
      textRecognitionModel?.retry() ?? textRecognitionUnavailable,
    getEmbeddingSettings: () => embeddingSettings(),
    saveEmbeddingProvider: async (input) => {
      await embedding.save(input);
      return embeddingSettings();
    },
    cancelEmbeddingSwitch: async (switchId) => {
      await embedding.cancel(switchId);
      return embeddingSettings();
    },
    testEmbeddingConnection: (input) => loggingTest("embedding")(embedding.test(input)),
    retryEmbedding: async () => {
      embedding.retry();
      return embeddingSettings();
    },
    setLocalOnly: (enabled) => filesClosing.localMode(setLocalOnly(enabled), enabled),
    getRerankSettings: () => rerank.status(),
    downloadRerankingModel: async () => {
      await rerank.download();
      return rerankChanged();
    },
    saveRerankSettings: async (input) => {
      await rerank.save(input);
      return rerankChanged();
    },
    removeRerankSettings: async () => {
      await rerank.remove();
      return rerankChanged();
    },
    getOlderKeys: async () => {
      const jobs: OlderKeyJob[] = [];
      if ((await embedding.olderKey()) === "other") jobs.push("embeddings");
      if ((await rerank.olderKey()) === "other") jobs.push("rerank");
      return jobs;
    },
    switchToAccountKey: async (job) => {
      if (job === "embeddings") await embedding.forgetOlderKey();
      else if (job === "rerank") {
        await rerank.forgetOlderKey();
        await rerankChanged();
      } else throw new InvalidInputError({ key: "error.olderKey.job" });
    },
    testRerankConnection: (input) => loggingTest("rerank")(rerank.test(input)),
    listChatProviders: () => chat.list(),
    saveChatProvider: async (input) => {
      const provider = await chat.save(input);
      // A new key or plan may reach the quick model it refused before.
      for (const key of refusedHelp) {
        if (key.startsWith(`${provider.id}\n`)) refusedHelp.delete(key);
      }
      await cloudTranscription.refreshKeys(provider.catalogId);
      late.transcriptionGateChanged();
      settingsChanged();
      await dataFlowsChanged();
      return provider;
    },
    deleteChatProvider: async (id) => {
      const riding = await hostsOnKeyOf(id);
      checkDecisionKeyGone(riding);
      const gone = (await chat.list()).find((each) => each.id === id);
      await chat.delete(id);
      // Search and reranking on that company's account go back to built-in.
      const company = gone ? (gone.catalogId ?? gone.kind) : null;
      if (company) {
        if (await embedding.accountGone(company)) await dataFlowsChanged();
        if (await rerank.accountGone(company)) {
          await rerankChanged();
          await dataFlowsChanged();
        }
      }
      if (riding.length > 0) await decisionsChanged(await decisionHosts.list());
      // A transcription route that used this provider's key has none now.
      await cloudTranscription.refreshKeys();
      const dropped = late.transcriptionGateChanged();
      settingsChanged();
      await readinessChanged();
      await dropped;
    },
    testChatConnection: (input) => loggingTest("chat")(chat.test(input)),
    testChatProvider: (providerId) => loggingTest("chat")(chat.testProvider(providerId)),
    getModelRoles: async () => ({
      callHelp: offeredHelp(chat.modelInUse(null)),
    }),
    getChatReadiness: () => chat.readiness(),
    listChatModels: () => chat.listModels(),
    setChatModelInMenu: async (input) => chat.setInMenu(input),
    listNoteModelPicks: () => noteModelPicks.list(),
    forgetNoteModelPicks: (expected) => noteModelPicks.forget(expected),
    restoreNoteModelPicks: (picks) => noteModelPicks.restore(picks),
    getCostSummary: async () => meter.summary(),
    estimateRun: async (input) => {
      if (!isRecord(input)) throw new InvalidInputError("estimateRun expects an object.");
      const { items, model, searches = 0, each = "answer" } = input;
      if (each !== "answer" && each !== "check" && each !== "edit") {
        throw new InvalidInputError({ key: "error.estimate.each" });
      }
      if (typeof items !== "number" || !Number.isInteger(items) || items < 0 || items > 100_000) {
        throw new InvalidInputError("items must be a whole number from 0 to 100,000.");
      }
      if (model !== undefined && !isChatModelChoice(model)) {
        throw new InvalidInputError("model must be a provider and a model.");
      }
      if (
        typeof searches !== "number" ||
        !Number.isInteger(searches) ||
        searches < 0 ||
        searches > 1_000
      ) {
        throw new InvalidInputError({ key: "error.estimate.searches", values: { max: 1_000 } });
      }
      const metered = chat.metered(model);
      if (!metered) throw new InvalidInputError("There is no model to estimate for.");
      return meter.estimate(metered, items, searches, each);
    },
  };
}
