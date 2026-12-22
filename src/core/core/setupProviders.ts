import { silentLogger } from "../activityLog";
import type { EmbeddingSettings } from "../api";
import { createMeter } from "../cost/meter";
import { LocalModeError } from "../errors";
import { createFileLock } from "../fileLock";
import { createChat } from "../providers/chat";
import { CHATGPT_PLAN_ENDPOINTS, createChatGptPlan } from "../providers/chatgpt/plan";
import { createClaudeAccount } from "../providers/claudeAccount/account";
import { ANTHROPIC_OAUTH } from "../providers/claudeAccount/config";
import { createCopilotAccount } from "../providers/copilot/account";
import { COPILOT_PROFILES } from "../providers/copilot/config";
import { createAiSdkChatModel } from "../providers/models";
import { createOllamaModels } from "../providers/ollamaModels";
import { createAiSdkRerankingModel, createRerank } from "../providers/rerank";
import { createUnsupportedSettings } from "../providers/unsupportedSettings";
import { BUILT_IN_RERANKING_MODEL, createRerankingModel } from "../reranking";
import { createSecrets } from "../secrets";
import { createPace, realTimers } from "../sources/pace";
import type { Stage4 } from "./setupDocuments";

export function setupProviders(ctx: Stage4) {
  const {
    adapters,
    bind,
    consent,
    dataDir,
    db,
    documents,
    embedding,
    events,
    late,
    lifetime,
    modelSources,
    now,
    privacyChanged,
    rememberSecret,
    secrets,
    settings,
    timings,
    usageData,
  } = ctx;
  /** The embedding settings, with the rebuild's progress; a rebuild that has finished ends here. */
  const embeddingSettings = async (): Promise<EmbeddingSettings> => {
    const reason = embedding.rebuildReason();
    let rebuild: EmbeddingSettings["rebuild"] = null;
    if (reason) {
      const progress = documents.embeddingProgress();
      if (progress.done >= progress.total) {
        if (embedding.isSwitching()) {
          const flipped = await embedding.completeSwitch().catch((error: unknown) => {
            console.error(error);
            return false;
          });
          if (!flipped && embedding.isSwitching()) {
            const current = documents.embeddingProgress();
            const previous = await embedding.previousProvider();
            rebuild = {
              reason: embedding.rebuildReason() ?? reason,
              ...current,
              previous,
              canRevert: embedding.canRevert(),
            };
          }
        } else {
          embedding.endRebuild();
        }
      } else if (embedding.isSwitching()) {
        const previous = await embedding.previousProvider();
        rebuild = { reason, ...progress, previous, canRevert: embedding.canRevert() };
      } else {
        rebuild = { reason, ...progress };
      }
    }
    return {
      provider: await embedding.provider(),
      localOnly: embedding.localOnly(),
      rebuild,
      error: embedding.error(),
    };
  };
  bind({
    embeddingChanged: () => {
      if (!embedding.rebuildReason()) reportedProgress = "";
      embeddingSettings().then(
        (current) => {
          if (!lifetime.signal.aborted) events.emit("embedding.changed", current);
        },
        (error: unknown) => {
          // Reading the keychain is async, so the core may have closed meanwhile.
          if (!lifetime.signal.aborted) console.error(error);
        },
      );
    },
  });
  /** The rebuild's progress last reported, so each Document finishing is reported once. */
  let reportedProgress = "";
  bind({
    rebuildMayHaveProgressed: () => {
      if (!embedding.rebuildReason()) {
        reportedProgress = "";
        return;
      }
      const { total, done } = documents.embeddingProgress();
      const progress = `${done}/${total}`;
      if (progress === reportedProgress) return;
      reportedProgress = progress;
      late.embeddingChanged();
    },
  });
  /** Reports rerank's settings again; set once rerank exists. */
  let reportRerank = () => {};
  // The built-in reranking model, the default: downloaded once there are Documents to search.
  const rerankingModel = createRerankingModel({
    definition: BUILT_IN_RERANKING_MODEL,
    source: adapters.rerankingModelSource,
    sources: modelSources,
    dataDir,
    crossEncoder: adapters.crossEncoder,
    emitStatus: () => reportRerank(),
    log: adapters.log ?? silentLogger,
  });
  // Rerank: the built-in model by default, a Cohere or Voyage key (paused in local mode), or off.
  const rerank = createRerank({
    settings,
    secrets,
    consent,
    createModel: adapters.createRerankingModel ?? createAiSdkRerankingModel,
    builtIn: rerankingModel,
    localOnly: () => embedding.localOnly(),
    signal: lifetime.signal,
    accountKey: async (kind) => (await chat.apiKeyOf(kind))?.apiKey ?? null,
  });
  const rerankChanged = async () => {
    const status = await rerank.status();
    if (!lifetime.signal.aborted) events.emit("rerank.changed", status);
    return status;
  };
  // A key typed for search or reranking before keys were one per company (#2835) that is the
  // account's key too changes nothing when it goes; one that differs stays, and its row says so.
  void (async () => {
    if ((await embedding.olderKey()) === "same") await embedding.forgetOlderKey();
    if ((await rerank.olderKey()) === "same") await rerank.forgetOlderKey();
  })().catch((error: unknown) => {
    if (!lifetime.signal.aborted) console.error("Couldn't tidy the older search keys:", error);
  });
  reportRerank = () => {
    if (!rerank.usesBuiltIn()) return;
    rerankChanged().catch((error: unknown) => {
      // Reading the keychain is async, so the core may have closed meanwhile.
      if (!lifetime.signal.aborted) console.error(error);
    });
  };
  bind({ prepareRerank: () => rerank.prepare() });
  // Documents to search from an earlier run: the built-in reranking model downloads now, or
  // carries on from where the app quit, if it reranks them.
  if (documents.searchableCount() > 0) rerank.prepare();
  /** Set once outside agents exist: Local mode pauses them. */
  bind({ agentsLocalModeChanged: (): Promise<void> => Promise.resolve() });
  bind({ agentsModelChanged: (_ready: boolean) => {} });
  /**
   * Where meeting audio may go changed: a live cloud stream whose gate closed stops now (#141).
   * Resolves once the transcription process has dropped it (#2702).
   */
  bind({ transcriptionGateChanged: (): Promise<void> => Promise.resolve() });
  /** Set once Connectors exist: Local mode pauses those on other computers. */
  /** Set once calendars exist: Local mode stops reading Google and Microsoft. */
  bind({ calendarsLocalModeChanged: () => {} });
  bind({ claudeCodeInstallLocalModeChanged: () => {} });
  bind({ clearFilesOnLocalMode: async (_localOnly: boolean, _toggled: boolean) => {} });
  /**
   * Local mode on or off: embeddings may switch back to the built-in model,
   * rerank pauses, usage data stops, and outside agents pause.
   */
  const setLocalOnly = async (enabled: unknown) => {
    const wasLocal = embedding.localOnly();
    await embedding.setLocalOnly(enabled);
    if (embedding.localOnly()) {
      // A prompt still open for a cloud service closes: whatever the User answers, nothing goes (ADR-0022).
      consent.refuseWaiting(
        ({ flow }) => !consent.onThisComputer(flow.id, flow.service.id),
        () => new LocalModeError(),
      );
    }
    const dropped = late.transcriptionGateChanged();
    const toggled = wasLocal !== embedding.localOnly();
    if (toggled) {
      usageData.localModeChanged();
      privacyChanged();
      // Documents waiting to be allowed on a cloud service aren't, in Local mode (#2308).
      events.emit("library.changed", null);
      await late.agentsLocalModeChanged();
      late.calendarsLocalModeChanged();
      late.claudeCodeInstallLocalModeChanged();
      await rerankChanged();
      // Questions to a cloud model are refused now (or allowed again): the chat model's readiness changed.
      await late.readinessChanged();
      // An Answer on its way to a cloud model stops at once, with the reason.
      if (embedding.localOnly()) await late.answers.stopCloud();
    }
    await dropped;
    await late.clearFilesOnLocalMode(embedding.localOnly(), toggled);
    return embeddingSettings();
  };
  // Sign-in changes can happen in the middle of a request (a refresh that fails), so they report through events.
  bind({ chatGptChanged: () => {} });
  bind({ chatGptLimitsChanged: () => {} });
  const chatGptStore = adapters.chatGptStore;
  const chatGpt = createChatGptPlan({
    endpoints: { ...CHATGPT_PLAN_ENDPOINTS, ...adapters.chatGptPlan },
    secrets,
    ...(chatGptStore && {
      sharedStore: {
        secrets: createSecrets(chatGptStore.keychain, settings, rememberSecret),
        refreshLock: createFileLock(chatGptStore.lockFile),
      },
    }),
    settings,
    browser: adapters.browser,
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    onChange: () => late.chatGptChanged(),
    onLimitsChange: () => late.chatGptLimitsChanged(),
  });
  // What the experimental ChatGPT provider left on this device goes (see migration 53).
  chatGpt.forgetCodexSignIn().catch((error: unknown) => {
    console.error("The experimental ChatGPT provider's sign-in couldn't be removed.", error);
  });
  bind({ claudeAccountChanged: () => {} });
  const claudeProfile = adapters.claudeAccount ?? ANTHROPIC_OAUTH;
  const claudeAccount = createClaudeAccount({
    config: claudeProfile,
    secrets,
    language: () => settings.get().language,
    browser: adapters.browser,
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    onChange: () => late.claudeAccountChanged(),
  });
  bind({ copilotChanged: () => {} });
  const copilotProfiles = adapters.copilotProfiles ?? COPILOT_PROFILES;
  const copilot = createCopilotAccount({
    profiles: copilotProfiles,
    secrets,
    browser: adapters.browser,
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    onChange: () => late.copilotChanged(),
  });
  const meter = createMeter({
    db,
    now: () => adapters.now?.() ?? new Date(),
    cap: () => settings.get().user.monthlyCap,
    timings,
  });
  // Nothing is in flight yet: what is still reserved was left by a crash.
  meter.settleOpen();
  const unsupportedSettings = createUnsupportedSettings();
  const chat = createChat({
    db,
    now,
    settings,
    secrets,
    consent,
    createModel: (spec) =>
      unsupportedSettings.wrap(
        (adapters.createChatModel ?? createAiSdkChatModel)(spec),
        `${spec.kind}\n${spec.modelId}`,
      ),
    chatGpt,
    claudeAccount,
    copilot,
    ollamaModels: adapters.ollamaModels ?? createOllamaModels(),
    localOnly: () => embedding.localOnly(),
    meter,
    ...(adapters.modelFacts && {
      modelFacts: (provider, modelId) => adapters.modelFacts?.(provider, modelId),
    }),
  });
  bind({ chat });
  // Requests to one service kept apart, as its operator asks: Look up and Find sources share them.
  const paceTimers = adapters.paceTimers ?? realTimers;
  const pace = createPace(paceTimers);
  return {
    chat,
    chatGpt,
    claudeAccount,
    claudeProfile,
    copilot,
    copilotProfiles,
    embeddingSettings,
    meter,
    pace,
    paceTimers,
    rerank,
    rerankChanged,
    rerankingModel,
    setLocalOnly,
  };
}

export type Stage5 = Stage4 & ReturnType<typeof setupProviders>;
