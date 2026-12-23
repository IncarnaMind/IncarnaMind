import type { AgentClient, AgentClientId } from "../api/agents";
import type { ClientDefinition } from "./clientDefinitions";

/** Their makers' way to install them is a command to type, which the User is told before choosing one (#5055). */
const BY_COMMAND: ReadonlySet<AgentClientId> = new Set([
  "opencode",
  "openclaw",
  "gemini-cli",
  "qwen-code",
  "kimi-code",
  "goose",
]);

const APP_PAGES: Partial<Record<AgentClientId, string>> = {
  "claude-desktop": "https://claude.com/download",
  cursor: "https://cursor.com/download",
  workbuddy: "https://www.workbuddy.cn/",
};

/** Where the User gets an agent that isn't on this computer, and whether that takes a command. */
export function installOf(
  client: Pick<ClientDefinition, "installUrl"> & { id: AgentClientId },
): Pick<AgentClient, "installUrl" | "installsByCommand"> {
  const installUrl = APP_PAGES[client.id] ?? client.installUrl;
  return {
    ...(installUrl && { installUrl }),
    ...(BY_COMMAND.has(client.id) && { installsByCommand: true }),
  };
}
