/**
 * Measures (and regression-checks) an ACP host's tool-result size limit (#4339).
 *
 * Attaches a local stdio MCP server (`resultLimitProbeMcp.mjs`) to `agy acp` (or
 * `resultLimitProbeFake.mjs` under `--dry-run`) and runs a ladder of payload sizes across plain
 * English, number-heavy English, and Chinese, both text-only (`content`) and with `structuredContent`
 * (matching `src/core/agents/mcp.ts`). Reads both the raw ACP `tool_call_update` wire output and
 * the model's marker reply to determine whether each result stayed whole or was truncated.
 *
 * `--formats request` puts the payload in the request itself, as a stopped meeting's Write notes
 * request carries its preloaded Transcript (#4341), for Antigravity or (`--program claude-code`)
 * Claude Code, and reports whether the reply still sees its start, middle and end.
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { ANTIGRAVITY_RESULT_BYTES } from "../../src/core/agents/hostResultLimits";
import { sendClaudeCodeRequest } from "./claudeCodeRequest";
import {
  ALL_PROBE_FORMATS,
  ALL_PROBE_KINDS,
  buildProbeCases,
  classifyProbeVerdict,
  classifyRequestVerdict,
  DEFAULT_CHINESE_EXTRA_SIZES,
  DEFAULT_PROBE_SIZES,
  DEFAULT_REQUEST_KINDS,
  DEFAULT_REQUEST_SIZES,
  extractWireToolText,
  inspectWireOutput,
  type ProbeCase,
  type ProbeCaseResult,
  type ProbeContentKind,
  type ProbeFormat,
  type ProbeRunSummary,
  parseModelProbeReply,
  probePromptFor,
  renderProbeMarkdown,
  requestProbePromptFor,
  summarizeProbeResults,
} from "./resultLimitProbeCases";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const MCP_SERVER = join(HERE, "resultLimitProbeMcp.mjs");
const FAKE_ACP = join(HERE, "resultLimitProbeFake.mjs");

export type ProbeProgram = "antigravity" | "claude-code";

export interface ResultLimitProbeOptions {
  readonly home?: string;
  /** Claude Code takes only `request` cases. */
  readonly program?: ProbeProgram;
  readonly programBin?: string;
  /** Claude Code's `--model`; Antigravity uses the model its own settings choose. */
  readonly model?: string;
  readonly mode?: "measure" | "assert-bound";
  readonly maxBytes?: number;
  readonly sizes?: readonly number[];
  readonly chineseExtraSizes?: readonly number[];
  readonly kinds?: readonly ProbeContentKind[];
  readonly formats?: readonly ProbeFormat[];
  readonly timeoutSec?: number;
  readonly outDir?: string;
  readonly dryRun?: boolean;
  readonly dryRunCutLimit?: number;
  readonly dryRunCutUnit?: "bytes" | "chars";
  readonly dryRunCountStructured?: boolean;
  readonly dryRunKeep?: number;
  /** The stand-in's request limit in bytes, and what it does over it. */
  readonly dryRunRequestLimit?: number;
  readonly dryRunRequestOver?: "refuse" | "cut";
  readonly quiet?: boolean;
}

interface McpLogEvent {
  readonly kind?: string;
  readonly caseId?: string;
  readonly tool?: string;
  readonly structuredBytes?: number;
  readonly mcpResultBytes?: number;
}

interface ProbeAnswer {
  wireOutput: string;
  replyText: string;
  extraTools: string[];
}

interface PendingRequest {
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveTurnCapture {
  readonly sessionId: string;
  readonly probeCase: ProbeCase;
  readonly probeToolIds: Set<string>;
  readonly allToolNames: Map<string, string>;
  readonly extraTools: Set<string>;
  wireOutput: string;
  replyChunks: string[];
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

async function resolveBinary(name: string): Promise<string> {
  if (name.includes("/") || name.includes("\\")) {
    await access(name, fsConstants.X_OK);
    return name;
  }
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Try next PATH entry.
    }
  }
  throw new Error(`Program not found on PATH: ${name}`);
}

async function readMcpLog(logFile: string): Promise<McpLogEvent[]> {
  try {
    const raw = await readFile(logFile, "utf8");
    const events: McpLogEvent[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        events.push(JSON.parse(trimmed) as McpLogEvent);
      } catch {
        // Ignore partial line while writer flushes.
      }
    }
    return events;
  } catch {
    return [];
  }
}

async function waitForToolsListed(
  logFile: string,
  previousCount: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const events = await readMcpLog(logFile);
    const listedCount = events.filter((each) => each.kind === "tools.listed").length;
    if (listedCount > previousCount) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

function isProbeToolIdentity(obj: Record<string, unknown>): boolean {
  const fields = [
    asString(obj.name),
    asString(obj.title),
    asString(asObject(obj._meta).toolName),
  ].join(" ");
  return /probe_result_(?:text|structured)|incarnamind_note/i.test(fields);
}

function labelForTool(obj: Record<string, unknown>): string {
  return (
    asString(obj.name) ||
    asString(asObject(obj._meta).toolName) ||
    asString(obj.title) ||
    asString(obj.kind) ||
    "unknown"
  );
}

function modelNameFromSession(result: Record<string, unknown>): string | null {
  const models = asObject(result.models);
  const currentId = asString(models.currentModelId) || asString(result.modelId);
  const available = Array.isArray(models.availableModels) ? models.availableModels : [];
  for (const item of available) {
    const rec = asObject(item);
    if (asString(rec.modelId) === currentId || asString(rec.id) === currentId) {
      return asString(rec.name) || currentId || null;
    }
  }
  return currentId || null;
}

class AcpProbeClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private activeTurn: ActiveTurnCapture | null = null;
  private closed = false;
  public agentVersion: string | null = null;
  public modelName: string | null = null;

  constructor(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) {
    this.child = spawn(command, [...args], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdin.on("error", () => undefined);
    this.child.stderr.on("data", () => undefined);
    const rl = createInterface({ input: this.child.stdout });
    rl.on("line", (line) => this.handleLine(line));
    this.child.on("close", () => {
      this.closed = true;
      for (const req of this.pending.values()) {
        clearTimeout(req.timer);
        req.reject(new Error("ACP process exited before answering."));
      }
      this.pending.clear();
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private sendRaw(message: Record<string, unknown>): void {
    if (this.closed || this.child.stdin.destroyed) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error("ACP process is closed."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP ${method} timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  }

  async initialize(timeoutMs: number): Promise<void> {
    const result = await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "incarnamind-result-limit-probe", version: "1" },
      },
      timeoutMs,
    );
    const info = asObject(result.agentInfo);
    const version = asString(info.version);
    if (version) this.agentVersion = version;
  }

  setActiveTurn(capture: ActiveTurnCapture | null): void {
    this.activeTurn = capture;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      this.child.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    this.child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.child.kill("SIGKILL");
        } catch {
          // Ignore already-exited child.
        }
        resolve();
      }, 2_000);
      this.child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }
    const method = asString(frame.method);
    if (method === "" && typeof frame.id === "number") {
      const req = this.pending.get(frame.id);
      if (!req) return;
      this.pending.delete(frame.id);
      clearTimeout(req.timer);
      if (frame.error !== undefined) {
        const errObj = asObject(frame.error);
        req.reject(new Error(asString(errObj.message) || JSON.stringify(frame.error)));
      } else {
        req.resolve(asObject(frame.result));
      }
      return;
    }
    if (method === "session/request_permission") {
      this.handlePermissionRequest(frame);
      return;
    }
    if (method === "session/update") {
      this.handleSessionUpdate(asObject(frame.params));
    }
  }

  private handlePermissionRequest(frame: Record<string, unknown>): void {
    const id = frame.id;
    const params = asObject(frame.params);
    const tc = asObject(params.toolCall);
    const options = Array.isArray(params.options) ? params.options : [];
    const allowProbe = isProbeToolIdentity(tc);
    const chosen = allowProbe
      ? options.find((each) => asString(asObject(each).kind) === "allow_once")
      : options.find((each) => asString(asObject(each).kind) === "reject_once");
    if (!allowProbe && this.activeTurn) {
      this.activeTurn.extraTools.add(labelForTool(tc));
    }
    const optionId = asString(asObject(chosen).optionId);
    this.sendRaw({
      jsonrpc: "2.0",
      id,
      result: optionId
        ? { outcome: { outcome: "selected", optionId } }
        : { outcome: { outcome: "cancelled" } },
    });
  }

  private handleSessionUpdate(params: Record<string, unknown>): void {
    const capture = this.activeTurn;
    if (!capture) return;
    const sessionId = asString(params.sessionId);
    if (sessionId && sessionId !== capture.sessionId) return;
    const update = asObject(params.update);
    const kind = asString(update.sessionUpdate);
    if (kind === "agent_message_chunk") {
      const text = asString(asObject(update.content).text);
      if (text) capture.replyChunks.push(text);
      return;
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      const callId = asString(update.toolCallId);
      const isProbe = isProbeToolIdentity(update) || (callId && capture.probeToolIds.has(callId));
      if (callId) {
        const label = labelForTool(update);
        if (!capture.allToolNames.has(callId) && label !== "unknown") {
          capture.allToolNames.set(callId, label);
        }
        if (isProbe) {
          capture.probeToolIds.add(callId);
        } else if (kind === "tool_call") {
          capture.extraTools.add(label);
        }
      }
      if (isProbe) {
        const extracted = extractWireToolText(update);
        if (extracted.length >= capture.wireOutput.length && extracted.length > 0) {
          capture.wireOutput = extracted;
        }
      }
    }
  }
}

export async function runResultLimitProbe(
  options: ResultLimitProbeOptions = {},
): Promise<ProbeRunSummary> {
  const mode = options.mode ?? "measure";
  const dryRun = options.dryRun === true;
  const program = options.program ?? "antigravity";
  const formats: readonly ProbeFormat[] =
    options.formats ??
    (program === "claude-code"
      ? ["request"]
      : mode === "assert-bound"
        ? ["structured"]
        : ALL_PROBE_FORMATS);
  const requestsOnly = formats.every((format) => format === "request");
  if (program === "claude-code" && !requestsOnly) {
    throw new Error("--program claude-code measures requests only: use --formats request.");
  }
  const timeoutMs = (options.timeoutSec ?? (requestsOnly ? 300 : 60)) * 1000;
  const kinds = options.kinds ?? (requestsOnly ? DEFAULT_REQUEST_KINDS : ALL_PROBE_KINDS);
  const effectiveMaxBytes =
    mode === "assert-bound" ? (options.maxBytes ?? ANTIGRAVITY_RESULT_BYTES) : options.maxBytes;
  if (mode === "assert-bound" && options.sizes !== undefined) {
    if (options.sizes.length === 0 || !options.sizes.includes(effectiveMaxBytes ?? 0)) {
      throw new Error(
        `Conflicting assert-bound options: --sizes (${options.sizes.join(",")}) must include --max-bytes (${effectiveMaxBytes}).`,
      );
    }
  }
  const sizes =
    options.sizes ??
    (mode === "assert-bound"
      ? [effectiveMaxBytes ?? ANTIGRAVITY_RESULT_BYTES]
      : requestsOnly
        ? DEFAULT_REQUEST_SIZES
        : DEFAULT_PROBE_SIZES);
  const chineseExtraSizes =
    options.chineseExtraSizes ??
    (mode === "measure" && !requestsOnly ? DEFAULT_CHINESE_EXTRA_SIZES : []);

  const cases = buildProbeCases({ sizes, chineseExtraSizes, kinds, formats });
  if (cases.length === 0) {
    throw new Error("No probe cases configured; check --sizes, --kinds, and --formats.");
  }
  const workDir = await realpath(await mkdtemp(join(tmpdir(), "im-result-limit-")));
  const convDir = join(workDir, "conv");
  await mkdir(convDir, { recursive: true });
  const casesFile = join(workDir, "cases.json");
  const mcpLogFile = join(workDir, "mcp-events.jsonl");
  await writeFile(casesFile, JSON.stringify(cases), "utf8");

  const command = dryRun
    ? process.execPath
    : await resolveBinary(options.programBin ?? (program === "claude-code" ? "claude" : "agy"));
  const args = dryRun ? [FAKE_ACP] : ["acp", "--dangerously-skip-permissions"];
  const scratchDir = join(workDir, "scratch");
  await mkdir(scratchDir, { recursive: true });

  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  if (dryRun) {
    childEnv.HOME = workDir;
    if (process.platform === "win32") childEnv.USERPROFILE = workDir;
    if (options.dryRunCutLimit !== undefined) {
      childEnv.PROBE_FAKE_CUT_LIMIT = String(options.dryRunCutLimit);
    }
    if (options.dryRunCutUnit !== undefined) {
      childEnv.PROBE_FAKE_CUT_UNIT = options.dryRunCutUnit;
    }
    if (options.dryRunCountStructured !== undefined) {
      childEnv.PROBE_FAKE_COUNT_STRUCTURED = options.dryRunCountStructured ? "1" : "0";
    }
    if (options.dryRunKeep !== undefined) {
      childEnv.PROBE_FAKE_KEEP = String(options.dryRunKeep);
    }
    if (options.dryRunRequestLimit !== undefined) {
      childEnv.PROBE_FAKE_REQUEST_LIMIT = String(options.dryRunRequestLimit);
    }
    if (options.dryRunRequestOver !== undefined) {
      childEnv.PROBE_FAKE_REQUEST_OVER = options.dryRunRequestOver;
    }
  } else if (options.home) {
    // Passed only into the target program's environment; never read by this script.
    childEnv.HOME = options.home;
    if (process.platform === "win32") childEnv.USERPROFILE = options.home;
  }

  const clientRef: { current: AcpProbeClient | null } = { current: null };
  let agentVersion: string | null = null;
  let modelName: string | null = null;

  const closeClient = async (): Promise<void> => {
    const active = clientRef.current;
    clientRef.current = null;
    if (active) await active.close();
  };

  const ensureClient = async (): Promise<AcpProbeClient> => {
    if (clientRef.current && !clientRef.current.isClosed) return clientRef.current;
    await closeClient();
    const created = new AcpProbeClient(command, args, convDir, childEnv);
    clientRef.current = created;
    await created.initialize(Math.min(timeoutMs, 30_000));
    if (created.agentVersion) agentVersion = created.agentVersion;
    return created;
  };

  const askClaudeCode = async (probeCase: ProbeCase): Promise<ProbeAnswer> => {
    const sent = await sendClaudeCodeRequest({
      command,
      ...(dryRun ? { prefixArgs: [FAKE_ACP, "--claude-cli"] } : {}),
      prompt: requestProbePromptFor(probeCase),
      cwd: convDir,
      scratch: scratchDir,
      env: childEnv,
      ...(options.model ? { model: options.model } : {}),
      timeoutMs,
    });
    if (sent.model && !modelName) modelName = sent.model;
    if (sent.version) agentVersion = sent.version;
    if (sent.error) throw new Error(sent.error);
    return { wireOutput: "", replyText: sent.reply, extraTools: [] };
  };

  const askAcp = async (probeCase: ProbeCase, priorListedCount: number): Promise<ProbeAnswer> => {
    const isRequest = probeCase.format === "request";
    const active = await ensureClient();
    const opened = await active.request(
      "session/new",
      {
        cwd: convDir,
        mcpServers: isRequest
          ? []
          : [
              {
                name: "incarnamind_note",
                command: process.execPath,
                args: [MCP_SERVER, casesFile, mcpLogFile],
                env: [],
              },
            ],
      },
      Math.min(timeoutMs, 30_000),
    );
    const sessionId = asString(opened.sessionId);
    if (!sessionId) throw new Error("session/new returned no sessionId.");
    const detectedModel = modelNameFromSession(opened);
    if (detectedModel && !modelName) modelName = detectedModel;

    if (!isRequest) await waitForToolsListed(mcpLogFile, priorListedCount, 15_000);

    const capture: ActiveTurnCapture = {
      sessionId,
      probeCase,
      probeToolIds: new Set(),
      allToolNames: new Map(),
      extraTools: new Set(),
      wireOutput: "",
      replyChunks: [],
    };
    active.setActiveTurn(capture);
    try {
      await active.request(
        "session/prompt",
        {
          sessionId,
          prompt: [
            {
              type: "text",
              text: isRequest ? requestProbePromptFor(probeCase) : probePromptFor(probeCase),
            },
          ],
        },
        timeoutMs,
      );
    } finally {
      active.setActiveTurn(null);
    }
    return {
      wireOutput: capture.wireOutput,
      replyText: capture.replyChunks.join(""),
      extraTools: [...capture.extraTools],
    };
  };

  const results: ProbeCaseResult[] = [];
  try {
    for (let i = 0; i < cases.length; i += 1) {
      const probeCase = cases[i];
      if (!probeCase) continue;
      const startedAt = Date.now();
      const priorEvents = await readMcpLog(mcpLogFile);
      const priorListedCount = priorEvents.filter((each) => each.kind === "tools.listed").length;
      const priorSentCount = priorEvents.filter(
        (each) => each.kind === "tool.sent" && each.caseId === probeCase.caseId,
      ).length;

      let wireOutput = "";
      let replyText = "";
      let extraTools: string[] = [];
      let errorText: string | undefined;

      try {
        const answer =
          program === "claude-code"
            ? await askClaudeCode(probeCase)
            : await askAcp(probeCase, priorListedCount);
        wireOutput = answer.wireOutput;
        replyText = answer.replyText;
        extraTools = answer.extraTools;
      } catch (error) {
        errorText = error instanceof Error ? error.message : String(error);
        await closeClient();
      }

      const expectedTool =
        probeCase.format === "structured" ? "probe_result_structured" : "probe_result_text";
      const afterEvents = await readMcpLog(mcpLogFile);
      const sentMatches = afterEvents.filter(
        (each) =>
          each.kind === "tool.sent" &&
          each.caseId === probeCase.caseId &&
          each.tool === expectedTool,
      );
      const sent = sentMatches.length > priorSentCount ? sentMatches.at(-1) : undefined;
      const toolCalled = sent !== undefined;
      const wire = inspectWireOutput(wireOutput, probeCase);
      const model = parseModelProbeReply(replyText, probeCase);
      const verdict =
        probeCase.format === "request"
          ? classifyRequestVerdict(model, errorText)
          : classifyProbeVerdict(
              toolCalled,
              wire,
              model,
              extraTools,
              errorText,
              probeCase.payloadBytes,
            );
      const elapsedSec = (Date.now() - startedAt) / 1000;

      const row: ProbeCaseResult = {
        caseId: probeCase.caseId,
        kind: probeCase.kind,
        format: probeCase.format,
        targetBytes: probeCase.targetBytes,
        payloadBytes: probeCase.payloadBytes,
        payloadChars: probeCase.payloadChars,
        mcpResultBytes: sent?.mcpResultBytes ?? 0,
        mcpStructuredBytes: sent?.structuredBytes ?? 0,
        toolCalled,
        extraTools,
        wire,
        model,
        verdict,
        ...(errorText ? { error: errorText } : {}),
        elapsedSec,
      };
      results.push(row);

      if (!options.quiet) {
        process.stderr.write(
          `[${i + 1}/${cases.length}] ${row.caseId}: payload=${row.payloadBytes}B (${row.payloadChars}ch) mcp=${row.mcpResultBytes}B wire=${row.wire.wireBytes}B kept=${row.wire.keptPayloadBytes ?? "-"}B verdict=${row.verdict} (${row.elapsedSec.toFixed(1)}s)${errorText ? ` err=${errorText}` : ""}\n`,
        );
      }
    }
  } finally {
    await closeClient();
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }

  const summary = summarizeProbeResults(results, {
    program: dryRun ? `${program}-dry-run` : program,
    agentVersion,
    model: modelName,
    mode,
    ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    dryRun,
  });

  if (options.outDir) {
    await mkdir(options.outDir, { recursive: true });
    await writeFile(join(options.outDir, "report.md"), renderProbeMarkdown(summary), "utf8");
    await writeFile(join(options.outDir, "report.json"), JSON.stringify(summary, null, 2), "utf8");
  }

  return summary;
}

function parseCsvKinds(raw: string): ProbeContentKind[] {
  const out: ProbeContentKind[] = [];
  for (const part of raw.split(",").map((each) => each.trim().toLowerCase())) {
    if (part === "english" || part === "numbers" || part === "chinese") out.push(part);
    else if (part) throw new Error(`Unknown --kinds value: ${part}`);
  }
  return out;
}

function parseCsvFormats(raw: string): ProbeFormat[] {
  const out: ProbeFormat[] = [];
  for (const part of raw.split(",").map((each) => each.trim().toLowerCase())) {
    if (part === "text" || part === "structured" || part === "request") out.push(part);
    else if (part) throw new Error(`Unknown --formats value: ${part}`);
  }
  return out;
}

function parseCsvSizes(raw: string): number[] {
  return raw
    .split(",")
    .map((each) => Number(each.trim()))
    .filter((each) => Number.isFinite(each) && each >= 256);
}

function parseCliArgs(argv: readonly string[]): ResultLimitProbeOptions & { help?: boolean } {
  const opts: Record<string, unknown> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i] ?? "";
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--quiet") opts.quiet = true;
    else if (arg === "--home") opts.home = next();
    else if (arg === "--program") {
      const program = next();
      if (program !== "antigravity" && program !== "claude-code") {
        throw new Error(`Unknown --program value: ${program}`);
      }
      opts.program = program;
    } else if (arg === "--program-bin") opts.programBin = next();
    else if (arg === "--model") opts.model = next();
    else if (arg === "--mode") opts.mode = next() === "assert-bound" ? "assert-bound" : "measure";
    else if (arg === "--max-bytes") opts.maxBytes = Number(next());
    else if (arg === "--sizes") opts.sizes = parseCsvSizes(next());
    else if (arg === "--no-chinese-32k") opts.chineseExtraSizes = [];
    else if (arg === "--kinds") opts.kinds = parseCsvKinds(next());
    else if (arg === "--formats") opts.formats = parseCsvFormats(next());
    else if (arg === "--timeout-sec") opts.timeoutSec = Number(next());
    else if (arg === "--out") opts.outDir = next();
    else if (arg === "--dry-run-cut-limit") opts.dryRunCutLimit = Number(next());
    else if (arg === "--dry-run-cut-unit") {
      opts.dryRunCutUnit = next() === "chars" ? "chars" : "bytes";
    } else if (arg === "--dry-run-count-structured") {
      opts.dryRunCountStructured = next() !== "0";
    } else if (arg === "--dry-run-keep") opts.dryRunKeep = Number(next());
    else if (arg === "--dry-run-request-limit") opts.dryRunRequestLimit = Number(next());
    else if (arg === "--dry-run-request-over") {
      opts.dryRunRequestOver = next() === "cut" ? "cut" : "refuse";
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return opts as ResultLimitProbeOptions & { help?: boolean };
}

const isEntryPoint =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isEntryPoint) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(
      `${[
        "Usage: npm run eval:live:result-limit -- [options]",
        "  --home <dir>                    HOME passed only to the target program",
        "  --program <antigravity|claude-code> Default: antigravity; claude-code takes --formats request only",
        "  --program-bin <path>            Path to the program (default: agy or claude on PATH)",
        "  --model <name>                  Claude Code's --model",
        "  --mode <measure|assert-bound>   Default: measure",
        "  --max-bytes <n>                 Payload size for assert-bound mode",
        "  --sizes <csv>                   Default: 6000,...,20000; requests: 32000,64000,128000,256000,512000",
        "  --no-chinese-32k                Skip the extra 32000-byte Chinese char-vs-byte case",
        "  --kinds <csv>                   Default: english,numbers,chinese; requests: english,chinese",
        "  --formats <csv>                 text,structured (default) or request (the payload in the request)",
        "  --timeout-sec <n>               Per-case timeout in seconds (default: 60; requests: 300)",
        "  --out <dir>                     Directory for report.md and report.json",
        "  --dry-run                       Run against resultLimitProbeFake.mjs",
        "  --dry-run-cut-limit <n>         Simulated cut limit (default: 10240)",
        "  --dry-run-cut-unit <bytes|chars> Simulated cut unit (default: bytes)",
        "  --dry-run-count-structured <0|1> Count structuredContent toward limit (default: 1)",
        "  --dry-run-request-limit <n>     Simulated request limit in bytes (default: none)",
        "  --dry-run-request-over <refuse|cut> What the stand-in does over it (default: refuse)",
      ].join("\n")}\n`,
    );
    process.exit(0);
  }
  const summary = await runResultLimitProbe(parsed);
  process.stdout.write(renderProbeMarkdown(summary));
  if (summary.mode === "assert-bound") {
    const failed = summary.results.filter((each) => each.verdict !== "whole");
    if (summary.results.length === 0 || failed.length > 0) process.exit(1);
  }
}
