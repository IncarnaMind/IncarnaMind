/**
 * Main-process runners (Claude Code, Codex, and ACP clients such as OpenCode/Qwen/Kimi) keep full
 * 12,000+ character replies in English and Chinese instead of silently slicing at 4,000 chars,
 * while still stopping cleanly on OutputTooLargeError when a stream exceeds maxBytes.
 */
import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiProgress } from "../../src/core/adapters";
import {
  type AcpConversationRun,
  type AcpProgram,
  runAcpConversation,
} from "../../src/main/acpAdapter";
import { OutputTooLargeError } from "../../src/main/agentCommand";
import { runCodexConversation } from "../../src/main/codexConversation";
import {
  actionOfOpenCodeTool,
  allowOnceOfOpenCode,
  directOurOpenCodeTool,
  isDirectOurOpenCodeServer,
  isOnlyOurOpenCodeServer,
  mergeOpenCodeToolCall,
  questionOfOpenCode,
  refusalOfOpenCode,
} from "../../src/main/opencodeAsks";
import { createOwnAi } from "../../src/main/ownAi";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ PATH: "", HOME: "" }));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({
    spawn: launch,
    environment: async () => ({ ...shell }),
  }),
}));

afterEach(() => launch.mockReset());

const EN_LONG = `${"Harborview coastal depot recorded 19 cold-room excursions and 21.4% higher electricity costs. ".repeat(140)}FINAL-ENGLISH-SENTENCE-COMPLETE.`;
const ZH_LONG = `${"青湾保税冷库累计发生二十七次温控偏差，非计划压缩机停机时间达二百一十四小时，电费同比上升百分之二十八点七。".repeat(250)}最终中文完整结尾句。`;

expect(EN_LONG.length).toBeGreaterThan(12_000);
expect(ZH_LONG.length).toBeGreaterThan(12_000);

function spawnScript(scriptPath: string) {
  return async (
    _command: string,
    _args: readonly string[],
    options: { cwd?: string; env?: Record<string, string | undefined> },
  ) => {
    const child = spawnNode(process.execPath, [scriptPath], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      detached: process.platform !== "win32",
      stdio: "pipe",
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    return child;
  };
}

describe("no silent 4,000-character reply truncation across own-AI runners", () => {
  it("Claude Code keeps full 12,000+ char English and Chinese replies across stream deltas and final result", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "own-ai-long-cc-")));
    try {
      const bin = join(dir, "claude");
      await writeFile(bin, "#!/bin/sh\nexit 0\n");
      await chmod(bin, 0o755);
      shell.PATH = dir;
      shell.HOME = dir;

      for (const reply of [EN_LONG, ZH_LONG]) {
        const script = join(dir, `cc-${reply === EN_LONG ? "en" : "zh"}.mjs`);
        const mid = Math.floor(reply.length / 2);
        await writeFile(
          script,
          `
import { createInterface } from "node:readline";
const reply = ${JSON.stringify(reply)};
const mid = ${mid};
const emit = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
if (process.argv.includes("--version")) {
  process.stdout.write("2.1.332 (Claude Code)\\n");
  process.exit(0);
}
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    emit({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: msg.request_id,
        response: {
          effective: { disableAllHooks: true },
          sources: [],
          hooks_applied: true,
          hook_on_failure_supported: true,
        },
      },
    });
  } else if (msg.type === "user") {
    emit({ type: "system", subtype: "init", model: "claude-sonnet-5-5", tools: [] });
    emit({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply.slice(0, mid) } } });
    emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply.slice(mid) } } });
    emit({ type: "assistant", message: { content: [{ type: "text", text: reply }] } });
    emit({ type: "result", subtype: "success", is_error: false, result: reply });
    rl.close();
  }
});
`,
        );

        launch.mockImplementation(
          async (
            _cmd: string,
            args: readonly string[],
            options: { cwd?: string; env?: Record<string, string | undefined> },
          ) => {
            const child = spawnNode(process.execPath, [script, ...args], {
              cwd: options.cwd,
              env: { ...process.env, ...options.env },
              detached: process.platform !== "win32",
              stdio: "pipe",
            });
            await new Promise<void>((resolve, reject) => {
              child.once("spawn", resolve);
              child.once("error", reject);
            });
            return child;
          },
        );

        const steps: OwnAiProgress[] = [];
        const runner = createOwnAi({ command: bin, conversations: join(dir, "convs") });
        const end = await runner.run({
          client: "claude-code",
          server: { command: "node", args: ["server.js"], env: {} },
          tools: "all",
          instructions: "Answer.",
          prompt: "Compare.",
          conversation: {
            key: `k-${reply === EN_LONG ? "en" : "zh"}`,
            sessionId: "11111111-1111-4111-8111-111111111111",
            resume: false,
          },
          own: { ask: async () => "deny" },
          progress: (step) => steps.push(step),
          signal: new AbortController().signal,
        });

        expect(end).toEqual({ kind: "finished", reply });
        const said = steps.filter((s) => s.kind === "said").map((s) => s.text);
        expect(said.at(-1)).toBe(reply);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("Codex keeps full 12,000+ char English and Chinese replies across deltas and item completion", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "own-ai-long-codex-")));
    try {
      for (const reply of [EN_LONG, ZH_LONG]) {
        const script = join(dir, `codex-${reply === EN_LONG ? "en" : "zh"}.mjs`);
        const mid = Math.floor(reply.length / 2);
        await writeFile(
          script,
          `
import { createInterface } from "node:readline";
const reply = ${JSON.stringify(reply)};
const mid = ${mid};
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { userAgent: "codex/0.170.0" } });
  } else if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "th-1" } } });
  } else if (msg.method === "thread/memoryMode/set") {
    send({ id: msg.id, result: {} });
  } else if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-1" } } });
    send({ method: "turn/started", params: { threadId: "th-1", turn: { id: "turn-1" } } });
    send({ method: "item/started", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "" } } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m1", delta: reply.slice(0, mid) } });
    send({ method: "item/agentMessage/delta", params: { threadId: "th-1", turnId: "turn-1", itemId: "m1", delta: reply.slice(mid) } });
    send({ method: "item/completed", params: { threadId: "th-1", turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: reply } } });
    send({ method: "turn/completed", params: { threadId: "th-1", turn: { id: "turn-1", status: "completed", error: null, items: [] } } });
  }
});
`,
        );

        launch.mockImplementation(spawnScript(script));
        const steps: OwnAiProgress[] = [];
        const end = await runCodexConversation({
          path: join(dir, "codex"),
          cwd: dir,
          server: { command: "node", args: ["server.js"], env: {} },
          tools: "all",
          instructions: "Answer.",
          prompt: "Compare.",
          thread: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          progress: (step) => steps.push(step),
          signal: new AbortController().signal,
          maxBytes: 2 * 1024 * 1024,
          stallMs: 10_000,
        });

        expect(end).toEqual({ kind: "finished", reply });
        const said = steps.filter((s) => s.kind === "said").map((s) => s.text);
        expect(said.at(-1)).toBe(reply);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("ACP adapter keeps full 12,000+ char English and Chinese replies and stops cleanly when maxBytes is exceeded", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "own-ai-long-acp-")));
    const program: AcpProgram<AcpConversationRun> = {
      agent: "Generic ACP",
      serverName: "incarnamind_note",
      asks: {
        mergeToolCall: mergeOpenCodeToolCall,
        directOurTool: directOurOpenCodeTool,
        isDirectOurServer: isDirectOurOpenCodeServer,
        isOnlyOurServer: isOnlyOurOpenCodeServer,
        actionOfTool: actionOfOpenCodeTool,
        allowOnce: allowOnceOfOpenCode,
        refusal: refusalOfOpenCode,
        question: questionOfOpenCode,
      },
      async prepareRun(run) {
        return {
          kind: "ready",
          args: ["acp"],
          env: {},
          mcpServers: [
            {
              name: "incarnamind_note",
              command: run.server.command,
              args: [...run.server.args],
              env: [],
            },
          ],
          instructions: { kind: "delivered" },
        };
      },
    };

    try {
      for (const reply of [EN_LONG, ZH_LONG]) {
        const script = join(dir, `acp-${reply === EN_LONG ? "en" : "zh"}.mjs`);
        const mid = Math.floor(reply.length / 2);
        await writeFile(
          script,
          `
import { createInterface } from "node:readline";
const reply = ${JSON.stringify(reply)};
const mid = ${mid};
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === "session/new") {
    send({ id: msg.id, result: { sessionId: "s-1" } });
  } else if (msg.method === "session/prompt") {
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply.slice(0, mid) } } } });
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply.slice(mid) } } } });
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
        );

        launch.mockImplementation(spawnScript(script));
        const steps: OwnAiProgress[] = [];
        const end = await runAcpConversation(program, {
          path: "generic-acp",
          cwd: dir,
          server: { command: "node", args: ["server.js"], env: {} },
          instructions: "Answer.",
          prompt: "Compare.",
          session: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          progress: (step) => steps.push(step),
          signal: new AbortController().signal,
          maxBytes: 2 * 1024 * 1024,
          stallMs: 10_000,
        });

        expect(end).toEqual({ kind: "finished", reply });
        const said = steps.filter((s) => s.kind === "said").map((s) => s.text);
        expect(said.at(-1)).toBe(reply);
      }

      // Exceeding maxBytes throws OutputTooLargeError instead of silently cutting mid-word
      const enScript = join(dir, "acp-en.mjs");
      launch.mockImplementation(spawnScript(enScript));
      await expect(
        runAcpConversation(program, {
          path: "generic-acp",
          cwd: dir,
          server: { command: "node", args: ["server.js"], env: {} },
          instructions: "Answer.",
          prompt: "Compare.",
          session: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          signal: new AbortController().signal,
          maxBytes: 8_000,
          stallMs: 10_000,
        }),
      ).rejects.toBeInstanceOf(OutputTooLargeError);

      // Whitespace after a tool_call_update must not erase the last substantive reply (EN and ZH).
      const tableCases = [
        {
          label: "en",
          table: [
            "| Row | Facility | Cost |",
            "| --- | --- | --- |",
            ...Array.from(
              { length: 180 },
              (_, idx) => `| ${idx + 1} | Harborview ${idx + 1} | +21.4% |`,
            ),
          ].join("\n"),
        },
        {
          label: "zh",
          table: [
            "| 序号 | 冷库 | 变化 |",
            "| --- | --- | --- |",
            ...Array.from(
              { length: 180 },
              (_, idx) => `| ${idx + 1} | 青湾保税冷库${idx + 1} | +28.7% |`,
            ),
          ].join("\n"),
        },
      ];
      for (const { label, table } of tableCases) {
        const script = join(dir, `acp-ws-after-tool-${label}.mjs`);
        await writeFile(
          script,
          `
import { createInterface } from "node:readline";
const table = ${JSON.stringify(table)};
const mid = Math.floor(table.length / 2);
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === "session/new") {
    send({ id: msg.id, result: { sessionId: "s-1" } });
  } else if (msg.method === "session/prompt") {
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: table.slice(0, mid) } } } });
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: table.slice(mid) } } } });
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "incarnamind_note_read_passages", status: "in_progress" } } });
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } } });
    send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\\n" } } } });
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
        );
        launch.mockImplementation(spawnScript(script));
        const steps: OwnAiProgress[] = [];
        const end = await runAcpConversation(program, {
          path: "generic-acp",
          cwd: dir,
          server: { command: "node", args: ["server.js"], env: {} },
          instructions: "Answer.",
          prompt: "Compare.",
          session: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          progress: (step) => steps.push(step),
          signal: new AbortController().signal,
          maxBytes: 2 * 1024 * 1024,
          stallMs: 10_000,
        });
        expect(end).toEqual({ kind: "finished", reply: table });
        const said = steps.filter((s) => s.kind === "said").map((s) => s.text);
        expect(said.at(-1)).toBe(table);
      }

      // A long whitespace-only stream is charged to maxBytes immediately as it is buffered.
      const wsScript = join(dir, "acp-whitespace-overflow.mjs");
      await writeFile(
        wsScript,
        `
import { createInterface } from "node:readline";
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === "session/new") {
    send({ id: msg.id, result: { sessionId: "s-1" } });
  } else if (msg.method === "session/prompt") {
    const chunk = " ".repeat(2048);
    for (let i = 0; i < 10; i++) {
      send({ method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } } } });
    }
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
      );
      launch.mockImplementation(spawnScript(wsScript));
      await expect(
        runAcpConversation(program, {
          path: "generic-acp",
          cwd: dir,
          server: { command: "node", args: ["server.js"], env: {} },
          instructions: "Answer.",
          prompt: "Compare.",
          session: null,
          kept: async () => {},
          own: { ask: async () => "deny" },
          signal: new AbortController().signal,
          maxBytes: 8_000,
          stallMs: 10_000,
        }),
      ).rejects.toBeInstanceOf(OutputTooLargeError);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
