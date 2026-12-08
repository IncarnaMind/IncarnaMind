import type { ConsentRequest, NoteModel } from "../../core/api";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { isOpenCodeHostedModel } from "../../shared/opencodeModel";

type Translator = (key: MessageKey, params?: MessageParams) => string;

/** Purpose line key for a consent flow, narrowed to what each hosted CLI client actually runs. */
export function consentPurposeKey(flow: ConsentRequest["flow"]): MessageKey {
  if (flow.id === "hosted-agents") {
    if (flow.service.agentClient === "opencode") {
      return "consent.flow.hosted-agents.purpose.opencode";
    }
    if (flow.service.agentClient === "kimi-code") {
      return "consent.flow.hosted-agents.purpose.kimi";
    }
    if (flow.service.agentClient === "antigravity") {
      return "consent.flow.hosted-agents.purpose.antigravity";
    }
    if (flow.service.agentClient === "gemini-cli") {
      return "consent.flow.hosted-agents.purpose.gemini";
    }
    if (flow.service.agentClient === "goose") {
      return "consent.flow.hosted-agents.purpose.goose";
    }
    if (flow.service.agentClient === "copilot-cli") {
      return "consent.flow.hosted-agents.purpose.copilotCli";
    }
    if (flow.service.agentClient === "custom-acp") {
      return "consent.flow.hosted-agents.purpose.customAcp";
    }
    if (flow.service.agentClient === "qwen-code") {
      return "consent.flow.hosted-agents.purpose.noteAndCheck";
    }
  }
  return `consent.flow.${flow.id}.purpose` as MessageKey;
}

/** Description line shown under a model's name in the Note input's model picker. */
export function modelDescriptionOf(
  model: Pick<NoteModel, "value" | "description">,
  t: Translator,
): string {
  return isOpenCodeHostedModel(model.value) ? t("noteAsk.model.opencodeHosted") : model.description;
}
