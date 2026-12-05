import type { MessageKey } from "../../../../shared/i18n";
import { useT } from "../../i18n";
import { type SettingsTarget, settingsPageLabels } from "../../settingsPages";
import { useAppStore } from "../../store";
import { ChevronRightLineIcon } from "../icons";
import { SettingsGroup, SettingsRowAction, SettingsSection } from "./SettingsGroup";

/** Where a setting that moved to Settings › AI used to be: its name, optional current value, and a link to it there. */
export function MovedToAi({
  testId,
  title,
  at,
  value,
  showMoved = true,
}: {
  testId: string;
  title: MessageKey;
  at: SettingsTarget;
  value?: string;
  showMoved?: boolean;
}) {
  const t = useT();
  const open = useAppStore((state) => state.openSettings);
  return (
    <SettingsSection testId={testId}>
      <SettingsGroup>
        <SettingsRowAction
          testId={`${testId}-link`}
          label={t(title)}
          detail={showMoved ? t("ai.moved", { page: t(settingsPageLabels.ai) }) : undefined}
          trailing={
            value !== undefined ? (
              <span className="flex shrink-0 items-center gap-1.5">
                <span data-testid={`${testId}-value`} className="text-ui text-ink-meta">
                  {value}
                </span>
                <ChevronRightLineIcon className="shrink-0 text-ink-placeholder" />
              </span>
            ) : undefined
          }
          onClick={() => open("ai", at)}
        />
      </SettingsGroup>
    </SettingsSection>
  );
}
