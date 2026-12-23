import { core } from "./core";
import { describeError } from "./errors";
import { useNotices } from "./notices";

/**
 * Says that the app asked isn't on this computer, with where to get it (#5055); false for any other
 * failure, which the caller says.
 */
export async function saidNotInstalled(error: unknown, client: string | null): Promise<boolean> {
  if (describeError(error).wording?.key !== "error.agent.notInstalled") return false;
  const clients = await core.listAgentClients().catch(() => []);
  const url = clients.find((each) => each.id === client)?.installUrl;
  useNotices.getState().showError(
    error,
    url
      ? {
          label: (t) => t("agents.connect.getApp"),
          run: () => void window.open(url, "_blank", "noreferrer"),
        }
      : undefined,
  );
  return true;
}
