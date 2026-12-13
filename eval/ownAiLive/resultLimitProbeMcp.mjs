#!/usr/bin/env node
/**
 * Local stdio MCP server for measuring a host's tool-result size limit (#4339).
 *
 * Exposes two read-only tools matching IncarnaMind's MCP SDK (`@modelcontextprotocol/server`):
 * - `probe_result_text`: returns `{ content: [{ type: "text", text }] }` (text only).
 * - `probe_result_structured`: returns `{ content: [{ type: "text", text }], structuredContent }`
 *   with an `outputSchema`, matching `src/core/agents/mcp.ts`'s `ok()` format.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport, serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

const casesFile = process.argv[2] ?? "";
const logFile = process.argv[3] ?? "";
if (!casesFile) {
  process.stderr.write("resultLimitProbeMcp: missing cases file path\n");
  process.exit(2);
}

const rawCases = JSON.parse(readFileSync(casesFile, "utf8"));
const caseMap = new Map(rawCases.map((entry) => [entry.caseId, entry]));

const logEvent = (entry) => {
  if (!logFile) return;
  try {
    appendFileSync(logFile, `${JSON.stringify({ tsMs: Date.now(), ...entry })}\n`, "utf8");
  } catch {
    // Ignore log errors so stdio MCP traffic is never disrupted.
  }
};

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const inputSchema = z.object({
  caseId: z.string().describe("Exact caseId requested in the prompt."),
});

const outputSchema = z.object({
  caseId: z.string(),
  start: z.string(),
  body: z.string(),
  end: z.string(),
});

function handleCase(toolName, structured, caseId) {
  const entry = caseMap.get(caseId);
  if (!entry) {
    return {
      content: [{ type: "text", text: `Unknown probe caseId: ${caseId}` }],
      isError: true,
    };
  }
  const expectedStructured = entry.format === "structured";
  if (structured !== expectedStructured) {
    return {
      content: [
        {
          type: "text",
          text: `Format mismatch for ${caseId}: call ${expectedStructured ? "probe_result_structured" : "probe_result_text"} instead of ${toolName}.`,
        },
      ],
      isError: true,
    };
  }
  const text = entry.payloadJson;
  const result = structured
    ? {
        content: [{ type: "text", text }],
        structuredContent: entry.payload,
      }
    : {
        content: [{ type: "text", text }],
      };
  const mcpResultBytes = Buffer.byteLength(JSON.stringify(result), "utf8");
  const structuredBytes = structured ? Buffer.byteLength(JSON.stringify(entry.payload), "utf8") : 0;
  logEvent({
    kind: "tool.sent",
    caseId,
    tool: toolName,
    structured,
    payloadBytes: entry.payloadBytes,
    payloadChars: entry.payloadChars,
    structuredBytes,
    mcpResultBytes,
  });
  return result;
}

function createServer() {
  const server = new McpServer({
    name: "incarnamind_note",
    version: "0.0.0-probe",
  });

  server.registerTool(
    "probe_result_text",
    {
      title: "Return probe payload (text only)",
      description: "Returns the requested probe case payload as MCP text content only.",
      inputSchema,
      annotations: READ_ONLY,
    },
    async ({ caseId }) => handleCase("probe_result_text", false, caseId),
  );

  server.registerTool(
    "probe_result_structured",
    {
      title: "Return probe payload (text + structuredContent)",
      description:
        "Returns the requested probe case payload as MCP text content plus structuredContent.",
      inputSchema,
      outputSchema,
      annotations: READ_ONLY,
    },
    async ({ caseId }) => handleCase("probe_result_structured", true, caseId),
  );

  return server;
}

const inner = new StdioServerTransport();
const pendingListIds = new Set();

const transport = {
  start: () => inner.start(),
  close: () => inner.close(),
  async send(message, options) {
    await inner.send(message, options);
    if (
      message &&
      typeof message === "object" &&
      message.id !== undefined &&
      pendingListIds.has(String(message.id))
    ) {
      pendingListIds.delete(String(message.id));
      logEvent({ kind: "tools.listed" });
    }
  },
  get onclose() {
    return inner.onclose;
  },
  set onclose(fn) {
    inner.onclose = fn;
  },
  get onerror() {
    return inner.onerror;
  },
  set onerror(fn) {
    inner.onerror = fn;
  },
  get onmessage() {
    return inner.onmessage;
  },
  set onmessage(fn) {
    inner.onmessage = fn
      ? (message, extra) => {
          if (
            message &&
            typeof message === "object" &&
            message.method === "tools/list" &&
            message.id !== undefined
          ) {
            pendingListIds.add(String(message.id));
          }
          fn(message, extra);
        }
      : undefined;
  },
};

logEvent({ kind: "mcp.started" });
await serveStdio(createServer, { transport });
