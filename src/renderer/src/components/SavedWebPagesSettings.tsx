import { useT } from "../i18n";
import { useAppStore } from "../store";
import { SwitchSetting } from "./SwitchSetting";
import { SettingSaveProblem, useSettingSave } from "./settings/useSettingSave";

export function SavedWebPagesSettings() {
  const t = useT();
  const on = useAppStore((state) => state.settings?.user.keepWebPageLook);
  const { failed, save } = useSettingSave();
  if (on === undefined) return null;
  return (
    <SwitchSetting
      sectionTestId="saved-web-pages-settings"
      heading={t("web.settings.pages.title")}
      title={t("web.settings.keepLook")}
      description={t("webPages.keepLook.body")}
      switchTestId="keep-web-page-look-switch"
      on={on}
      onChange={(next) => void save({ user: { keepWebPageLook: next } })}
    >
      <SettingSaveProblem failed={failed} setting={t("web.settings.keepLook")} />
    </SwitchSetting>
  );
}
