/** What a Tool sends back over MCP: a result or a refusal. */
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { Logger } from "../adapters";
import type { AgentToolName } from "../api";
import { AgentRefusedError } from "./access";
import { ensureResultFits, type ResultBound, resultFits, resultSize } from "./resultBound";

/** A Tool's result that passed the bound, by the Tool's name and its sizes: never its content. */
export type OversizedResult = (
  tool: AgentToolName,
  size: ReturnType<typeof resultSize>,
  error?: unknown,
) => void;

/** Logs an oversized Tool result (and any fit refusal) without logging payload content (#3941, #4339). */
export const oversizedResultLogger =
  (log: Logger): OversizedResult =>
  (tool, size, error) =>
    log.warn("agents.resultOverBound", {
      tool,
      ...size,
      ...(error !== undefined && {
        error: error instanceof Error ? error.message : String(error),
      }),
    });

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

/** Runs a Tool handler and keeps its MCP result inside `largest`, logging any overflow or fit error. */
export async function boundAnswer(
  name: AgentToolName,
  run: () => Promise<object>,
  largest: ResultBound,
  oversized: OversizedResult,
  shown?: (text: string) => void,
): Promise<CallToolResult> {
  let result: object;
  try {
    result = await run();
  } catch (error) {
    return refused(error);
  }
  if (!resultFits(result, largest)) {
    const size = resultSize(result, largest);
    try {
      result = ensureResultFits(result, largest);
      oversized(name, size);
    } catch (error) {
      oversized(name, size, error);
      return refused(error);
    }
  }
  return ok(result, shown);
}
