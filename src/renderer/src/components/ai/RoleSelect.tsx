import { useEffect, useState } from "react";
import type {
  ChatModelChoice,
  ChatModelGroup,
  ChatProvider,
  SettingsPatch,
} from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { useModelNames } from "../../modelNames";
import { useAppStore } from "../../store";
import { providerName } from "../providers/shared";
import { PopUpSelect } from "../settings/PopUpButton";
import { SettingSaveProblem, useSettingSave } from "../settings/useSettingSave";
import { groupByPayer, type Payer, payerOf } from "./payers";

export const keyOf = (choice: ChatModelChoice | null | undefined): string =>
  choice ? `${choice.providerId}\n${choice.modelId}` : "";

export const choiceOf = (value: string): ChatModelChoice | null => {
  const [providerId, modelId] = value.split("\n");
  return providerId && modelId ? { providerId, modelId } : null;
};

/** A long model name is cut inside its pop-up button, not let to push the row's label aside. */
export const popUpWidth = "max-w-64";

/** An option group's name: the plan that includes it, the User's keys, or this computer. */
export function usePayerName(providers: readonly ChatProvider[]): (payer: Payer) => string {
  const t = useT();
  const language = useLanguage();
  return (payer) => {
    if (payer.kind === "keys") return t("ai.payer.keys");
    if (payer.kind === "local") return t("ai.payer.local");
    const plan = providers.find((each) => each.id === payer.providerId);
    return t("ai.payer.plan", { plan: plan ? providerName(plan, t, language) : "" });
  };
}

/** The choice for the main model, among the models the providers offer, grouped by who pays. */
export function RoleSelect({
  id,
  groups,
  providers,
  describedBy,
  onSave,
}: {
  id: string;
  groups: readonly ChatModelGroup[];
  providers: readonly ChatProvider[];
  describedBy?: string;
  onSave?(patch: SettingsPatch, onFailed?: () => void): Promise<boolean>;
}) {
  const t = useT();
  const language = useLanguage();
  const nameOf = useModelNames();
  const payerName = usePayerName(providers);
  const user = useAppStore((state) => state.settings?.user);
  const localOnly = useAppStore((state) => state.embedding?.localOnly === true);
  const saved = keyOf(user?.chatModel);
  // Shown at once; the setting follows when the core has it.
  const [value, setValue] = useState(saved);
  const ownSave = useSettingSave();
  useEffect(() => setValue(saved), [saved]);

  const modelOf = (choice: ChatModelChoice) => nameOf(choice.modelId, choice.providerId).name;
  const labelOf = (choice: ChatModelChoice) => {
    const group = groups.find((each) => each.provider.id === choice.providerId);
    return group
      ? `${modelOf(choice)} · ${providerName(group.provider, t, language)}`
      : modelOf(choice);
  };
  // In Local mode only what runs here is offered; a cloud model chosen before stays shown.
  const options = groups
    .filter((group) => !localOnly || group.provider.service === null)
    .flatMap((group) =>
      group.models
        .filter((modelId) => !(localOnly && group.cloud.includes(modelId)))
        .map((modelId) => ({ providerId: group.provider.id, modelId })),
    );
  const current = choiceOf(value);
  // A provider's menu may not list the model in use, or not have loaded yet.
  if (
    current &&
    providers.some((each) => each.id === current.providerId) &&
    !options.some((each) => keyOf(each) === value)
  ) {
    options.unshift(current);
  }
  const providerOf = (choice: ChatModelChoice) =>
    providers.find((each) => each.id === choice.providerId) ??
    groups.find((each) => each.provider.id === choice.providerId)?.provider;
  const grouped = groupByPayer(options, (choice) => {
    const provider = providerOf(choice);
    return provider ? payerOf(provider) : { kind: "keys" };
  });
  const empty = options.length === 0;

  const choose = (next: string) => {
    const choice = choiceOf(next);
    if (!choice) return;
    setValue(next);
    const patch: SettingsPatch = { user: { chatModel: choice } };
    const rollback = () =>
      setValue((shown) =>
        shown === next ? keyOf(useAppStore.getState().settings?.user?.chatModel) : shown,
      );
    if (onSave) {
      void onSave(patch, rollback);
    } else {
      void ownSave.save(patch, rollback);
    }
  };

  // With no account or key there is nothing to choose: said as text, not a picker that can't open.
  if (providers.length === 0) {
    return (
      <span
        id={id}
        data-testid="model-default-chatModel"
        aria-describedby={describedBy}
        className="text-ui leading-5 text-ink-meta"
      >
        {t("models.defaults.noModel")}
      </span>
    );
  }
  return (
    <div className="flex flex-col">
      <PopUpSelect
        id={id}
        aria-describedby={describedBy}
        data-testid="model-default-chatModel"
        value={value}
        disabled={empty}
        title={current ? current.modelId : undefined}
        onChange={(event) => choose(event.target.value)}
        className={popUpWidth}
      >
        {(empty || !current) && <option value="">{t("models.defaults.noModel")}</option>}
        {grouped.map(({ payer, items }) => (
          <optgroup
            key={payer.kind === "plan" ? payer.providerId : payer.kind}
            label={payerName(payer)}
          >
            {items.map((choice) => (
              <option key={keyOf(choice)} value={keyOf(choice)} title={choice.modelId}>
                {labelOf(choice)}
              </option>
            ))}
          </optgroup>
        ))}
      </PopUpSelect>
      {!onSave && (
        <SettingSaveProblem
          failed={ownSave.failed}
          setting={t("ai.jobs.answers")}
          testId="model-default-chatModel-problem"
          className="mt-1 text-small leading-[18px] text-ink-meta"
        />
      )}
    </div>
  );
}
