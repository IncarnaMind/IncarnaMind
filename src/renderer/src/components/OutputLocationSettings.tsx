import { useEffect, useId, useRef, useState } from "react";
import type { OutputSettings } from "../../../core/api";
import { core } from "../core";
import { errorMessage, settingSaveMessage } from "../errors";
import { cachedOutputSettings, rememberOutputSettings } from "../generalSettingsCache";
import { translateNow, useT } from "../i18n";
import { folderName } from "../linkedFolders";
import { chooseOutputLocation } from "../outputFiles";
import { useSettingsTarget } from "../settingsTarget";
import { PathText } from "./PathText";
import { ProblemLine } from "./ProblemLine";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "./settings/SettingsGroup";
import { buttonStyle } from "./ui";

const TARGET = ["output-location"] as const;

/**
 * Settings → General → Output location: where new files go, the default
 * Documents › IncarnaMind until the User picks another, changed with
 * the system's folder dialog; and, once IncarnaMind has asked about any, the
 * Linked folders it may or may not add files to, each with its switch.
 */
export function OutputLocationSettings() {
  const t = useT();
  const titleId = useId();
  const [settings, setSettings] = useState<OutputSettings | null>(cachedOutputSettings);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [saveProblem, setSaveProblem] = useState<{ error: unknown; setting: string } | null>(null);
  const [rowProblem, setRowProblem] = useState<{ id: string; error: unknown } | null>(null);

  useEffect(() => {
    let current = true;
    const apply = (loaded: OutputSettings) => {
      rememberOutputSettings(loaded);
      if (current) setSettings(loaded);
    };
    core.getOutputSettings().then(apply, (failure: unknown) => {
      if (current) setLoadProblem(errorMessage(failure, translateNow));
    });
    const stop = core.on("outputSettings.changed", apply);
    return () => {
      current = false;
      stop();
    };
  }, []);

  const changeButton = useRef<HTMLButtonElement>(null);
  const section = useSettingsTarget<HTMLElement>(TARGET, settings !== null, () =>
    changeButton.current?.focus({ preventScroll: true }),
  );

  const changeLocation = async () => {
    setLoadProblem(null);
    setSaveProblem(null);
    try {
      const updated = await chooseOutputLocation();
      if (updated) {
        rememberOutputSettings(updated);
        setSettings(updated);
      }
    } catch (failure) {
      setSaveProblem({ error: failure, setting: t("outputLocation.title") });
    }
  };

  const changeLinked = async (linkedFolderId: string, allowed: boolean) => {
    setRowProblem(null);
    try {
      const updated = await core.setLinkedFolderWriting(linkedFolderId, allowed);
      rememberOutputSettings(updated);
      setSettings(updated);
    } catch (failure) {
      setRowProblem({ id: linkedFolderId, error: failure });
    }
  };

  if (!settings) return null;
  const { location, linkedFolders } = settings;
  const problemText = saveProblem
    ? settingSaveMessage(saveProblem.error, saveProblem.setting, t)
    : loadProblem
      ? t("outputLocation.failed", { reason: loadProblem })
      : null;

  return (
    <section ref={section} data-testid="output-location-settings" className="flex flex-col gap-6">
      <SettingsSection
        title={t("outputLocation.title")}
        titleId={titleId}
        tip={t("outputLocation.body.tip")}
        help={
          (!location || problemText) && (
            <>
              {!location && (
                <span data-testid="output-location-default">{t("outputLocation.default")}</span>
              )}
              {problemText && (
                <ProblemLine testId="output-location-problem" className="mt-1">
                  {problemText}
                </ProblemLine>
              )}
            </>
          )
        }
      >
        <SettingsGroup>
          <SettingsRow
            label={
              <PathText
                path={location ?? settings.suggested}
                testId="output-location-path"
                className="font-mono text-ui leading-5 text-ink-secondary"
              />
            }
            control={
              <button
                ref={changeButton}
                type="button"
                data-testid="output-location-change"
                aria-describedby={titleId}
                onClick={() => void changeLocation()}
                className={buttonStyle("secondary", "sm")}
              >
                {t("outputLocation.change")}
              </button>
            }
          />
        </SettingsGroup>
      </SettingsSection>
      {linkedFolders.length > 0 && (
        <SettingsSection
          title={t("outputLocation.linked.title")}
          testId="linked-folder-writing"
          help={t("outputLocation.linked.body")}
        >
          <SettingsGroup role="list">
            {linkedFolders.map((each) => (
              <SettingsRow
                key={each.linkedFolderId}
                role="listitem"
                data-testid="linked-folder-writing-row"
                data-allowed={each.allowed}
                label={<span className="block truncate">{folderName(each.path)}</span>}
                detail={<PathText path={each.path} />}
                control={
                  <SettingsSwitch
                    ariaLabel={t("outputLocation.linked.allow", { name: folderName(each.path) })}
                    testId="linked-folder-writing-switch"
                    checked={each.allowed}
                    onChange={(allowed) => void changeLinked(each.linkedFolderId, allowed)}
                  />
                }
              >
                {rowProblem?.id === each.linkedFolderId && (
                  <ProblemLine testId="setting-save-problem">
                    {settingSaveMessage(rowProblem.error, t("outputLocation.linked.title"), t)}
                  </ProblemLine>
                )}
              </SettingsRow>
            ))}
          </SettingsGroup>
        </SettingsSection>
      )}
    </section>
  );
}
