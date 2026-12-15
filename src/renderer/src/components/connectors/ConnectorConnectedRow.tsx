import { focusComposer } from "../../commands/assistant";
import { useT } from "../../i18n";
import { ownAiOnlyNow } from "../../ownAiPanel";
import { useAppStore } from "../../store";
import { CheckLineIcon } from "../icons";
import { SettingsGroup, SettingsRow } from "../settings/SettingsGroup";
import { buttonStyle } from "../ui";

/** Status row shown right after connecting a Connector from the directory. */
export function ConnectorConnectedRow({ name }: { name: string }) {
  const t = useT();
  return (
    <SettingsGroup>
      <SettingsRow
        role="status"
        data-testid="connector-connected"
        label={
          <span className="flex items-center gap-2">
            <CheckLineIcon className="shrink-0 text-ink-secondary" />
            {t("connectors.directory.done", { name })}
          </span>
        }
        control={
          !ownAiOnlyNow() && (
            <button
              type="button"
              data-testid="connector-try"
              onClick={(event) => {
                // The window is inert until Settings has closed: the composer can take the focus then.
                event.currentTarget
                  .closest("dialog")
                  ?.addEventListener("close", () => focusComposer(), { once: true });
                useAppStore.getState().closeSettings();
              }}
              className={buttonStyle("secondary", "sm")}
            >
              {t("connectors.directory.try")}
            </button>
          )
        }
      />
    </SettingsGroup>
  );
}
