import { useT } from "../i18n";
import { DetailsLine } from "./DetailsLine";
import { SettingsGroup, SettingsSection, SettingsSwitchRow } from "./settings/SettingsGroup";
import { type SettingSaveFailure, SettingSaveProblem } from "./settings/useSettingSave";

export function CrashReports({
  enabled,
  failed,
  onChange,
}: {
  enabled: boolean;
  failed: SettingSaveFailure | null;
  onChange(enabled: boolean): void;
}) {
  const t = useT();
  return (
    <SettingsSection title={t("privacy.crashReports.title")} testId="crash-reports">
      <SettingsGroup>
        <SettingsSwitchRow
          label={t("privacy.crashReports.toggle")}
          detail={
            <DetailsLine
              testId="crash-reports-description"
              details={t("privacy.crashReports.body.details")}
            >
              {t("privacy.crashReports.body")}
            </DetailsLine>
          }
          checked={enabled}
          onChange={onChange}
          switchTestId="crash-reports-switch"
        >
          <SettingSaveProblem failed={failed} setting={t("privacy.crashReports.toggle")} />
        </SettingsSwitchRow>
      </SettingsGroup>
    </SettingsSection>
  );
}
