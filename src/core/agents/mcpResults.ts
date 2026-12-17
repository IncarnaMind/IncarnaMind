/** What a Tool sends back over MCP: a result or a refusal. */
import type { CallToolResult } from "@modelcontextprotocol/server";
import { AgentRefusedError } from "./access";

/** A result an agent reads: typed, and the same JSON as text, which `shown` gets as sent (#4131). */
export function ok(result: object, shown?: (text: string) => void): CallToolResult {
  const text = JSON.stringify(result);
  shown?.(text);
  return {
    content: [{ type: "text", text }],
    structuredContent: result as Record<string, unknown>,
  };
}

/** A refusal, in plain words the agent can pass on. */
export function refused(error: unknown): CallToolResult {
  const message =
    error instanceof AgentRefusedError ? error.message : "IncarnaMind couldn't do that.";
  return { content: [{ type: "text", text: message }], isError: true };
}
