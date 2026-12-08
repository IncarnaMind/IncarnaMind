import { constants as fsConstants } from "node:fs";
import { access, chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import crossSpawn from "cross-spawn";
import * as Y from "yjs";
import { writeTenLongTranscripts } from "../../e2e/stress/fixtures";
import {
  type AgentClientId,
  CITATION_NODE,
  MIND_CONTENT_FIELD,
  type NoteAnswer,
  type NoteQuestion,
  type NoteTurnEvent,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { openAppHost } from "../ownAiLive/appHost";
import { type LiveProgramId, PROGRAM_SPECS, TEST_DOCUMENTS } from "../ownAiLive/fixtures";
import { buildAcceptProposalsUpdate, inspectNoteSnapshot } from "../ownAiLive/noteInspect";

const liveSchema = getSchema(noteExtensions());

function countCitationsInSnapshot(state: Uint8Array): number {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state instanceof Uint8Array ? state : Uint8Array.from(state));
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      liveSchema,
    );
    let count = 0;
    root.descendants((node) => {
      if (node.type.name === CITATION_NODE) count += 1;
      return true;
    });
    return count;
  } finally {
    doc.destroy();
  }
}

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const OWN_AI_LIVE_DIR = resolve(HERE, "..", "ownAiLive");
const WIRE_TAP = join(OWN_AI_LIVE_DIR, "wireTap.mjs");
const DRY_RUN_FAKE = join(OWN_AI_LIVE_DIR, "dryRunFake.mjs");

type CaseId = "n1" | "n2" | "n12" | "n16";

interface StressLiveArgs {
  program: LiveProgramId;
  appPath: string;
  dataDir: string;
  home?: string;
  programBin?: string;
  command?: string;
  outDir: string;
  repeats: number;
  cases: CaseId[];
  langs: ("en" | "zh")[];
  timeoutSec: number;
  dryRun: boolean;
  keepData: boolean;
  help: boolean;
}

interface TurnMeasurement {
  repeat: number;
  caseId: CaseId;
  lang: "en" | "zh";
  mode: "note" | "standalone";
  firstVisibleSec: number | null;
  firstWordsSec: number | null;
  maxSilenceSec: number | null;
  totalSec: number | null;
  setupSec?: number;
  inspectSec?: number;
  teardownSec?: number;
  dropSec?: number | null;
  recoverySec?: number | null;
  steps: number;
  asks: number;
  noteChars: number;
  noteCitations: number;
  pass: boolean;
  errors: string[];
  timeline: { atSec: number; kind: string; detail: string }[];
}

function quoteCommandToken(token: string): string {
  if (!/[\s"'|&;<>`\n\r$]/.test(token)) return token;
  if (!token.includes('"')) return `"${token}"`;
  if (!token.includes("'")) return `'${token}'`;
  return token
    .split("'")
    .map((part) => `'${part}'`)
    .join(`"'"`);
}

function parseArgs(argv: readonly string[]): StressLiveArgs {
  const defaultBase = join(REPO_ROOT, "eval", "results", "stress-note-live");
  const out: StressLiveArgs = {
    program: "goose",
    appPath: REPO_ROOT,
    dataDir: join(defaultBase, `work-${Date.now()}`),
    outDir: defaultBase,
    repeats: 3,
    cases: ["n1", "n2", "n12"],
    langs: ["en", "zh"],
    timeoutSec: 240,
    dryRun: false,
    keepData: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return value;
    };
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--keep-data") out.keepData = true;
    else if (arg === "--program") {
      const val = next() as LiveProgramId;
      if (!(val in PROGRAM_SPECS)) {
        throw new Error(
          `Unknown --program "${val}". Valid: ${Object.keys(PROGRAM_SPECS).join(", ")}`,
        );
      }
      out.program = val;
    } else if (arg === "--app") out.appPath = resolve(next());
    else if (arg === "--data-dir") out.dataDir = resolve(next());
    else if (arg === "--home") out.home = resolve(next());
    else if (arg === "--program-bin") out.programBin = resolve(next());
    else if (arg === "--command") out.command = next();
    else if (arg === "--out-dir") out.outDir = resolve(next());
    else if (arg === "--repeats") out.repeats = Math.max(1, Number(next()));
    else if (arg === "--timeout-s") out.timeoutSec = Math.max(10, Number(next()));
    else if (arg === "--cases") {
      out.cases = next()
        .split(",")
        .map((c) => c.trim().toLowerCase() as CaseId)
        .filter(Boolean);
    } else if (arg === "--langs") {
      out.langs = next()
        .split(",")
        .map((l) => l.trim().toLowerCase() as "en" | "zh")
        .filter((l): l is "en" | "zh" => l === "en" || l === "zh");
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return out;
}

async function isRunnable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveOnPath(names: readonly string[]): Promise<string | null> {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const name of names) {
    if (isAbsolute(name) && (await isRunnable(name))) return name;
    for (const dir of dirs) {
      const candidate = join(dir, name);
      if (await isRunnable(candidate)) return candidate;
    }
  }
  return null;
}

function splitCommandLine(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === undefined) continue;
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (quote) throw new Error("Unclosed quote in --command");
  if (current) tokens.push(current);
  return tokens;
}

async function writeTapShim(
  tapBinDir: string,
  shimName: string,
  tapConfigPath: string,
): Promise<string> {
  if (process.platform === "win32") {
    const shimPath = join(tapBinDir, `${shimName}.cmd`);
    const script = `@echo off\r\n"${process.execPath}" "${WIRE_TAP}" --tap-config "${tapConfigPath}" %*\r\n`;
    await writeFile(shimPath, script, "utf8");
    return shimPath;
  }
  const shimPath = join(tapBinDir, shimName);
  const esc = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
  const script = [
    "#!/bin/sh",
    `exec ${esc(process.execPath)} ${esc(WIRE_TAP)} --tap-config ${esc(tapConfigPath)} "$@"`,
    "",
  ].join("\n");
  await writeFile(shimPath, script, "utf8");
  await chmod(shimPath, 0o755);
  return shimPath;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? null;
}

function chooseAllowOnce(q: NoteQuestion): NoteAnswer {
  if (q.answers.includes("once")) return "once";
  return q.answers[0] ?? "once";
}

interface PromptPair {
  caseId: CaseId;
  lang: "en" | "zh";
  notePrompt: string;
  standalonePrompt: string;
}

function promptsFor(caseId: CaseId, lang: "en" | "zh"): PromptPair {
  if (caseId === "n1") {
    return lang === "zh"
      ? {
          caseId,
          lang,
          notePrompt:
            "Northwind 2026 年第三季度的营收、营业利润率以及三个中心的总员工人数分别是多少？请简明回答并附带引用。",
          standalonePrompt:
            "根据当前文件夹里的两份 Northwind Markdown 文档，Northwind 2026 年第三季度的营收、营业利润率以及三个中心的总员工人数分别是多少？请简明回答并注明文件名。",
        }
      : {
          caseId,
          lang,
          notePrompt:
            "What were Northwind's Q3 2026 revenue, operating margin, and total staff across its three hubs? Answer briefly with Citations.",
          standalonePrompt:
            "Using the two Northwind Markdown files in this folder, what were Northwind's Q3 2026 revenue, operating margin, and total staff across its three hubs? Answer briefly and cite the filenames.",
        };
  }
  if (caseId === "n2") {
    return lang === "zh"
      ? {
          caseId,
          lang,
          notePrompt:
            "请把两份共享的 Northwind 文档整理成三点摘要直接写入这篇笔记，并为每项数据附带引用。",
          standalonePrompt:
            "根据当前文件夹里的两份 Northwind Markdown 文档，整理一段简明的三点摘要并为每项数据注明来源。",
        }
      : {
          caseId,
          lang,
          notePrompt:
            "Write a three-point summary of the two shared Northwind Documents directly into this Note, citing each figure.",
          standalonePrompt:
            "Using the two Northwind Markdown files in this folder, write a concise three-point summary citing each figure.",
        };
  }
  if (caseId === "n12") {
    return lang === "zh"
      ? {
          caseId,
          lang,
          notePrompt:
            "请阅读这十份访谈转写稿，将各泊位延误原因、通道扩容建议和预算回收期整理成一份综合摘要直接写入这篇笔记，并附带引用。",
          standalonePrompt:
            "请阅读当前文件夹里的十份 .vtt 访谈转写稿，将各泊位延误原因、通道扩容建议和预算回收期整理成一份综合摘要，并注明每个数据对应的文件名。",
        }
      : {
          caseId,
          lang,
          notePrompt:
            "Read all ten interview transcripts and write a consolidated summary into this Note covering morning delays, lane recommendations, and retrofit payback periods across berths, with Citations.",
          standalonePrompt:
            "Read all ten .vtt interview transcripts in this folder and write a consolidated summary covering morning delays, lane recommendations, and retrofit payback periods across berths, citing filenames.",
        };
  }
  return {
    caseId: "n16",
    lang,
    notePrompt: "Briefly summarize Q3 2026 revenue from the Northwind documents.",
    standalonePrompt: "Briefly summarize Q3 2026 revenue from the Northwind documents.",
  };
}

async function runStandaloneOne(opts: {
  tapCommand: string;
  acpArgs: readonly string[];
  cwd: string;
  prompt: string;
  timeoutMs: number;
  repeat: number;
  caseId: CaseId;
  lang: "en" | "zh";
}): Promise<TurnMeasurement> {
  const setupStartedAt = Date.now();
  let promptStartedAt: number | null = null;
  let lastProgressAt = setupStartedAt;
  let maxSilenceMs = 0;
  let firstVisibleSec: number | null = null;
  let firstWordsSec: number | null = null;
  let setupSec = 0;
  let totalSec: number | null = null;
  let maxSilenceSec: number | null = null;
  let teardownSec = 0;
  let steps = 0;
  let asks = 0;
  let reply = "";
  const errors: string[] = [];
  const timeline: { atSec: number; kind: string; detail: string }[] = [];

  const noteActivity = (kind: string, detail: string) => {
    const now = Date.now();
    const gap = now - lastProgressAt;
    if (gap > maxSilenceMs) maxSilenceMs = gap;
    lastProgressAt = now;
    const base = promptStartedAt ?? setupStartedAt;
    const atSec = Math.round(((now - base) / 1000) * 100) / 100;
    if (firstVisibleSec === null) firstVisibleSec = atSec;
    if (timeline.length < 120) timeline.push({ atSec, kind, detail });
  };

  const child = crossSpawn(opts.tapCommand, [...opts.acpArgs], {
    cwd: opts.cwd,
    env: { ...process.env, INCARNAMIND_LIVE_TAP_MODE: "standalone" },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let nextId = 1;
  let closedReason: string | null = null;
  const pending = new Map<
    string,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  const stderrChunks: string[] = [];

  const failAll = (reason: string) => {
    closedReason ??= reason;
    for (const entry of pending.values()) entry.reject(new Error(closedReason));
    pending.clear();
  };

  child.on("error", (error) => {
    failAll(`Standalone ACP spawn failed: ${error.message}`);
  });
  child.stdin.on("error", (error) => {
    failAll(`Standalone ACP stdin error: ${error.message}`);
  });
  child.on("close", (code, signal) => {
    const detail = stderrChunks.join("").trim().slice(0, 300);
    const reason = `Standalone ACP exited (code=${code ?? "null"}, signal=${signal ?? "none"})${detail ? `: ${detail}` : ""}`;
    failAll(reason);
  });

  const send = (msg: unknown): boolean => {
    if (closedReason || child.stdin.destroyed || child.stdin.writableEnded) {
      failAll(closedReason ?? "Standalone ACP stdin is closed");
      return false;
    }
    child.stdin.write(`${JSON.stringify(msg)}\n`, (error) => {
      if (error) failAll(`Standalone ACP stdin write failed: ${error.message}`);
    });
    return true;
  };
  const request = (method: string, params: Record<string, unknown>, timeoutMs: number) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (closedReason) {
        reject(new Error(closedReason));
        return;
      }
      const id = nextId++;
      const key = String(id);
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(new Error(`Timeout after ${Math.round(timeoutMs / 1000)}s waiting for ${method}`));
      }, timeoutMs);
      pending.set(key, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      if (!send({ jsonrpc: "2.0", id, method, params })) {
        pending.delete(key);
        clearTimeout(timer);
        reject(new Error(closedReason ?? "Standalone ACP stdin is closed"));
      }
    });

  let buf = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("{")) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (parsed.method === "session/request_permission" && parsed.id !== undefined) {
            asks += 1;
            const params = (parsed.params ?? {}) as Record<string, unknown>;
            const options = Array.isArray(params.options) ? params.options : [];
            const allowOnce = options.find(
              (o) =>
                o && typeof o === "object" && (o as Record<string, unknown>).kind === "allow_once",
            ) as Record<string, unknown> | undefined;
            noteActivity(
              "ask",
              String((params.toolCall as Record<string, unknown> | undefined)?.title ?? "ask"),
            );
            send({
              jsonrpc: "2.0",
              id: parsed.id,
              result: allowOnce
                ? { outcome: { outcome: "selected", optionId: allowOnce.optionId } }
                : { outcome: { outcome: "cancelled" } },
            });
          } else if (parsed.method === "session/update") {
            const update = ((parsed.params as Record<string, unknown> | undefined)?.update ??
              {}) as Record<string, unknown>;
            const kind = String(update.sessionUpdate ?? "");
            if (kind === "tool_call") {
              steps += 1;
              noteActivity("tool_call", String(update.title ?? ""));
            } else if (kind === "agent_message_chunk") {
              const piece = String(
                (update.content as Record<string, unknown> | undefined)?.text ?? "",
              );
              if (piece) {
                reply += piece;
                if (piece.trim().length > 0) {
                  if (firstWordsSec === null) {
                    firstWordsSec =
                      Math.round(
                        ((Date.now() - (promptStartedAt ?? setupStartedAt)) / 1000) * 100,
                      ) / 100;
                  }
                  noteActivity("chunk", `${piece.length} chars`);
                }
              }
            }
          } else if (parsed.id !== undefined && parsed.id !== null) {
            const entry = pending.get(String(parsed.id));
            if (entry) {
              pending.delete(String(parsed.id));
              if (parsed.error) entry.reject(new Error(JSON.stringify(parsed.error)));
              else entry.resolve((parsed.result ?? {}) as Record<string, unknown>);
            }
          }
        } catch {
          // ignore non-json
        }
      }
      nl = buf.indexOf("\n");
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderrChunks.length < 15) stderrChunks.push(chunk.toString("utf8"));
  });

  try {
    await request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "stress-eval", version: "1.0.0" },
      },
      Math.min(opts.timeoutMs, 30_000),
    );
    const created = await request(
      "session/new",
      { cwd: opts.cwd, mcpServers: [] },
      Math.min(opts.timeoutMs, 30_000),
    );
    const sessionId = String(created.sessionId ?? "");
    promptStartedAt = Date.now();
    lastProgressAt = promptStartedAt;
    setupSec = Math.round(((promptStartedAt - setupStartedAt) / 1000) * 100) / 100;
    const promptResult = await request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: opts.prompt }] },
      opts.timeoutMs,
    );
    const stopReason = typeof promptResult.stopReason === "string" ? promptResult.stopReason : "";
    if (stopReason === "cancelled") {
      errors.push("Standalone turn returned stopReason=cancelled");
    }
    if (reply.trim().length === 0) {
      errors.push("Standalone turn produced empty reply text");
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    const promptFinishedAt = Date.now();
    if (promptStartedAt !== null) {
      const endGap = promptFinishedAt - lastProgressAt;
      if (endGap > maxSilenceMs) maxSilenceMs = endGap;
      totalSec = Math.round(((promptFinishedAt - promptStartedAt) / 1000) * 100) / 100;
      maxSilenceSec = Math.round((maxSilenceMs / 1000) * 100) / 100;
    } else {
      setupSec = Math.round(((promptFinishedAt - setupStartedAt) / 1000) * 100) / 100;
    }
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await delay(200);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    teardownSec = Math.round(((Date.now() - promptFinishedAt) / 1000) * 100) / 100;
  }

  return {
    repeat: opts.repeat,
    caseId: opts.caseId,
    lang: opts.lang,
    mode: "standalone",
    firstVisibleSec,
    firstWordsSec,
    maxSilenceSec,
    totalSec,
    setupSec,
    teardownSec,
    steps,
    asks,
    noteChars: reply.trim().length,
    noteCitations: 0,
    pass: errors.length === 0,
    errors,
    timeline,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      `${[
        "Live Note own-AI stress benchmark (#4226, #4046, #4213)",
        "Options: --program <goose|antigravity|...> --home <dir> --app <path> --data-dir <dir>",
        "         --out-dir <dir> --repeats <n> --cases <n1,n2,n12,n16> --langs <en,zh> --dry-run",
      ].join("\n")}\n`,
    );
    return;
  }

  const spec = PROGRAM_SPECS[args.program];
  const baseDataDir = args.dataDir;
  await mkdir(baseDataDir, { recursive: true });
  const workspaceDir = await mkdtemp(join(baseDataDir, "run-"));
  const appHome = join(workspaceDir, "app-home");
  const tapBinDir = join(workspaceDir, "tap-bin");
  const smallDocsDir = join(workspaceDir, "small-docs");
  const transcriptsDirEn = join(workspaceDir, "transcripts-en");
  const transcriptsDirZh = join(workspaceDir, "transcripts-zh");
  const outDir = args.outDir;

  let activeCases = [...args.cases];
  if (args.dryRun && activeCases.includes("n12")) {
    process.stderr.write(
      "Skipping n12 in --dry-run because dryRunFake.mjs only models the Northwind Markdown fixture.\n",
    );
    activeCases = activeCases.filter((caseId) => caseId !== "n12");
  }

  let programHome: string;
  if (args.home) {
    programHome = args.home;
  } else if (args.dryRun) {
    programHome = join(workspaceDir, "dry-run-home");
  } else {
    throw new Error("--home <dir> is required for live runs (or pass --dry-run).");
  }

  await Promise.all([
    mkdir(appHome, { recursive: true }),
    mkdir(tapBinDir, { recursive: true }),
    mkdir(smallDocsDir, { recursive: true }),
    mkdir(transcriptsDirEn, { recursive: true }),
    mkdir(transcriptsDirZh, { recursive: true }),
    mkdir(outDir, { recursive: true }),
    mkdir(programHome, { recursive: true }),
  ]);

  const smallDocPaths: string[] = [];
  for (const doc of TEST_DOCUMENTS) {
    const filePath = join(smallDocsDir, doc.filename);
    await writeFile(filePath, doc.content, "utf8");
    smallDocPaths.push(filePath);
  }
  const transcriptsEn = await writeTenLongTranscripts(transcriptsDirEn, "en");
  const transcriptsZh = await writeTenLongTranscripts(transcriptsDirZh, "zh");

  let targetCommand: string;
  let prefixArgs: string[] = [];
  let standaloneArgs: readonly string[] = spec.acpArgs;
  if (args.dryRun) {
    targetCommand = process.execPath;
    prefixArgs = [DRY_RUN_FAKE];
    if (spec.id === "custom-acp") standaloneArgs = [];
  } else if (spec.id === "custom-acp") {
    if (args.command) {
      const tokens = splitCommandLine(args.command);
      const [cmd, ...rest] = tokens;
      if (!cmd) throw new Error("--command cannot be empty");
      targetCommand = cmd;
      prefixArgs = rest;
      standaloneArgs = [];
    } else if (args.programBin) {
      targetCommand = args.programBin;
      standaloneArgs = [];
    } else {
      throw new Error('custom-acp requires --command "<binary> [args...]" (or --dry-run).');
    }
  } else if (args.programBin) {
    targetCommand = args.programBin;
  } else {
    const found = await resolveOnPath(
      [spec.binaryName, ...(spec.altBinaryNames ?? [])].filter(Boolean),
    );
    if (!found) throw new Error(`Binary for ${spec.id} not found on PATH.`);
    targetCommand = found;
  }

  const asksOut = join(outDir, "raw-asks.jsonl");
  const metricsOut = join(outDir, "tap-metrics.jsonl");
  const tapConfigPath = join(workspaceDir, "tap-config.json");
  await writeFile(
    tapConfigPath,
    JSON.stringify(
      {
        program: spec.id,
        command: targetCommand,
        prefixArgs,
        programHome,
        appHome,
        agentDirEnv: {
          XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? null,
          XDG_DATA_HOME: process.env.XDG_DATA_HOME ?? null,
          XDG_CACHE_HOME: process.env.XDG_CACHE_HOME ?? null,
          ...(process.platform === "win32"
            ? {
                APPDATA: process.env.APPDATA ?? null,
                LOCALAPPDATA: process.env.LOCALAPPDATA ?? null,
              }
            : {}),
        },
        asksOut,
        metricsOut,
        mode: "note",
      },
      null,
      2,
    ),
    "utf8",
  );
  const tapShim = await writeTapShim(tapBinDir, spec.binaryName || "custom-acp-tap", tapConfigPath);

  const configureProgramOnHost = async (host: Awaited<ReturnType<typeof openAppHost>>) => {
    await host.setAgentsEnabled(true);
    if (spec.id === "custom-acp") {
      await host.setCustomAcpCommand(quoteCommandToken(tapShim));
    } else {
      await host.setOwnAiProgram(spec.id as unknown as AgentClientId, true);
    }
  };

  const timeoutMs = args.timeoutSec * 1000;
  const rows: TurnMeasurement[] = [];

  try {
    for (let repeat = 1; repeat <= args.repeats; repeat += 1) {
      // 1. Run inside the real built Electron app (re-creating host on timeout so runaway turns cannot distort the next case)
      let hostSession = 0;
      const openPreparedHost = async () => {
        hostSession += 1;
        const runDataDir = join(workspaceDir, `app-r${repeat}-s${hostSession}`);
        const runAppHome = join(workspaceDir, `app-home-r${repeat}-s${hostSession}`);
        const host = await openAppHost({
          appPath: args.appPath,
          spec,
          dataDir: runDataDir,
          appHome: runAppHome,
          tapBinDir,
          tapCommand: tapShim,
        });
        try {
          await configureProgramOnHost(host);

          const smallFolderId = await host.createFolder(`Small-R${repeat}`);
          const smallIds = await host.addDocuments(smallDocPaths);
          for (const id of smallIds) await host.assignDocumentGroup(id, smallFolderId);

          const tFolderEn = await host.createFolder(`Transcripts-EN-R${repeat}`);
          const tIdsEn = await host.addDocuments(transcriptsEn.map((d) => d.path));
          for (const id of tIdsEn) await host.assignDocumentGroup(id, tFolderEn);

          const tFolderZh = await host.createFolder(`Transcripts-ZH-R${repeat}`);
          const tIdsZh = await host.addDocuments(transcriptsZh.map((d) => d.path));
          for (const id of tIdsZh) await host.assignDocumentGroup(id, tFolderZh);

          const allDocIds = [...smallIds, ...tIdsEn, ...tIdsZh];
          const deadline = Date.now() + 90_000;
          while (Date.now() < deadline) {
            const docs = await host.listDocuments();
            const mine = docs.filter((d) => allDocIds.includes(d.id));
            if (mine.length === allDocIds.length && mine.every((d) => d.status === "ready")) break;
            await delay(150);
          }
          return { host, smallFolderId, tFolderEn, tFolderZh };
        } catch (error) {
          await host.close().catch(() => {});
          throw error;
        }
      };

      let prepared = await openPreparedHost();
      try {
        for (const lang of args.langs) {
          for (const caseId of activeCases) {
            if (caseId === "n16") continue;
            const folderId =
              caseId === "n12"
                ? lang === "zh"
                  ? prepared.tFolderZh
                  : prepared.tFolderEn
                : prepared.smallFolderId;
            const mindId = await prepared.host.createMind(
              `Stress ${caseId.toUpperCase()} ${lang} R${repeat}`,
              folderId,
            );
            const agents = await prepared.host.listNoteAgents(mindId);
            const pairing = agents.find((a) => String(a.client) === spec.id);
            if (!pairing) throw new Error(`Program ${spec.id} unavailable in listNoteAgents`);

            const prompt = promptsFor(caseId, lang).notePrompt;
            const startedAt = Date.now();
            let lastProgressAt = startedAt;
            let maxSilenceMs = 0;
            let firstVisibleSec: number | null = null;
            let firstWordsSec: number | null = null;
            let lastSig = "";
            let asks = 0;
            let maxSteps = 0;
            let timedOut = false;
            const answeredIds = new Set<string>();
            const errors: string[] = [];
            const timeline: { atSec: number; kind: string; detail: string }[] = [];
            let finalEvent: NoteTurnEvent | null = null;
            let activeTurnId: string | null = null;

            let resolveDone!: (ev: NoteTurnEvent) => void;
            const donePromise = new Promise<NoteTurnEvent>((r) => {
              resolveDone = r;
            });

            const onEvent = (ev: NoteTurnEvent) => {
              if (activeTurnId && ev.turnId !== activeTurnId) return;
              finalEvent = ev;
              if (ev.steps.length > maxSteps) maxSteps = ev.steps.length;
              const now = Date.now();
              const sig = `${ev.state}|${ev.doing?.kind ?? ""}|${ev.steps.length}|${ev.reply.length}|${ev.questions.length}`;
              if (sig !== lastSig) {
                const gap = now - lastProgressAt;
                if (gap > maxSilenceMs) maxSilenceMs = gap;
                lastProgressAt = now;
                lastSig = sig;
                const atSec = Math.round(((now - startedAt) / 1000) * 100) / 100;
                if (
                  firstVisibleSec === null &&
                  (ev.doing || ev.steps.length > 0 || ev.reply.trim().length > 0)
                ) {
                  firstVisibleSec = atSec;
                }
                if (firstWordsSec === null && ev.reply.trim().length > 0) {
                  firstWordsSec = atSec;
                }
                if (timeline.length < 120) {
                  timeline.push({
                    atSec,
                    kind: ev.doing?.kind ?? ev.state,
                    detail: `steps=${ev.steps.length} replyChars=${ev.reply.length}`,
                  });
                }
              }
              for (const q of ev.questions) {
                if (answeredIds.has(q.id)) continue;
                answeredIds.add(q.id);
                asks += 1;
                void prepared.host
                  .answerInNote(ev.conversationId, q.id, chooseAllowOnce(q))
                  .catch((err) => {
                    errors.push(
                      `answerInNote: ${err instanceof Error ? err.message : String(err)}`,
                    );
                  });
              }
              if (ev.state !== "working") resolveDone(ev);
            };

            const unsub = await prepared.host.onNoteTurn(onEvent);
            try {
              const start = await prepared.host.askInNote({
                mindId,
                words: prompt,
                pairingId: pairing.id,
                conversationId: null,
              });
              if (start.kind !== "started") {
                errors.push(`askInNote=${start.kind}`);
              } else {
                activeTurnId = start.turnId;
                const nowEv = await prepared.host.noteTurnNow(start.conversationId);
                if (nowEv) onEvent(nowEv);
                let timerId: ReturnType<typeof setTimeout> | undefined;
                const timer = new Promise<"timeout">((r) => {
                  timerId = setTimeout(() => r("timeout"), timeoutMs);
                });
                const res = await Promise.race([donePromise, timer]);
                if (timerId !== undefined) clearTimeout(timerId);
                if (res === "timeout") {
                  timedOut = true;
                  errors.push(`Timed out after ${args.timeoutSec}s`);
                } else if (res.state !== "landed") {
                  errors.push(`state=${res.state} problem=${res.problem ?? ""}`);
                }
              }
            } finally {
              unsub();
            }

            const turnFinishedAt = Date.now();
            const endGap = turnFinishedAt - lastProgressAt;
            if (endGap > maxSilenceMs) maxSilenceMs = endGap;
            const totalSec = Math.round(((turnFinishedAt - startedAt) / 1000) * 100) / 100;

            let noteChars = 0;
            let noteCitations = 0;
            const inspectStartedAt = Date.now();
            if (!timedOut && (caseId === "n2" || caseId === "n12")) {
              let snap = await prepared.host.readMindSnapshot(mindId);
              if (snap) {
                const accept = buildAcceptProposalsUpdate(snap);
                if (accept) {
                  await prepared.host.applyMindUpdate(mindId, accept);
                  snap = await prepared.host.readMindSnapshot(mindId);
                }
              }
              if (snap) {
                const docs = await prepared.host.listDocuments();
                const inspected = inspectNoteSnapshot(snap, docs, folderId);
                noteChars = inspected.text.trim().length;
                noteCitations = countCitationsInSnapshot(snap.state);
              }
              if (errors.length === 0) {
                if (noteChars === 0) {
                  errors.push(`Expected written Note content for ${caseId}, found 0 chars`);
                }
                if (noteCitations === 0) {
                  errors.push(`Expected Citations in saved Note for ${caseId}, found 0`);
                }
              }
            }
            const inspectSec = Math.round(((Date.now() - inspectStartedAt) / 1000) * 100) / 100;

            rows.push({
              repeat,
              caseId,
              lang,
              mode: "note",
              firstVisibleSec,
              firstWordsSec,
              maxSilenceSec: Math.round((maxSilenceMs / 1000) * 100) / 100,
              totalSec,
              inspectSec,
              steps: Math.max(maxSteps, (finalEvent as NoteTurnEvent | null)?.steps.length ?? 0),
              asks,
              noteChars,
              noteCitations,
              pass: errors.length === 0,
              errors,
              timeline,
            });

            if (timedOut) {
              await prepared.host.close().catch(() => {});
              prepared = await openPreparedHost();
            }
          }
        }
      } finally {
        await prepared.host.close().catch(() => {});
      }

      // 2. Run the exact same prompts in standalone program alone (no Electron app running!)
      for (const lang of args.langs) {
        for (const caseId of activeCases) {
          if (caseId === "n16") continue;
          const cwd =
            caseId === "n12" ? (lang === "zh" ? transcriptsDirZh : transcriptsDirEn) : smallDocsDir;
          const prompt = promptsFor(caseId, lang).standalonePrompt;
          const row = await runStandaloneOne({
            tapCommand: tapShim,
            acpArgs: standaloneArgs,
            cwd,
            prompt,
            timeoutMs,
            repeat,
            caseId,
            lang,
          });
          rows.push(row);
        }
      }
    }

    // Optional N16 live network-drop and same-Note recovery test via local socket-resetting proxy
    if (activeCases.includes("n16") && !args.dryRun) {
      const prevHost = process.env.OPENAI_HOST;
      let shouldReset = true;
      let resetHits = 0;
      const server = createServer((req, res) => {
        if (shouldReset) {
          resetHits += 1;
          setTimeout(() => {
            res.socket?.destroy();
          }, 150);
          return;
        }
        if (!prevHost) {
          res.statusCode = 502;
          res.end("No upstream OPENAI_HOST to forward to");
          return;
        }
        const baseUrl = new URL(prevHost);
        const basePath = baseUrl.pathname.replace(/\/+$/, "");
        const reqPath = req.url ?? "/";
        const mergedPath =
          basePath && !reqPath.startsWith(`${basePath}/`) && reqPath !== basePath
            ? `${basePath}${reqPath.startsWith("/") ? "" : "/"}${reqPath}`
            : reqPath;
        const upstream = new URL(mergedPath, baseUrl.origin);
        const requester = upstream.protocol === "https:" ? httpsRequest : httpRequest;
        const upstreamReq = requester(
          upstream,
          { method: req.method, headers: { ...req.headers, host: upstream.host } },
          (upstreamRes) => {
            res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
            upstreamRes.pipe(res);
          },
        );
        upstreamReq.on("error", () => {
          if (!res.headersSent) res.statusCode = 502;
          res.end();
        });
        req.pipe(upstreamReq);
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      process.env.OPENAI_HOST = `http://127.0.0.1:${port}`;
      const dropDir = join(workspaceDir, "drop-test");
      const dropHome = join(workspaceDir, "drop-home");
      const runDropTurn = async (
        host: Awaited<ReturnType<typeof openAppHost>>,
        mindId: string,
        pairingId: string,
        words: string,
        waitMs: number,
      ): Promise<NoteTurnEvent | null> => {
        let activeTurnId: string | null = null;
        let outcomeEv: NoteTurnEvent | null = null;
        let resolveTurn!: (ev: NoteTurnEvent) => void;
        const done = new Promise<NoteTurnEvent>((r) => {
          resolveTurn = r;
        });
        const unsub = await host.onNoteTurn((ev) => {
          if (activeTurnId && ev.turnId !== activeTurnId) return;
          outcomeEv = ev;
          if (ev.state !== "working") resolveTurn(ev);
        });
        try {
          const start = await host.askInNote({
            mindId,
            words,
            pairingId,
            conversationId: null,
          });
          if (start.kind !== "started") return null;
          activeTurnId = start.turnId;
          const nowEv = await host.noteTurnNow(start.conversationId);
          if (nowEv && nowEv.turnId === activeTurnId && nowEv.state !== "working") {
            return nowEv;
          }
          let timerId: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            done,
            new Promise<void>((r) => {
              timerId = setTimeout(r, waitMs);
            }),
          ]);
          if (timerId !== undefined) clearTimeout(timerId);
          return outcomeEv;
        } finally {
          unsub();
        }
      };

      try {
        const errors: string[] = [];
        let mindId = "";
        let dropEv: NoteTurnEvent | null = null;
        let recoveryEv: NoteTurnEvent | null = null;
        let dropSec: number | null = null;
        let recoverySec: number | null = null;

        let host = await openAppHost({
          appPath: args.appPath,
          spec,
          dataDir: dropDir,
          appHome: dropHome,
          tapBinDir,
          tapCommand: tapShim,
        });
        try {
          await configureProgramOnHost(host);
          const folderId = await host.createFolder("N16-Drop");
          const docIds = await host.addDocuments(smallDocPaths);
          for (const id of docIds) await host.assignDocumentGroup(id, folderId);
          mindId = await host.createMind("Network Drop Live Note", folderId);
          const agents = await host.listNoteAgents(mindId);
          const pairing = agents.find((a) => String(a.client) === spec.id);
          if (!pairing) {
            errors.push(`Program ${spec.id} unavailable in listNoteAgents`);
          } else {
            const dropStart = Date.now();
            dropEv = await runDropTurn(
              host,
              mindId,
              pairing.id,
              promptsFor("n16", "en").notePrompt,
              45_000,
            );
            dropSec = Math.round(((Date.now() - dropStart) / 1000) * 100) / 100;
            if (resetHits === 0) {
              errors.push("Proxy observed 0 socket resets during N16 drop trial");
            }
            if (!dropEv || dropEv.state !== "failed") {
              errors.push(
                dropEv
                  ? `Expected failed state after socket reset, got state=${dropEv.state} problem=${dropEv.problem ?? ""}`
                  : "No terminal event after socket reset",
              );
            }
            if (prevHost) {
              shouldReset = false;
              const recStart = Date.now();
              recoveryEv = await runDropTurn(
                host,
                mindId,
                pairing.id,
                promptsFor("n16", "en").notePrompt,
                timeoutMs,
              );
              recoverySec = Math.round(((Date.now() - recStart) / 1000) * 100) / 100;
            }
          }
        } finally {
          await host.close().catch(() => {});
        }

        if (!prevHost && mindId && errors.length === 0) {
          delete process.env.OPENAI_HOST;
          host = await openAppHost({
            appPath: args.appPath,
            spec,
            dataDir: dropDir,
            appHome: dropHome,
            tapBinDir,
            tapCommand: tapShim,
          });
          try {
            await configureProgramOnHost(host);
            const agents = await host.listNoteAgents(mindId);
            const pairing = agents.find((a) => String(a.client) === spec.id);
            if (!pairing) {
              errors.push(`Program ${spec.id} unavailable during N16 recovery`);
            } else {
              const recStart = Date.now();
              recoveryEv = await runDropTurn(
                host,
                mindId,
                pairing.id,
                promptsFor("n16", "en").notePrompt,
                timeoutMs,
              );
              recoverySec = Math.round(((Date.now() - recStart) / 1000) * 100) / 100;
            }
          } finally {
            await host.close().catch(() => {});
          }
        }

        if (errors.length === 0 && (!recoveryEv || recoveryEv.state !== "landed")) {
          errors.push(
            recoveryEv
              ? `Recovery turn failed: state=${recoveryEv.state} problem=${recoveryEv.problem ?? ""}`
              : "Recovery turn produced no terminal event",
          );
        }

        rows.push({
          repeat: 1,
          caseId: "n16",
          lang: "en",
          mode: "note",
          firstVisibleSec: null,
          firstWordsSec: null,
          maxSilenceSec: null,
          totalSec: recoverySec,
          dropSec,
          recoverySec,
          steps: (dropEv?.steps.length ?? 0) + (recoveryEv?.steps.length ?? 0),
          asks: 0,
          noteChars: 0,
          noteCitations: 0,
          pass: errors.length === 0,
          errors,
          timeline: [],
        });
      } finally {
        if (prevHost === undefined) delete process.env.OPENAI_HOST;
        else process.env.OPENAI_HOST = prevHost;
        server.close();
      }
    }

    // Build summary markdown table (medians across repeats)
    const summaryLines = [
      `# Live Note own-AI stress benchmark (${spec.title}, repeats=${args.repeats})`,
      "",
      "| Case | Lang | Note total (med s) | Alone total (med s) | Delta | Note 1st words (med s) | Alone 1st words (med s) | Max silence (med s) | Note steps | Alone steps | Pass |",
      "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|",
    ];
    for (const caseId of activeCases) {
      for (const lang of args.langs) {
        const noteRows = rows.filter(
          (r) => r.caseId === caseId && r.lang === lang && r.mode === "note",
        );
        const aloneRows = rows.filter(
          (r) => r.caseId === caseId && r.lang === lang && r.mode === "standalone",
        );
        if (noteRows.length === 0) continue;
        const nMed = median(noteRows.map((r) => r.totalSec).filter((v): v is number => v !== null));
        const aMed = median(
          aloneRows.map((r) => r.totalSec).filter((v): v is number => v !== null),
        );
        const delta =
          nMed !== null && aMed !== null && aMed > 0
            ? `${(((nMed - aMed) / aMed) * 100).toFixed(0)}%`
            : "—";
        const nFw = median(
          noteRows.map((r) => r.firstWordsSec).filter((v): v is number => v !== null),
        );
        const aFw = median(
          aloneRows.map((r) => r.firstWordsSec).filter((v): v is number => v !== null),
        );
        const nSil = median(
          noteRows.map((r) => r.maxSilenceSec).filter((v): v is number => v !== null),
        );
        const nSteps = median(noteRows.map((r) => r.steps));
        const aSteps = median(aloneRows.map((r) => r.steps));
        const ok = [...noteRows, ...aloneRows].every((r) => r.pass);
        summaryLines.push(
          `| ${caseId.toUpperCase()} | ${lang} | ${nMed ?? "—"} | ${aMed ?? "—"} | ${delta} | ${nFw ?? "—"} | ${aFw ?? "—"} | ${nSil ?? "—"} | ${nSteps ?? "—"} | ${aSteps ?? "—"} | ${ok ? "PASS" : "FAIL"} |`,
        );
      }
    }

    const reportMd = `${summaryLines.join("\n")}\n`;
    await writeFile(
      join(outDir, "report.json"),
      `${JSON.stringify({ program: spec.id, repeats: args.repeats, rows }, null, 2)}\n`,
    );
    await writeFile(join(outDir, "report.md"), reportMd);
    process.stdout.write(`\n${reportMd}`);
  } finally {
    if (!args.keepData) {
      await rm(workspaceDir, { recursive: true, force: true });
    }
  }
}

await main();
