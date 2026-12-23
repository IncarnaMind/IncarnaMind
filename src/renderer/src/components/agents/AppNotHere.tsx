import type { AgentClient } from "../../../../core/api";
import { useT } from "../../i18n";
import { buttonStyle } from "../ui";

/** Where a desktop AI app that wasn't found here is downloaded; null for one that is here. */
export const appToGet = (client: AgentClient): string | null =>
  client.chat && !client.installed ? (client.installUrl ?? null) : null;

/**
 * Connecting an app that wasn't found here (#5055): Get the app first, and Connect anyway beside
 * it, as an app can be installed where IncarnaMind doesn't look.
 */
export function GetTheApp({
  url,
  size,
  disabled,
  testId,
  onConnect,
}: {
  url: string;
  size: "sm" | "md";
  disabled: boolean;
  testId: string;
  onConnect(): void;
}) {
  const t = useT();
  return (
    <>
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        onClick={onConnect}
        className={buttonStyle("ghost", size)}
      >
        {t("agents.connect.anyway")}
      </button>
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        data-testid={`${testId}-get-app`}
        className={`${buttonStyle("primary", size)} inline-flex items-center`}
      >
        {t("agents.connect.getApp")}
      </a>
    </>
  );
}
