/**
 * Pins the fixed request size we send in a Note's conversation for every supported program
 * (Claude Code, Codex, OpenCode, Antigravity) so the fixed part can only shrink on purpose
 * (#4213, #4043).
 */

import { Duplex } from "node:stream";
import { describe, expect, it } from "vitest";
import type { AgentAccess } from "../../src/core/agents/access";
import { formatAcpFirstPrompt } from "../../src/core/agents/acpFirstPrompt";
import { conversationToolsFor } from "../../src/core/agents/askedChecks";
import { conversationFilesInstructionsOf } from "../../src/core/agents/conversationFilesPrompt";
import { serveConnection } from "../../src/core/agents/mcp";
import { instructionsOf } from "../../src/core/agents/noteRequestPrompt";
import { estimateTokens } from "../../src/core/answers/context";
import { LANGUAGE_NAMES } from "../../src/core/language";
import { TOOL_OUTPUT_TOKENS } from "../../src/main/codex";

type MeasuredProgram = "claude-code" | "codex" | "opencode" | "antigravity";

const PROGRAMS: readonly MeasuredProgram[] = ["claude-code", "codex", "opencode", "antigravity"];

// Mirrors `SCRIPT_OUTPUT` appended to Codex `developerInstructions` in src/main/codexConversation.ts.
const CODEX_SCRIPT_OUTPUT = `Codex gives you at most 10,000 tokens of what one \`exec\` script prints and cuts the middle out of the rest, and a Tool result a script stores or picks lines from without printing never reaches you. When a script prints IncarnaMind's skill or what its Tools return, such as Documents read with \`read_passages\`, start it with \`// @exec: {"max_output_tokens": ${TOOL_OUTPUT_TOKENS}}\` and print every result whole: every part of every Document you read, before you write. If a script yields and you call \`wait\`, pass \`max_tokens: ${TOOL_OUTPUT_TOKENS}\` as well.`;

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

interface ListedTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

async function inspectNoteMcp(
  clientId: MeasuredProgram,
  conversationFiles: boolean,
): Promise<{ serverInstructions: string; tools: ListedTool[] }> {
  const allowedTools = conversationToolsFor(clientId, { conversationFiles });
  const fakeAccess = {
    allowedTools,
    ...(conversationFiles && { conversationFiles: true as const }),
  } as unknown as AgentAccess;

  let buf = "";
  const listeners = new Set<(line: string) => void>();
  const socket = new Duplex({
    read() {},
    write(chunk, _enc, cb) {
      buf += chunk.toString("utf8");
      while (true) {
        const nl = buf.indexOf("\n");
        if (nl === -1) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) for (const fn of listeners) fn(line);
      }
      cb();
    },
  });
  const send = (obj: unknown) => socket.push(`${JSON.stringify(obj)}\n`);

  let closeConn: (() => Promise<void>) | undefined;
  serveConnection(socket, {
    open: async () => ({ pairingId: "p1", access: fakeAccess }),
    modelReady: async () => true,
    version: "0.1.0-alpha.9",
    paired: (_pid, conn) => {
      closeConn = () => conn.close();
    },
    reportError: (error) => {
      throw error;
    },
  });

  const pending = new Map<number, (result: unknown) => void>();
  listeners.add((line) => {
    const msg = JSON.parse(line) as { id?: number; result?: unknown };
    if (typeof msg.id === "number") {
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg.result);
      }
    }
  });

  send({ incarnamind: 1, token: "pin-token" });
  let nextId = 1;
  const rpc = (method: string, params: unknown) =>
    new Promise<unknown>((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      send({ jsonrpc: "2.0", id, method, params });
    });

  const init = (await rpc("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: clientId, version: "1.0.0" },
  })) as { instructions?: string };
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const listed = (await rpc("tools/list", {})) as { tools: ListedTool[] };
  await closeConn?.();
  return { serverInstructions: init.instructions ?? "", tools: listed.tools };
}

function instructionsForProgram(clientId: MeasuredProgram, conversationFiles: boolean): string {
  const base = conversationFiles
    ? conversationFilesInstructionsOf(LANGUAGE_NAMES.en)
    : instructionsOf(LANGUAGE_NAMES.en);
  if (clientId === "codex") return `${base}\n\n${CODEX_SCRIPT_OUTPUT}`;
  if (clientId === "antigravity") return formatAcpFirstPrompt(base, "");
  return base;
}

describe("fixed request size in a Note's conversation (#4213, #4043)", () => {
  // protects=every program's fixed Note-conversation payload (instructions + MCP server instructions + Tool JSON) stays at or below its pinned byte and token ceiling so it can only shrink on purpose; fails_when=new instructions, Tool descriptions, or schema bloat grow the fixed request
  it("pins fixed bytes and estimated tokens per program in conversation-files mode", async () => {
    const ceilings: Record<MeasuredProgram, { maxBytes: number; maxTokens: number }> = {
      "claude-code": { maxBytes: 14_129, maxTokens: 3_531 },
      codex: { maxBytes: 14_658, maxTokens: 3_664 },
      opencode: { maxBytes: 14_129, maxTokens: 3_531 },
      antigravity: { maxBytes: 13_783, maxTokens: 3_445 },
    };

    for (const program of PROGRAMS) {
      const { serverInstructions, tools } = await inspectNoteMcp(program, true);
      const instr = instructionsForProgram(program, true);
      const toolsBytes = tools.reduce((sum, tool) => sum + utf8Bytes(JSON.stringify(tool)), 0);
      const totalBytes = utf8Bytes(instr) + utf8Bytes(serverInstructions) + toolsBytes;
      const totalTokens =
        estimateTokens(instr) +
        estimateTokens(serverInstructions) +
        estimateTokens(JSON.stringify(tools));

      expect(totalBytes, `${program} bytes`).toBeLessThanOrEqual(ceilings[program].maxBytes);
      expect(totalTokens, `${program} tokens`).toBeLessThanOrEqual(ceilings[program].maxTokens);
      expect(utf8Bytes(serverInstructions), `${program} instructions.md`).toBeLessThanOrEqual(275);

      for (const tool of tools) {
        const schemaText = JSON.stringify(tool.inputSchema ?? {});
        expect(schemaText, `${tool.name} $schema`).not.toContain('"$schema"');
        expect(schemaText, `${tool.name} MAX_SAFE_INTEGER`).not.toContain("9007199254740991");
        expect(tool.outputSchema, `${tool.name} outputSchema`).toEqual({ type: "object" });
      }
    }
  });

  // protects=non-files Note conversations also stay at or below their pinned fixed byte and token ceilings per program, with Antigravity's instructions.md short enough for first-call reads; fails_when=non-files Note conversations regress in size or reintroduce outputSchema/SERVER_INSTRUCTIONS bloat
  it("pins fixed bytes and estimated tokens per program when conversation-files mode is off", async () => {
    const ceilings: Record<MeasuredProgram, { maxBytes: number; maxTokens: number }> = {
      "claude-code": { maxBytes: 22_426, maxTokens: 5_586 },
      codex: { maxBytes: 22_955, maxTokens: 5_718 },
      opencode: { maxBytes: 22_426, maxTokens: 5_586 },
      antigravity: { maxBytes: 22_063, maxTokens: 5_495 },
    };

    for (const program of PROGRAMS) {
      const { serverInstructions, tools } = await inspectNoteMcp(program, false);
      const instr = instructionsForProgram(program, false);
      const toolsBytes = tools.reduce((sum, tool) => sum + utf8Bytes(JSON.stringify(tool)), 0);
      const totalBytes = utf8Bytes(instr) + utf8Bytes(serverInstructions) + toolsBytes;
      const totalTokens =
        estimateTokens(instr) +
        estimateTokens(serverInstructions) +
        estimateTokens(JSON.stringify(tools));

      expect(totalBytes, `${program} bytes (files off)`).toBeLessThanOrEqual(
        ceilings[program].maxBytes,
      );
      expect(totalTokens, `${program} tokens (files off)`).toBeLessThanOrEqual(
        ceilings[program].maxTokens,
      );
      expect(
        utf8Bytes(serverInstructions),
        `${program} instructions.md (files off)`,
      ).toBeLessThanOrEqual(375);

      for (const tool of tools) {
        const schemaText = JSON.stringify(tool.inputSchema ?? {});
        expect(schemaText, `${tool.name} $schema`).not.toContain('"$schema"');
        expect(schemaText, `${tool.name} MAX_SAFE_INTEGER`).not.toContain("9007199254740991");
        expect(tool.outputSchema, `${tool.name} outputSchema`).toEqual({ type: "object" });
      }
    }
  });

  // protects=Antigravity's mcp folder files (instructions.md + per-tool JSON) stay strictly within their pinned size ceiling; fails_when=Antigravity mcp files grow back
  it("pins Antigravity mcp folder files (instructions.md and per-tool JSON)", async () => {
    const { serverInstructions, tools } = await inspectNoteMcp("antigravity", true);
    const instructionsMdBytes = utf8Bytes(serverInstructions);
    const toolFilesBytes = tools.reduce((sum, tool) => sum + utf8Bytes(JSON.stringify(tool)), 0);

    expect(tools).toHaveLength(15);
    expect(instructionsMdBytes).toBeLessThanOrEqual(275);
    expect(toolFilesBytes).toBeLessThanOrEqual(12_761);
    expect(instructionsMdBytes + toolFilesBytes).toBeLessThanOrEqual(13_036);
  });
});
