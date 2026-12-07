/**
 * Stdio JSON-RPC responders used by `./agentShim` when it must not open the app socket
 * (incomplete settings, unavailable/untrusted socket, or a standing `incarnamind` entry spawned
 * inside an IncarnaMind-hosted run; #4049). Imported ONLY by `./agentShim` so its Rollup build
 * stays one self-contained file.
 */

import { HOSTED_RUN_ENV, HOSTED_SESSION_ARG } from "../shared/agentSocket";

export { HOSTED_RUN_ENV, HOSTED_SESSION_ARG };

const SUPPRESSED_IN_HOSTED_RUN =
  "IncarnaMind's standing connection is disabled during a note conversation or check. Use the session server attached to this run instead. / 在笔记对话或核对运行期间，常驻的 IncarnaMind 连接已停用，请改用本次会话附加的服务。";

/** Answers every request on stdin with an error saying `message`, until stdin ends. */
export function refuseEverything(message: string): void {
  let pending = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    pending += chunk;
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      let request: unknown;
      try {
        request = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof request !== "object" || request === null || !("id" in request)) continue;
      const reply = { jsonrpc: "2.0", id: request.id, error: { code: -32000, message } };
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

/**
 * Serves an empty MCP server without ever opening the app socket: answers `initialize`, returns an
 * empty list for `tools/list` (and resources/prompts), and refuses every `tools/call` or other
 * request (#4049).
 */
export function serveSuppressedStandingServer(): void {
  let pending = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    pending += chunk;
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      let request: unknown;
      try {
        request = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof request !== "object" || request === null || !("id" in request)) continue;
      const msg = request as { id: unknown; method?: unknown; params?: Record<string, unknown> };
      const method = typeof msg.method === "string" ? msg.method : "";
      let reply: Record<string, unknown>;
      if (method === "initialize") {
        const protocolVersion =
          typeof msg.params?.protocolVersion === "string"
            ? msg.params.protocolVersion
            : "2024-11-05";
        reply = {
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "incarnamind", version: "0.0.0" },
          },
        };
      } else if (method === "tools/list") {
        reply = { jsonrpc: "2.0", id: msg.id, result: { tools: [] } };
      } else if (method === "resources/list") {
        reply = { jsonrpc: "2.0", id: msg.id, result: { resources: [] } };
      } else if (method === "resources/templates/list") {
        reply = { jsonrpc: "2.0", id: msg.id, result: { resourceTemplates: [] } };
      } else if (method === "prompts/list") {
        reply = { jsonrpc: "2.0", id: msg.id, result: { prompts: [] } };
      } else if (method === "ping") {
        reply = { jsonrpc: "2.0", id: msg.id, result: {} };
      } else {
        reply = {
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32000, message: SUPPRESSED_IN_HOSTED_RUN },
        };
      }
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
