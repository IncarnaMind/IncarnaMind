import { spawn } from "node:child_process";
import { LIVE_CASES, type LiveShapeCase, type PromptLang } from "./fixtures";
import type { AskRecord, RunRow } from "./table";

interface StandaloneOptions {
  /** Executable wire-tap shim command for the program. */
  tapCommand: string;
  /** Arguments passed to the program (e.g. `["acp"]` or custom ACP args). */
  acpArgs: readonly string[];
  /** Working directory containing the two Northwind test `.md` Documents. */
  docsDir: string;
  /** Per-prompt timeout in milliseconds. */
  timeoutMs: number;
}

interface AcpJsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

function pickAllowOnceOption(options: unknown): { optionId: string; label: string } {
  if (Array.isArray(options)) {
    for (const item of options) {
      if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        if (record.kind === "allow_once" && typeof record.optionId === "string") {
          return { optionId: record.optionId, label: "allow_once" };
        }
      }
    }
    for (const item of options) {
      if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        if (typeof record.optionId === "string") {
          return {
            optionId: record.optionId,
            label: typeof record.kind === "string" ? record.kind : record.optionId,
          };
        }
      }
    }
  }
  return { optionId: "allow-once", label: "allow_once" };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

class StandaloneAcpClient {
  private readonly child;
  private nextId = 1;
  private readonly pending = new Map<
    string,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (error: Error) => void;
    }
  >();
  private readonly stderrChunks: string[] = [];
  private activeTurn: {
    startedAt: number;
    firstWordsSec: number | null;
    reply: string;
    toolCalls: number;
    asks: AskRecord[];
  } | null = null;

  constructor(command: string, args: readonly string[], cwd: string) {
    this.child = spawn(command, [...args], {
      cwd,
      env: { ...process.env, INCARNAMIND_LIVE_TAP_MODE: "standalone" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffer = "";
    this.child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.startsWith("{")) this.onLine(line);
        nl = buffer.indexOf("\n");
      }
    });
    this.child.stderr.on("data", (chunk: Buffer) => {
      if (this.stderrChunks.length < 20) this.stderrChunks.push(chunk.toString("utf8"));
    });
    this.child.on("close", (code, signal) => {
      const detail = this.stderrChunks.join("").trim().slice(0, 300);
      const reason = `Standalone ACP exited (code=${code ?? "null"}, signal=${signal ?? "none"})${detail ? `: ${detail}` : ""}`;
      for (const entry of this.pending.values()) entry.reject(new Error(reason));
      this.pending.clear();
    });
  }

  private write(msg: unknown): void {
    if (!this.child.stdin.destroyed) {
      this.child.stdin.write(`${JSON.stringify(msg)}\n`);
    }
  }

  private onLine(line: string): void {
    let parsed: AcpJsonRpcMessage;
    try {
      parsed = JSON.parse(line) as AcpJsonRpcMessage;
    } catch {
      return;
    }

    if (parsed.method === "session/request_permission" && parsed.id !== undefined) {
      const params = asObject(parsed.params);
      const toolCall = asObject(params?.toolCall);
      const title = typeof toolCall?.title === "string" ? toolCall.title : "permission";
      const chosen = pickAllowOnceOption(params?.options);
      this.activeTurn?.asks.push({ title, answer: chosen.label });
      this.write({
        jsonrpc: "2.0",
        id: parsed.id,
        result: { outcome: { outcome: "selected", optionId: chosen.optionId } },
      });
      return;
    }

    if (parsed.method === "session/update") {
      const params = asObject(parsed.params);
      const update = asObject(params?.update);
      const kind = typeof update?.sessionUpdate === "string" ? update.sessionUpdate : "";
      if (!this.activeTurn) return;
      if (kind === "agent_message_chunk") {
        const content = asObject(update?.content);
        const piece = typeof content?.text === "string" ? content.text : "";
        if (piece) {
          if (this.activeTurn.firstWordsSec === null && piece.trim().length > 0) {
            this.activeTurn.firstWordsSec = (Date.now() - this.activeTurn.startedAt) / 1000;
          }
          this.activeTurn.reply += piece;
        }
      } else if (kind === "tool_call") {
        this.activeTurn.toolCalls += 1;
      }
      return;
    }

    if (parsed.id !== undefined && parsed.id !== null) {
      const key = String(parsed.id);
      const entry = this.pending.get(key);
      if (!entry) return;
      this.pending.delete(key);
      if (parsed.error) {
        entry.reject(new Error(parsed.error.message ?? JSON.stringify(parsed.error)));
      } else {
        entry.resolve(parsed.result ?? {});
      }
    }
  }

  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const key = String(id);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(
          new Error(`Timed out after ${(timeoutMs / 1000).toFixed(0)} s waiting for ${method}`),
        );
      }, timeoutMs);
      this.pending.set(key, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  async runPrompt(sessionId: string, testCase: LiveShapeCase, timeoutMs: number): Promise<RunRow> {
    const startedAt = Date.now();
    this.activeTurn = {
      startedAt,
      firstWordsSec: null,
      reply: "",
      toolCalls: 0,
      asks: [],
    };
    const errors: string[] = [];
    try {
      await this.request(
        "session/prompt",
        {
          sessionId,
          prompt: [{ type: "text", text: testCase.standalonePrompt }],
        },
        timeoutMs,
      );
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    const turn = this.activeTurn;
    this.activeTurn = null;
    const totalSec = (Date.now() - startedAt) / 1000;
    return {
      mode: "standalone",
      lang: testCase.lang,
      shape: testCase.shape,
      label: testCase.label,
      firstWordsSec: turn.firstWordsSec,
      totalSec,
      requests: turn.toolCalls > 0 ? `1 prompt / ${turn.toolCalls} tools` : "1 prompt",
      noteSummary: "—",
      checkCounts: null,
      asks: turn.asks,
      errors,
      replyPreview: turn.reply.trim().slice(0, 200),
    };
  }

  close(): void {
    this.child.kill();
  }
}

export async function runStandaloneSequence(options: StandaloneOptions): Promise<RunRow[]> {
  const rows: RunRow[] = [];
  const langs: PromptLang[] = ["en", "zh"];

  for (const lang of langs) {
    const cases = LIVE_CASES.filter((c) => c.lang === lang);
    const client = new StandaloneAcpClient(options.tapCommand, options.acpArgs, options.docsDir);
    try {
      await client.request(
        "initialize",
        {
          protocolVersion: 1,
          clientInfo: { name: "incarnamind-live-eval", version: "1.0.0" },
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
        },
        Math.min(options.timeoutMs, 30_000),
      );
      const created = await client.request(
        "session/new",
        { cwd: options.docsDir, mcpServers: [] },
        Math.min(options.timeoutMs, 30_000),
      );
      const sessionId = typeof created.sessionId === "string" ? created.sessionId : "";
      if (!sessionId) throw new Error("session/new returned no sessionId");

      for (const testCase of cases) {
        rows.push(await client.runPrompt(sessionId, testCase, options.timeoutMs));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const testCase of cases) {
        if (
          rows.some((r) => r.mode === "standalone" && r.lang === lang && r.shape === testCase.shape)
        ) {
          continue;
        }
        rows.push({
          mode: "standalone",
          lang: testCase.lang,
          shape: testCase.shape,
          label: testCase.label,
          firstWordsSec: null,
          totalSec: 0,
          requests: "—",
          noteSummary: "—",
          checkCounts: null,
          asks: [],
          errors: [message],
          replyPreview: "",
        });
      }
    } finally {
      client.close();
    }
  }

  return rows;
}
