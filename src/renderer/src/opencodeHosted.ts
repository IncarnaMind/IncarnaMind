import type { NoteModel } from "../../core/api";
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { isOpenCodeHostedModel } from "../../shared/opencodeModel";

type Translator = (key: MessageKey, params?: MessageParams) => string;

/** Opening sentence for OpenCode's hosted-model consent dialog, branching on the reported model. */
export function openCodeHostedConsentBody(model: string | undefined, t: Translator): string {
  const trimmed = model?.trim() ?? "";
  if (trimmed === "") return t("consent.dialog.opencodeHosted.bodyNoModel");
  if (isOpenCodeHostedModel(trimmed)) {
    return t("consent.dialog.opencodeHosted.body", { model: trimmed });
  }
  return t("consent.dialog.opencodeHosted.bodyUnknown", { model: trimmed });
}

/** Description line shown under a model's name in the Note input's model picker. */
export function modelDescriptionOf(
  model: Pick<NoteModel, "value" | "description">,
  t: Translator,
): string {
  return isOpenCodeHostedModel(model.value) ? t("noteAsk.model.opencodeHosted") : model.description;
}
