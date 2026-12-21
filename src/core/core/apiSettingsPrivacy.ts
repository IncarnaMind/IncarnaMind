import type { CheckDecisionModel } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import { parseLayoutChange } from "../layout";
import { isChatModelChoice } from "../settings";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiSettingsPrivacy(
  ctx: Stage36,
): Pick<
  Core,
  | "getSettings"
  | "getLayout"
  | "changeLayout"
  | "setNotesInUse"
  | "updateSettings"
  | "listDataFlows"
  | "listConsentRequests"
  | "respondToConsent"
  | "revokeConsent"
  | "restoreConsent"
  | "listRegisteredDataFlows"
  | "allowDataFlow"
  | "listNetworkTraffic"
  | "getPrivacySettings"
  | "getModelRuntimeFolder"
  | "showModelRuntimeFolder"
  | "updatePrivacySettings"
  | "recordUsage"
  | "resetUsageInstallId"
  | "recordAiUse"
  | "listAiUse"
  | "getAiUseStatus"
  | "clearAiUse"
  | "restoreAiUse"
  | "createAiUseStatement"
> {
  const {
    aiUse,
    aiUseStatement,
    chat,
    checkTargets,
    cloudTranscription,
    consent,
    convFilesLifecycle,
    dataFlowsChanged,
    decisionChoice,
    embedding,
    events,
    examples,
    late,
    layouts,
    leftEmptyNotes,
    modelRuntimeFolder,
    modelSpend,
    now,
    privacy,
    privacyChanged,
    readinessChanged,
    settings,
    settingsChanged,
    suggestions,
    tags,
    usageData,
  } = ctx;
  let checkDecisionTakenBack: { at: string; was: CheckDecisionModel | null } | null = null;
  return {
    getSettings: async () => settings.get(),
    getLayout: async (windowId) => layouts.get(windowId),
    changeLayout: async (windowId, change) =>
      layouts.change(windowId, checkTargets.tabOf(parseLayoutChange(change))),
    setNotesInUse: async (windowId, mindIds) => leftEmptyNotes.setInUse(windowId, mindIds),
    updateSettings: async (patch) => {
      // Each chat model chosen (default, quick tasks, images) must be on a saved provider.
      const user = isRecord(patch) && isRecord(patch.user) ? patch.user : {};
      const chatModel = user.chatModel;
      for (const choice of [chatModel, user.quickTasksModel, user.imageModel]) {
        if (isChatModelChoice(choice) && !chat.exists(choice.providerId)) {
          throw new InvalidInputError("That chat provider doesn't exist.");
        }
      }
      let change = patch;
      // Suggestions turned on: the User allows what they send first. Declined, they stay as they were.
      if (isRecord(patch) && isRecord(patch.user) && patch.user.suggestWhileWriting === true) {
        if (!(await suggestions.allow())) {
          const { suggestWhileWriting: _declined, ...user } = patch.user;
          change = { ...patch, user };
        }
      }
      const device = isRecord(patch) && isRecord(patch.device) ? patch.device : {};
      const route = device.transcriptionRoute;
      if (route !== undefined) await cloudTranscription.check(route);
      const choosesDecision = device.checkDecisionModel !== undefined;
      if (choosesDecision) await decisionChoice.check(device.checkDecisionModel);
      const languageWas = settings.get().language;
      let updated = settings.update(change);
      // Choosing a decision model for checks where its line says what goes to its host is the consent.
      if (choosesDecision) {
        // An Undo of an earlier turn-off in Privacy never brings back a choice changed since.
        checkDecisionTakenBack = null;
        await decisionChoice.chose(updated.device.checkDecisionModel);
        await dataFlowsChanged();
        // Another change may have been saved while this waited: what is told is what is kept now.
        updated = settings.get();
      }
      // Choosing a cloud service where its line says meeting audio goes to it is the consent (ADR-0022).
      let dropped = Promise.resolve();
      if (route !== undefined) {
        cloudTranscription.chose(updated.device.transcriptionRoute);
        dropped = late.transcriptionGateChanged();
      }
      if (!updated.user.suggestWhileWriting) suggestions.stop();
      events.emit("settings.changed", updated);
      if (chatModel !== undefined) await readinessChanged();
      // The examples follow the new language before this returns, so whoever awaits it can rely on it.
      if (updated.language !== languageWas) {
        // Each kind's Tag is named in the interface's language: switching it renames them (#2339).
        events.emit("tags.changed", tags.list());
        await examples
          .followLanguage()
          .catch((error) => console.error("The example Minds didn't follow the language:", error));
      }
      await dropped;
      return updated;
    },
    listDataFlows: () => consent.list(),
    listConsentRequests: async () => consent.requests(),
    respondToConsent: async (requestId, accept) => {
      const answered = consent.respond(requestId, accept);
      // Accepting the embeddings dialog is the User allowing it: Documents waiting carry on.
      if (accept === true && answered?.flow.id === "embeddings") embedding.retry();
      await readinessChanged();
    },
    revokeConsent: async (flowId, serviceId) => {
      let revokedAt = consent.revoke(flowId, serviceId);
      // Taken back here, the decision model for checks is off: where it reads by default, a
      // later check would otherwise put it back. One that hadn't read yet has no decision to
      // forget, and Undo still turns it on again.
      const was = settings.get().device.checkDecisionModel;
      if (flowId === "decision-checks" && was !== "off") {
        settings.update({ device: { checkDecisionModel: "off" } });
        revokedAt ??= now();
        checkDecisionTakenBack = { at: revokedAt, was };
      }
      if (typeof flowId === "string" && typeof serviceId === "string") {
        cloudTranscription.revoked(flowId, serviceId);
      }
      const dropped = late.transcriptionGateChanged();
      settingsChanged();
      await convFilesLifecycle.withRevokePairing(flowId, serviceId, dataFlowsChanged);
      await dropped;
      return revokedAt;
    },
    restoreConsent: async (flowId, serviceId, revokedAt) => {
      consent.restore(flowId, serviceId, revokedAt);
      if (
        flowId === "decision-checks" &&
        checkDecisionTakenBack?.at === revokedAt &&
        settings.get().device.checkDecisionModel === "off"
      )
        settings.update({ device: { checkDecisionModel: checkDecisionTakenBack.was } });
      // Undo may bring back the choice that let embeddings run: Documents waiting carry on.
      if (flowId === "embeddings") embedding.retry();
      late.transcriptionGateChanged();
      settingsChanged();
      await dataFlowsChanged();
    },
    listRegisteredDataFlows: () => consent.listRegistered(),
    allowDataFlow: async (flowId, serviceId) => {
      await consent.allow(flowId, serviceId);
      // Documents waiting for embeddings carry on now that the User allowed it.
      if (flowId === "embeddings") embedding.retry();
      await dataFlowsChanged();
    },
    listNetworkTraffic: () => privacy.listTraffic(),
    getPrivacySettings: async () => privacy.status(),
    getModelRuntimeFolder: () => modelRuntimeFolder.present(),
    showModelRuntimeFolder: () => modelRuntimeFolder.show(),
    updatePrivacySettings: async (patch) => {
      const before = privacy.status();
      const { changed, settings: updated } = privacy.update(patch);
      if (changed) privacyChanged();
      // Turning usage data on never sends a completed week from before the User agreed, and
      // the week it happens in counts only from then.
      if (!before.usageData.enabled && updated.usageData.enabled) modelSpend.consentStarted();
      return updated;
    },
    recordUsage: async (event) => usageData.recordFromUi(event),
    resetUsageInstallId: async () => usageData.resetInstallId(),
    recordAiUse: async (inputs) => aiUse.record(inputs),
    listAiUse: async (mindId) => aiUse.list(mindId),
    getAiUseStatus: async () => aiUse.status(),
    clearAiUse: async () => aiUse.clear(),
    restoreAiUse: async (clearedAt) => aiUse.restore(clearedAt),
    createAiUseStatement: async (mindId) => aiUseStatement.create(mindId),
  };
}
