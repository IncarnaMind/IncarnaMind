import { useT } from "../i18n";
import { useAppStore } from "../store";
import { DetailsLine } from "./DetailsLine";
import { SwitchSetting } from "./SwitchSetting";
import { SettingSaveProblem, useSettingSave } from "./settings/useSettingSave";

/**
 * Settings → Search → Checks: the switch that leaves the files IncarnaMind
 * wrote out of checks' evidence (#80), on by default. A Folder can count
 * them while it stays on (the Library's folder form).
 */
export function EvidenceSettings() {
  const t = useT();
  const on = useAppStore((state) => state.settings?.user.leaveOutOwnFiles);
  const { failed, save } = useSettingSave();
  if (on === undefined) return null;
  return (
    <SwitchSetting
      sectionTestId="evidence-settings"
      heading={t("evidence.settings.title")}
      title={t("evidence.settings.switch")}
      description={
        <DetailsLine testId="evidence-description" details={t("evidence.settings.body.details")}>
          {t("evidence.settings.body")}
        </DetailsLine>
      }
      switchTestId="evidence-switch"
      on={on}
      onChange={(next) => void save({ user: { leaveOutOwnFiles: next } })}
    >
      <SettingSaveProblem failed={failed} setting={t("evidence.settings.switch")} />
    </SwitchSetting>
  );
}
