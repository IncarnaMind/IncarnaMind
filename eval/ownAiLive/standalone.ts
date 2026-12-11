import crossSpawn from "cross-spawn";
import type { LiveShapeCase, PromptLang } from "./fixtures";
import { loadStandardCases } from "./shapeRegistry";
import type { AskRecord, RunRow } from "./table";

const CANCEL_GRACE_MS = 5_000;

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

function pickAllowOnceOption(options: unknown): { optionId: string; label: string } | null {
  if (Array.isArray(options)) {
    for (const item of options) {
      if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        if (record.kind === "allow_once" && typeof record.optionId === "string") {
          return { optionId: record.optionId, label: "allow_once" };
        }
      }
    }
  }
  return null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function waitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<
  { status: "resolved"; value: T } | { status: "rejected"; error: unknown } | { status: "timeout" }
> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ status: "resolved" as const, value }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      ),
      new Promise<{ status: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ status: "timeout" }), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

class StandaloneAcpClient {
  private readonly child;
  private nextId = 1;
  private closedReason: string | null = null;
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
    this.child = crossSpawn(command, [...args], {
      cwd,
      env: { ...process.env, INCARNAMIND_LIVE_TAP_MODE: "standalone" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.on("error", (error) => {
      this.failAll(`Standalone ACP spawn failed: ${error.message}`);
    });
    this.child.stdin.on("error", (error) => {
      this.failAll(`Standalone ACP stdin error: ${error.message}`);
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
      this.failAll(reason);
    });
  }

  private failAll(reason: string): void {
    this.closedReason ??= reason;
    for (const entry of this.pending.values()) entry.reject(new Error(this.closedReason));
    this.pending.clear();
  }

  private write(msg: unknown): boolean {
    if (this.closedReason || this.child.stdin.destroyed || this.child.stdin.writableEnded) {
      this.failAll(this.closedReason ?? "Standalone ACP stdin is closed");
      return false;
    }
    this.child.stdin.write(`${JSON.stringify(msg)}\n`, (error) => {
      if (error) this.failAll(`Standalone ACP stdin write failed: ${error.message}`);
    });
    return true;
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
      if (chosen) {
        this.activeTurn?.asks.push({ title, answer: chosen.label });
        this.write({
          jsonrpc: "2.0",
          id: parsed.id,
          result: { outcome: { outcome: "selected", optionId: chosen.optionId } },
        });
      } else {
        this.activeTurn?.asks.push({ title, answer: "cancelled" });
        this.write({
          jsonrpc: "2.0",
          id: parsed.id,
          result: { outcome: { outcome: "cancelled" } },
        });
      }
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

  private sendRequest(
    method: string,
    params: Record<string, unknown>,
  ): { key: string; promise: Promise<Record<string, unknown>> } {
    const id = this.nextId++;
    const key = String(id);
    if (this.closedReason) {
      return { key, promise: Promise.reject(new Error(this.closedReason)) };
    }
    const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(key, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
    return { key, promise };
  }

  async request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const { key, promise } = this.sendRequest(method, params);
    const outcome = await waitWithTimeout(promise, timeoutMs);
    if (outcome.status === "resolved") return outcome.value;
    if (outcome.status === "rejected") throw outcome.error;
    this.pending.delete(key);
    throw new Error(`Timed out after ${(timeoutMs / 1000).toFixed(0)} s waiting for ${method}`);
  }

  async runPrompt(
    sessionId: string,
    testCase: LiveShapeCase,
    timeoutMs: number,
  ): Promise<{ row: RunRow; settled: boolean }> {
    const startedAt = Date.now();
    this.activeTurn = {
      startedAt,
      firstWordsSec: null,
      reply: "",
      toolCalls: 0,
      asks: [],
    };
    const errors: string[] = [];
    let settled = true;
    const { key, promise } = this.sendRequest("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: testCase.standalonePrompt }],
    });
    const outcome = await waitWithTimeout(promise, timeoutMs);
    const turn = this.activeTurn;
    this.activeTurn = null;
    const totalSec = (Date.now() - startedAt) / 1000;

    if (outcome.status === "rejected") {
      errors.push(outcome.error instanceof Error ? outcome.error.message : String(outcome.error));
    } else if (outcome.status === "timeout") {
      errors.push(`Timed out after ${(timeoutMs / 1000).toFixed(0)} s waiting for session/prompt`);
      if (this.write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })) {
        const cancelled = await waitWithTimeout(promise, CANCEL_GRACE_MS);
        if (cancelled.status === "timeout") {
          this.pending.delete(key);
          settled = false;
        }
      } else {
        this.pending.delete(key);
        settled = false;
      }
    }

    return {
      settled,
      row: {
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
      },
    };
  }

  close(): void {
    this.child.kill();
  }
}

export async function runStandaloneSequence(options: StandaloneOptions): Promise<RunRow[]> {
  const rows: RunRow[] = [];
  const langs: PromptLang[] = ["en", "zh"];

  const standardCases = await loadStandardCases();
  for (const lang of langs) {
    const cases = standardCases.filter((c) => c.lang === lang);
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
        const { row, settled } = await client.runPrompt(sessionId, testCase, options.timeoutMs);
        rows.push(row);
        if (!settled) {
          throw new Error(
            `Timed-out prompt did not settle within ${(CANCEL_GRACE_MS / 1000).toFixed(0)} s after session/cancel`,
          );
        }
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
