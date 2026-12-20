import { cleanApiKey } from "../../shared/apiKey";
import { InvalidInputError, isRecord } from "../errors";
import {
  detectOllama,
  hasOllamaModel,
  OLLAMA_START_TIMEOUT_MS,
  pullOllamaModel,
  RECOMMENDED_OLLAMA_MODEL,
  waitForOllama,
} from "../providers/ollama";
import { isCloudModelName } from "../providers/ollamaCloud";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiAccounts(
  ctx: Stage36,
): Pick<
  Core,
  | "getSecretStorage"
  | "acceptPlainTextSecretStorage"
  | "detectOllama"
  | "detectLocalServer"
  | "openOllama"
  | "selectOllama"
  | "getChatGptPlan"
  | "answerWithPlanModel"
  | "endPlanStandIn"
  | "signInToChatGpt"
  | "cancelChatGptSignIn"
  | "reopenChatGptSignIn"
  | "signOutOfChatGpt"
  | "pasteChatGptSignInAddress"
  | "getClaudeAccount"
  | "signInToClaude"
  | "cancelClaudeSignIn"
  | "reopenClaudeSignIn"
  | "signOutOfClaude"
  | "pasteClaudeSignInAddress"
  | "getCopilot"
  | "signInToCopilot"
  | "cancelCopilotSignIn"
  | "signOutOfCopilot"
> {
  const {
    adapters,
    chat,
    chatGpt,
    claudeAccount,
    copilot,
    events,
    lifetime,
    localServers,
    ollamaInstalled,
    ollamaUrl,
    readinessChanged,
    secrets,
    setLocalOnly,
    settingsChanged,
  } = ctx;
  return {
    getSecretStorage: async () => secrets.status(),
    acceptPlainTextSecretStorage: async () => secrets.acceptPlainText(),
    detectOllama: (input) => detectOllama(ollamaUrl(input), ollamaInstalled),
    detectLocalServer: async (input) => {
      if (!isRecord(input) || typeof input.catalogId !== "string") {
        throw new InvalidInputError({
          key: "error.provider.unknown",
          values: { provider: String(isRecord(input) ? input.catalogId : input) },
        });
      }
      const apiKey = (typeof input.apiKey === "string" && cleanApiKey(input.apiKey)) || null;
      return localServers.detect(
        input.catalogId,
        apiKey,
        typeof input.address === "string" ? input.address : null,
      );
    },
    openOllama: async (input) => {
      const baseUrl = ollamaUrl(input);
      if (!(await ollamaInstalled())) {
        throw new InvalidInputError({ key: "error.provider.ollamaCantOpen" });
      }
      await adapters.ollamaApp?.open();
      return waitForOllama(baseUrl, ollamaInstalled, {
        timeoutMs: adapters.ollamaStartTimeoutMs ?? OLLAMA_START_TIMEOUT_MS,
      });
    },
    selectOllama: async (input) => {
      const baseUrl = ollamaUrl(input);
      const model = input?.model ?? RECOMMENDED_OLLAMA_MODEL;
      if (typeof model !== "string" || model.trim() === "") {
        throw new InvalidInputError({ key: "error.provider.modelMissing" });
      }
      const status = await detectOllama(baseUrl);
      if (!status.running) throw new Error(`Ollama isn't running at ${baseUrl}.`);
      // One click means a model on this computer; a cloud model is chosen from the model menu.
      if (isCloudModelName(model) || hasOllamaModel(status.cloudModels, model)) {
        throw new InvalidInputError({ key: "error.provider.ollamaCloud", values: { model } });
      }
      if (!hasOllamaModel(status.models, model)) {
        await pullOllamaModel(
          baseUrl,
          model,
          (progress) => events.emit("ollama.pullProgress", progress),
          lifetime.signal,
        );
      }
      const provider = await chat.save({
        kind: "ollama",
        baseUrl,
        modelId: model,
        // Local mode leaves only a model on this computer to answer.
        keepDefault: input?.keepDefault === true && input.localOnly !== true,
      });
      settingsChanged();
      await readinessChanged();
      // Local mode is the User's choice here (#545), made in the box under the button.
      if (typeof input?.localOnly === "boolean") await setLocalOnly(input.localOnly);
      return provider;
    },
    getChatGptPlan: () => chatGpt.status(),
    answerWithPlanModel: async (input) => {
      const models = await chatGpt.models();
      if (
        !isRecord(input) ||
        typeof input.insteadOf !== "string" ||
        !models.some((model) => model.id === input.modelId)
      ) {
        throw new InvalidInputError({ key: "error.chatgpt.notPlanModel" });
      }
      chatGpt.limits.answerWith(input.insteadOf, input.modelId);
      return chatGpt.status();
    },
    endPlanStandIn: async () => {
      chatGpt.limits.endStandIn();
      return chatGpt.status();
    },
    signInToChatGpt: (input) =>
      chatGpt.signIn({
        anotherAccount: isRecord(input) && input.anotherAccount === true,
        replaceUnreadable: isRecord(input) && input.replaceUnreadable === true,
      }),
    cancelChatGptSignIn: () => chatGpt.cancelSignIn(),
    reopenChatGptSignIn: () => chatGpt.reopenSignInPage(),
    signOutOfChatGpt: () => chatGpt.signOut(),
    pasteChatGptSignInAddress: async (address) =>
      chatGpt.pasteSignInAddress(typeof address === "string" ? address : ""),
    getClaudeAccount: () => claudeAccount.status(),
    signInToClaude: () => claudeAccount.signIn(),
    cancelClaudeSignIn: () => claudeAccount.cancelSignIn(),
    reopenClaudeSignIn: () => claudeAccount.reopenSignInPage(),
    signOutOfClaude: () => claudeAccount.signOut(),
    pasteClaudeSignInAddress: async (address) =>
      claudeAccount.pasteSignInAddress(typeof address === "string" ? address : ""),
    getCopilot: () => copilot.status(),
    signInToCopilot: (input) =>
      copilot.signIn(
        isRecord(input) && (input.profile === "own" || input.profile === "editor")
          ? { profile: input.profile }
          : {},
      ),
    cancelCopilotSignIn: () => copilot.cancelSignIn(),
    signOutOfCopilot: () => copilot.signOut(),
  };
}
