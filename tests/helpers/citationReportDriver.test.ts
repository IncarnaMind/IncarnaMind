import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const DRIVER_PATH = resolve(__dirname, "../../e2e/citationReportDriver.mjs");

const STUB_SERVER = `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.env.STUB_MODE || "throw";
const closedFile = process.env.STUB_CLOSED_FILE;

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
let marked = false;
const markClosed = () => {
  if (marked || !closedFile) return;
  marked = true;
  writeFileSync(closedFile, "closed\\n");
};

process.stdin.on("end", markClosed);
process.stdin.on("close", markClosed);

createInterface({ input: process.stdin }).on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "stub-mcp", version: "1.0.0" },
      },
    });
    return;
  }
  if (msg.method === "notifications/initialized") return;
  if (msg.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          { name: "read_mind", inputSchema: { type: "object", properties: {} } },
          { name: "create_mind", inputSchema: { type: "object", properties: {} } },
        ],
      },
    });
    return;
  }
  if (msg.method === "tools/call") {
    if (mode === "throw") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32603, message: "boom: read_mind failed" },
      });
      return;
    }
    const name = msg.params?.name;
    const structuredContent =
      name === "read_mind"
        ? { markdown: "Spring tides happen [cite:abc12345]." }
        : { mindId: "report-1" };
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        content: [{ type: "text", text: JSON.stringify(structuredContent) }],
        structuredContent,
      },
    });
  }
});
`;

async function waitForFile(path: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return true;
    await new Promise((done) => setTimeout(done, 25));
  }
  return existsSync(path);
}

async function runDriverTurn(
  workDir: string,
  mode: "throw" | "ok",
): Promise<{
  messages: Record<string, unknown>[];
  closedBeforeKill: boolean;
  timedOut: boolean;
}> {
  const stubPath = join(workDir, "stub-mcp.mjs");
  const closedFile = join(workDir, "closed.flag");
  const mcpConfigPath = join(workDir, "mcp.json");
  await writeFile(stubPath, STUB_SERVER);
  await writeFile(
    mcpConfigPath,
    JSON.stringify({
      mcpServers: {
        incarnamind: {
          command: process.execPath,
          args: [stubPath],
          env: { STUB_MODE: mode, STUB_CLOSED_FILE: closedFile },
        },
      },
    }),
  );

  const child = spawn(process.execPath, [DRIVER_PATH, "--mcp-config", mcpConfigPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const messages: Record<string, unknown>[] = [];
  let buffer = "";
  let timedOut = false;
  let closedBeforeKill = false;

  try {
    await new Promise<void>((resolveTurn) => {
      const timer = setTimeout(() => {
        timedOut = true;
        resolveTurn();
      }, 4_000);
      const finish = () => {
        clearTimeout(timer);
        resolveTurn();
      };
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const parsed = JSON.parse(line) as Record<string, unknown>;
          messages.push(parsed);
          if (parsed.type === "result") finish();
        }
      });
      child.on("exit", finish);
      child.stdin.write(
        `${JSON.stringify({
          type: "user",
          message: {
            content:
              "In their note (mindId: m1)\nthe User's request: Turn this note into a report.",
          },
        })}\n`,
      );
    });
    if (!timedOut) {
      closedBeforeKill = await waitForFile(closedFile, 2_000);
    }
  } finally {
    child.stdin.end();
    child.kill("SIGKILL");
  }

  return { messages, closedBeforeKill, timedOut };
}

describe("citationReportDriver", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("closes the MCP client and sends an error result when a Tool throws", async () => {
    const dir = await mkdtemp(join(tmpdir(), "citation-driver-test-"));
    tempDirs.push(dir);
    const { messages, closedBeforeKill, timedOut } = await runDriverTurn(dir, "throw");

    expect(timedOut).toBe(false);
    const result = messages.find((msg) => msg.type === "result");
    expect(result).toMatchObject({
      type: "result",
      subtype: "error",
      is_error: true,
    });
    expect(String(result?.result ?? "")).toContain("boom: read_mind failed");
    expect(closedBeforeKill).toBe(true);
  });

  it("closes the MCP client and sends a success result when Tools succeed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "citation-driver-test-"));
    tempDirs.push(dir);
    const { messages, closedBeforeKill, timedOut } = await runDriverTurn(dir, "ok");

    expect(timedOut).toBe(false);
    const result = messages.find((msg) => msg.type === "result");
    expect(result).toMatchObject({
      type: "result",
      subtype: "success",
      is_error: false,
    });
    expect(String(result?.result ?? "")).toContain("[cite:abc12345]");
    expect(closedBeforeKill).toBe(true);
  });
});
