import type { AgentPairing } from "../api/agents";
import { NotFoundError } from "../errors";
import type { Logger } from "../logger";

/** What an ask needs to know of the app its link would open. */
export interface AskLinkOptions {
  /** Opens a link in the agent's app; null where this copy of IncarnaMind can't. */
  openLink: ((url: string) => Promise<void>) | null;
  /** Whether an app here takes the link, asked without opening it. */
  takesLink?(url: string): boolean;
  /** Whether the agent's app or command was found on this computer. */
  installed?(client: string): Promise<boolean>;
  log: Logger;
}

type Asked = Pick<AgentPairing, "client" | "name">;

/** Refuses an ask that would go nowhere: no app takes its link, and the agent isn't on this computer (#5055). */
export async function refuseNotInstalled(
  options: AskLinkOptions,
  { client, name }: Asked,
  link: string | null,
): Promise<void> {
  if (!link || !client || options.takesLink?.(link) !== false) return;
  if ((await options.installed?.(client)) !== false) return;
  throw new NotFoundError({ key: "error.agent.notInstalled", values: { agent: name } });
}

/** Whether the agent's app opened with the link; where it didn't, the line is copied. */
export async function openedInApp(
  options: AskLinkOptions,
  { client }: Asked,
  link: string | null,
): Promise<boolean> {
  // Windows says a link no app takes was opened, so it isn't asked to open one.
  if (!link || !options.openLink || options.takesLink?.(link) === false) return false;
  try {
    await options.openLink(link);
    return true;
  } catch (error) {
    options.log.warn("agents.askLinkUnopened", {
      client: client ?? "other",
      error: error instanceof Error ? error.name : "unknown",
    });
    return false;
  }
}
