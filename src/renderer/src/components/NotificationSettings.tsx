import { useT } from "../i18n";
import { MeetingOfferSettings } from "./MeetingOfferSettings";
import { SettingsGroup, SettingsSection } from "./settings/SettingsGroup";

/** Settings → General → Notifications: the offers to take notes in meetings (#189). */
export function NotificationSettings() {
  const t = useT();
  return (
    <SettingsSection title={t("settings.notifications")} testId="notification-settings">
      <SettingsGroup>
        <MeetingOfferSettings />
      </SettingsGroup>
    </SettingsSection>
  );
}
