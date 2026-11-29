import type { ConsentRequest, NoteModel } from "../../core/api";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { isOpenCodeHostedModel } from "../../shared/opencodeModel";

type Translator = (key: MessageKey, params?: MessageParams) => string;

/** Purpose line key for a consent flow, using OpenCode's note-only wording for OpenCode pairings. */
export function consentPurposeKey(flow: ConsentRequest["flow"]): MessageKey {
  if (flow.id === "hosted-agents" && flow.service.agentClient === "opencode") {
    return "consent.flow.hosted-agents.purpose.opencode";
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
