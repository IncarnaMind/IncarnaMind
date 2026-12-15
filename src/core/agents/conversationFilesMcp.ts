import {
  type CallToolResult,
  isInputRequiredResult,
  type McpServer,
  ProtocolError,
  ProtocolErrorCode,
  type RegisteredTool,
  type ServerContext,
  type StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";
import { AgentRefusedError } from "./refusals";

export interface RegisteredToolDispatchEntry {
  readonly handle: RegisteredTool;
  readonly inputSchema: StandardSchemaWithJSON;
  readonly outputSchema?: StandardSchemaWithJSON;
  readonly invoke: (args: unknown, ctx: ServerContext) => Promise<CallToolResult> | CallToolResult;
}

/**
 * Installs a supported `server.server.setRequestHandler("tools/call", ...)` handler in
 * conversation-files mode (#4392): returns a plain refusal naming the mirrored folder for withheld
 * Tools (which are omitted from `tools/list`) and dispatches offered Tools through their registered
 * schemas, handlers, and era-aware `projectCallToolResult`. Never mutates `setRequestHandler`.
 */
export function installWithheldToolDispatch(
  server: McpServer,
  registered: ReadonlyMap<string, RegisteredToolDispatchEntry>,
  access: {
    readonly withheldToolRefusal?: (name: string) => string | null;
    readonly beforeMcpToolCall?: (tool?: string) => Promise<void>;
  },
  refused: (error: unknown) => CallToolResult,
): void {
  server.server.setRequestHandler("tools/call", async (request, ctx) => {
    const name = request.params.name;
    if (access.beforeMcpToolCall) {
      try {
        await access.beforeMcpToolCall(name);
      } catch (error) {
        return refused(error);
      }
    }
    const message = access.withheldToolRefusal?.(name);
    if (typeof message === "string") {
      return refused(new AgentRefusedError("off", message));
    }
    const entry = registered.get(name);
    if (!entry) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} not found`);
    }
    if (!entry.handle.enabled) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} disabled`);
    }
    try {
      const parsed = await entry.inputSchema["~standard"].validate(request.params.arguments ?? {});
      if (parsed.issues) {
        const detail = parsed.issues.map((issue) => issue.message).join("; ");
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          `Input validation error: Invalid arguments for tool ${name}: ${detail}`,
        );
      }
      const result = await Promise.resolve(entry.invoke(parsed.value, ctx));
      if (!result.isError && entry.outputSchema && !isInputRequiredResult(result)) {
        if (result.structuredContent === undefined) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            `Output validation error: Tool ${name} has an output schema but no structured content was provided`,
          );
        }
        const checked = await entry.outputSchema["~standard"].validate(result.structuredContent);
        if (checked.issues) {
          const detail = checked.issues.map((issue) => issue.message).join("; ");
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            `Output validation error: Invalid structured content for tool ${name}: ${detail}`,
          );
        }
      }
      if (isInputRequiredResult(result)) return result;
      return server.server.projectCallToolResult(result, entry.handle.outputSchemaJson);
    } catch (error) {
      if (
        error instanceof ProtocolError &&
        error.code === ProtocolErrorCode.UrlElicitationRequired
      ) {
        throw error;
      }
      return {
        content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      };
    }
  });
}
