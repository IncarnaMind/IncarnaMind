import { useEffect, useState } from "react";
import type { OpenAtLogin } from "../../../core/api";
import { core } from "../core";
import { cachedOpenAtLogin, rememberOpenAtLogin } from "../generalSettingsCache";
import { useT } from "../i18n";
import { onMac } from "../platformOffers";
import { useSettingsTarget } from "../settingsTarget";
import { useAppStore } from "../store";
import { closeTip } from "../tips";
import { ProblemLine } from "./ProblemLine";
import { SettingsGroup, SettingsSection, SettingsSwitchRow } from "./settings/SettingsGroup";
import { SettingSaveProblem, useSettingSave } from "./settings/useSettingSave";

const TARGET = ["background"] as const;

/**
 * Settings → General → Running in the background (#189): opening at login, through the system,
 * and keeping IncarnaMind in the menu bar (the tray on Windows and Linux) with its window closed.
 * Both are on from a new data folder's first start (#3758), so the offers to take notes can come;
 * in one an earlier version started, setting up Meetings turns them on unless the User changed
 * one here first.
 */
export function BackgroundSettings() {
  const t = useT();
  const keepRunning = useAppStore((state) => state.settings?.device.keepRunning);
  const keepRunningSave = useSettingSave();
  const [login, setLogin] = useState<OpenAtLogin | null>(cachedOpenAtLogin);
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  useEffect(() => {
    let live = true;
    core.getOpenAtLogin().then(
      (found) => {
        rememberOpenAtLogin(found);
        if (live) setLogin(found);
      },
      (error: unknown) => useAppStore.getState().reportError(error),
    );
    return () => {
      live = false;
    };
  }, []);
  const section = useSettingsTarget<HTMLElement>(TARGET, keepRunning !== undefined);
  if (keepRunning === undefined) return null;
  const mac = onMac();

  const setOpenAtLogin = (on: boolean) => {
    if (!login) return;
    const before = login;
    setLogin({ ...login, on });
    setFailed(null);
    core.setOpenAtLogin(on).then(
      (saved) => {
        rememberOpenAtLogin(saved);
        setLogin(saved);
        closeTip("call-offers");
      },
      (error: unknown) => {
        setLogin(before);
        setFailed({ error });
      },
    );
  };

  return (
    <SettingsSection ref={section} title={t("settings.background")} testId="background-settings">
      <SettingsGroup>
        {login?.supported && (
          <SettingsSwitchRow
            label={t("settings.openAtLogin")}
            detail={t("settings.openAtLogin.detail")}
            checked={login.on}
            onChange={setOpenAtLogin}
            switchTestId="open-at-login-switch"
          >
            <SettingSaveProblem
              failed={failed}
              setting={t("settings.openAtLogin")}
              testId="open-at-login-problem"
            />
            {login.on && login.needsApproval && (
              <ProblemLine
                role="status"
                testId="open-at-login-approve"
                action={{
                  label: t("settings.openAtLogin.openSettings"),
                  onClick: () =>
                    void core.openLoginItemSettings().catch(useAppStore.getState().reportError),
                }}
              >
                {t("settings.openAtLogin.approve")}
              </ProblemLine>
            )}
          </SettingsSwitchRow>
        )}
        <SettingsSwitchRow
          label={t(mac ? "settings.keepRunning.mac" : "settings.keepRunning.other")}
          detail={t(mac ? "settings.keepRunning.detail.mac" : "settings.keepRunning.detail.other")}
          checked={keepRunning}
          onChange={(on) => {
            void keepRunningSave.save({ device: { keepRunning: on } }).then((ok) => {
              if (ok) closeTip("call-offers");
            });
          }}
          switchTestId="keep-running-switch"
        >
          <SettingSaveProblem
            failed={keepRunningSave.failed}
            setting={t(mac ? "settings.keepRunning.mac" : "settings.keepRunning.other")}
          />
        </SettingsSwitchRow>
      </SettingsGroup>
    </SettingsSection>
  );
}
