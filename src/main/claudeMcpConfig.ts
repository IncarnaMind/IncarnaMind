import { writeFile } from "node:fs/promises";
import type { AgentLaunch } from "../core/api";

export function writeClaudeMcpConfig(
  file: string,
  name: string,
  launch: AgentLaunch,
  alwaysLoad: boolean,
) {
  return writeFile(
    file,
    JSON.stringify({
      mcpServers: {
        [name]: { type: "stdio", ...launch, ...(alwaysLoad && { alwaysLoad }) },
      },
    }),
    { mode: 0o600 },
  );
}
