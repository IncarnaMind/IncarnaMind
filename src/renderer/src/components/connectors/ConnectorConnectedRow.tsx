import { useT } from "../../i18n";
import { CheckLineIcon } from "../icons";
import { SettingsGroup, SettingsRow } from "../settings/SettingsGroup";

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
      />
    </SettingsGroup>
  );
}
