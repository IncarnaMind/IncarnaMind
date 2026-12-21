import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { SettingsSwitchRow } from "../settings/SettingsGroup";
import { SettingSaveProblem, useSettingSave } from "../settings/useSettingSave";

/**
 * Settings › AI › Check what your own AI writes (#3154, #3576): a switch, off by default. Off,
 * what an outside agent writes or hands over waits for the User's Check, as any sentence does.
 */
export function CheckWritesRow() {
  const t = useT();
  const on = useAppStore((state) => state.settings?.user.checkAssistantWrites);
  const { failed, save } = useSettingSave();
  if (on === undefined) return null;
  return (
    <SettingsSwitchRow
      testId="check-writes-settings"
      label={t("ai.jobs.checkWrites")}
      detail={t("ai.jobs.checkWrites.line")}
      checked={on}
      onChange={(next) => void save({ user: { checkAssistantWrites: next } })}
      switchTestId="check-writes-switch"
    >
      <SettingSaveProblem failed={failed} setting={t("ai.jobs.checkWrites")} />
    </SettingsSwitchRow>
  );
}
