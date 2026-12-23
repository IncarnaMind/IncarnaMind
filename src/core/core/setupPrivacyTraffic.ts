import type { ExternalService, NetworkTrafficId } from "../api";
import { BUILT_IN_TEXT_RECOGNITION_MODEL } from "../documents/scan";
import { BUILT_IN_EMBEDDING_MODEL } from "../embedding";
import { modelCopyUrl } from "../embedding/modelSources";
import { newestReads, readNewest } from "../newest";
import { CHATGPT_PLAN_ENDPOINTS } from "../providers/chatgpt/plan";
import { OLLAMA_REGISTRY } from "../providers/ollama";
import { BUILT_IN_RERANKING_MODEL } from "../reranking";
import { QWEN3_ASR_0_6B } from "../transcription/model";
import { trackUsage } from "../usageTracking";
import type { Stage18 } from "./setupReadiness";

export function setupPrivacyTraffic(ctx: Stage18) {
  const {
    adapters,
    bind,
    chat,
    chatGpt,
    claudeAccount,
    claudeProfile,
    consent,
    copilot,
    copilotProfiles,
    embedding,
    events,
    late,
    lifetime,
    modelCopies,
    modelSpend,
    privacy,
    readinessChanged,
    rerank,
    settings,
    textRecognitionModel,
    usageData,
  } = ctx;
  // Traffic that carries nothing of the User's, for the Privacy page.
  const modelSource = adapters.embeddingModelSource ?? BUILT_IN_EMBEDDING_MODEL.source;
  const modelHost = new URL(modelSource.baseUrl);
  privacy.traffic.register({
    id: "embedding-model",
    service: {
      id: modelHost.origin,
      name: modelHost.host === "huggingface.co" ? "Hugging Face" : modelHost.host,
    },
    // A model with no files to download (the tests' fake) makes no traffic.
    listed: () => modelSource.files.length > 0,
  });
  const rerankingSource = adapters.rerankingModelSource ?? BUILT_IN_RERANKING_MODEL.source;
  const rerankingHost = new URL(rerankingSource.baseUrl);
  privacy.traffic.register({
    id: "reranking-model",
    service: {
      id: rerankingHost.origin,
      name: rerankingHost.host === "huggingface.co" ? "Hugging Face" : rerankingHost.host,
    },
    // While the built-in reranking model reranks: by default, unless the User chose otherwise.
    listed: () => rerankingSource.files.length > 0 && rerank.usesBuiltIn(),
  });
  const textRecognitionSource =
    adapters.textRecognitionModelSource ?? BUILT_IN_TEXT_RECOGNITION_MODEL.source;
  const textRecognitionHost = new URL(textRecognitionSource.baseUrl);
  privacy.traffic.register({
    id: "text-recognition-model",
    service: {
      id: textRecognitionHost.origin,
      name:
        textRecognitionHost.host === "huggingface.co" ? "Hugging Face" : textRecognitionHost.host,
    },
    // Only a copy that reads scans downloads it.
    listed: () => textRecognitionModel !== undefined && textRecognitionSource.files.length > 0,
  });
  const transcriptionSource = adapters.transcriptionModelSource?.model ?? QWEN3_ASR_0_6B.source;
  const transcriptionHost = new URL(transcriptionSource.baseUrl);
  privacy.traffic.register({
    id: "transcription-model",
    service: {
      id: transcriptionHost.origin,
      name: transcriptionHost.host === "huggingface.co" ? "Hugging Face" : transcriptionHost.host,
    },
    listed: () => late.transcriber !== undefined && transcriptionSource.files.length > 0,
  });
  // Any built-in model may come from these instead, and the probe asks hf-mirror.com until our
  // ModelScope copy exists (#1578).
  const modelScopeCopy = modelCopyUrl(modelCopies.modelscope);
  const r2Copy = modelCopyUrl(modelCopies.r2);
  const otherSources: { id: NetworkTrafficId; service: ExternalService }[] = [
    ...(modelScopeCopy
      ? [
          {
            id: "model-source-modelscope" as const,
            service: { id: new URL(modelScopeCopy).origin, name: "ModelScope" },
          },
        ]
      : []),
    {
      id: "model-source-hf-mirror",
      service: { id: "https://hf-mirror.com", name: "hf-mirror.com" },
    },
    ...(r2Copy
      ? [
          {
            id: "model-source-copy" as const,
            service: { id: new URL(r2Copy).origin, name: "IncarnaMind" },
          },
        ]
      : []),
  ];
  for (const { id, service } of otherSources) {
    privacy.traffic.register({ id, service, listed: () => modelSource.files.length > 0 });
  }
  privacy.traffic.register({ id: "ollama-pull", service: OLLAMA_REGISTRY });
  const chatGptSignIn = new URL(
    adapters.chatGptPlan?.authorizeUrl ?? CHATGPT_PLAN_ENDPOINTS.authorizeUrl,
  );
  privacy.traffic.register({
    id: "chatgpt-sign-in",
    service: { id: chatGptSignIn.origin, name: "OpenAI" },
    listed: () => chatGpt.used(),
  });
  if (claudeProfile) {
    const { authorizeUrl, tokenUrl, revokeUrl } = claudeProfile;
    const signInHosts = new Map(
      [authorizeUrl, tokenUrl, revokeUrl]
        .filter((url): url is string => url !== undefined)
        .map((url) => new URL(url))
        .map((url) => [url.origin, url.host]),
    );
    privacy.traffic.register({
      id: "claude-sign-in",
      services: () => [...signInHosts].map(([id, name]) => ({ id, name })),
      listed: () => claudeAccount.used(),
    });
  }
  const copilotHosts = new Map(
    Object.values(copilotProfiles)
      .flatMap((profile) => [
        profile.deviceCodeUrl,
        profile.tokenUrl,
        profile.tokenExchange?.url,
        profile.apiBaseUrl,
        profile.accountUrl,
      ])
      .filter((url): url is string => url !== undefined)
      .map((url) => new URL(url))
      .map((url) => [url.origin, url.host]),
  );
  privacy.traffic.register({
    id: "copilot-sign-in",
    services: () => [...copilotHosts].map(([id, name]) => ({ id, name })),
    listed: () => copilot.used(),
  });
  const usageSender = adapters.usageData;
  if (usageSender) {
    privacy.traffic.register({
      id: "usage-data",
      service: usageSender.service,
      enabled: () => usageData.status().enabled,
    });
  }
  // Crash reports start now if the User opted in before; otherwise not at all.
  privacy.start();
  // So does usage data: if the User agreed before, or, in a test build, hasn't said no.
  usageData.start();
  const stopTrackingUsage = trackUsage(events, (event) => usageData.record(event), {
    chatProvider: (providerId) => chat.describe(providerId),
    now: () => (adapters.now?.() ?? new Date()).getTime(),
    answerStarted: () => modelSpend.answerStarted(),
  });
  usageData.record({ event: "app_opened", fields: { language: settings.get().language } });
  modelSpend.start();
  const dataFlowsRead = newestReads();
  /** After the User allows or revokes a flow: the flows as they are now, and what that changes. */
  const dataFlowsChanged = async () => {
    const newest = dataFlowsRead();
    const flows = await readNewest(
      newest,
      () => consent.listRegistered(),
      () => lifetime.signal.aborted,
    );
    if (lifetime.signal.aborted) return;
    if (newest()) events.emit("dataFlows.changed", flows);
    // The model a switch leaves behind can be kept only while its service is allowed.
    if (embedding.isSwitching()) late.embeddingChanged();
    await readinessChanged();
  };
  bind({ dataFlowsChanged });
  return { dataFlowsChanged, stopTrackingUsage };
}

export type Stage19 = Stage18 & ReturnType<typeof setupPrivacyTraffic>;
