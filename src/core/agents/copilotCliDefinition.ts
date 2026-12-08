import { SERVER_KEY, serverEntry } from "./clientCommands";
import type { ClientDefinition } from "./clientDefinitions";

/**
 * Standalone GitHub Copilot CLI (`copilot`), separate from VS Code's editor launcher (`code`).
 * Kept manual so connecting Copilot CLI never silently overwrites a separate VS Code pairing in
 * `~/.copilot/mcp-config.json`; Note conversations attach a per-session server over ACP (#4049).
 * https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server
 */
export const COPILOT_CLI_DEFINITION = {
  id: "copilot-cli",
  name: "GitHub Copilot CLI",
  otherNames: ["Copilot", "GitHub Copilot"],
  setup: "manual",
  noteConversation: true,
  installUrl: "https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli",
  pasted: (launch) =>
    `${JSON.stringify({ mcpServers: { [SERVER_KEY]: { type: "stdio", ...serverEntry(launch), tools: ["*"] } } }, null, 2)}\n`,
  commands: ["copilot"],
  homePrograms: ["copilot", "copilot.exe"].map((bin) => [".local", "bin", bin] as const),
  skills: [[".copilot", "skills"]],
} as const satisfies ClientDefinition;
