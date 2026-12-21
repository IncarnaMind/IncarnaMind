import { useCallback, useId, useRef, useState } from "react";
import { core } from "../../core";
import { useT } from "../../i18n";
import { localModeChosen } from "../../localMode";
import { useSettingsTarget } from "../../settingsTarget";
import { useAppStore } from "../../store";
import { DetailsLine } from "../DetailsLine";
import { Switch } from "../Switch";
import { SettingsRow } from "../settings/SettingsGroup";
import { SettingSaveProblem, useSettingSave } from "../settings/useSettingSave";
import { UndoLineAt } from "../UndoLine";
import { noticeClass } from "../ui";

const TARGET = ["local-mode"] as const;
/** Its Undo shows under its own words, where the switch was pressed. */
const LOCAL_MODE_UNDO_PLACE = "settings:local-mode";

/** Settings › AI › Limits: "Keep everything on this computer", with Undo. */
export function LocalOnlyRow() {
  const t = useT();
  const id = useId();
  const localOnly = useAppStore((state) => state.embedding?.localOnly);
  const readiness = useAppStore((state) => state.chatReadiness);
  const [busy, setBusy] = useState(false);
  const { failed, run } = useSettingSave();
  const field = useRef<HTMLInputElement>(null);
  const chatService = readiness && "provider" in readiness ? readiness.provider.service : null;
  // Showing the dialog moves the focus after this runs, as for the author name.
  const focusSwitch = useCallback(
    () => queueMicrotask(() => field.current?.focus({ preventScroll: true })),
    [],
  );
  const row = useSettingsTarget<HTMLDivElement>(TARGET, localOnly !== undefined, focusSwitch);

  if (localOnly === undefined) return null;

  const change = async (enabled: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await run(async () => {
        await core.setLocalOnly(enabled);
        await localModeChosen(!enabled, LOCAL_MODE_UNDO_PLACE);
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsRow
      ref={row}
      data-testid="local-only-setting"
      label={t("embeddingProviders.localOnly.label")}
      htmlFor={id}
      detail={
        <>
          <DetailsLine
            id={`${id}-description`}
            testId="embedding-local-only-description"
            details={t("embeddingProviders.localOnly.body.details")}
          >
            {t("embeddingProviders.localOnly.body")}
          </DetailsLine>
          <UndoLineAt place={LOCAL_MODE_UNDO_PLACE} className="empty:hidden" />
        </>
      }
      control={
        <Switch
          ref={field}
          id={id}
          testId="local-only"
          describedBy={`${id}-description`}
          checked={localOnly}
          busy={busy}
          onChange={(checked) => void change(checked)}
        />
      }
    >
      <SettingSaveProblem failed={failed} setting={t("embeddingProviders.localOnly.label")} />
      {localOnly && chatService && (
        <p className={noticeClass}>
          {t("embeddingProviders.localOnly.cloudChat", { service: chatService.name })}
        </p>
      )}
    </SettingsRow>
  );
}
