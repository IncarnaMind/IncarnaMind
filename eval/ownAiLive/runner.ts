import { constants as fsConstants } from "node:fs";
import { access, chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppHost } from "./appHost";
import { type LiveProgramId, PROGRAM_SPECS, type ProgramSpec, TEST_DOCUMENTS } from "./fixtures";
import type { LiveConversationMode } from "./hostTypes";
import { runNoteSequence } from "./noteSession";
import { openSourceHost } from "./sourceHost";
import { runStandaloneSequence } from "./standalone";
import { countRawAskFrames, type LiveReport, writeReportFiles } from "./table";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const WIRE_TAP = join(HERE, "wireTap.mjs");
const DRY_RUN_FAKE = join(HERE, "dryRunFake.mjs");

export interface ParsedCliArgs {
  appPath?: string;
  dataDir?: string;
  home?: string;
  programBin?: string;
  command?: string;
  mode?: LiveConversationMode;
  asksOut?: string;
  outDir?: string;
  conversationFiles: boolean;
  dryRun: boolean;
  timeoutSec: number;
  help: boolean;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const out: ParsedCliArgs = {
    conversationFiles: false,
    dryRun: false,
    timeoutSec: 300,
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
    else if (arg === "--conversation-files") out.conversationFiles = true;
    else if (arg === "--app") out.appPath = next();
    else if (arg === "--data-dir") out.dataDir = next();
    else if (arg === "--home") out.home = next();
    else if (arg === "--program-bin") out.programBin = next();
    else if (arg === "--command") out.command = next();
    else if (arg === "--mode") {
      const value = next();
      if (value !== "asks" && value !== "acts") {
        throw new Error(`--mode must be "asks" or "acts" (got "${value}")`);
      }
      out.mode = value;
    } else if (arg === "--asks-out") out.asksOut = next();
    else if (arg === "--out-dir") out.outDir = next();
    else if (arg === "--timeout-s") {
      const parsed = Number(next());
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error("--timeout-s must be a positive number");
      }
      out.timeoutSec = parsed;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return out;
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

async function isRunnable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveBinaryOnPath(names: readonly string[]): Promise<string | null> {
  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const name of names) {
    if (isAbsolute(name) && (await isRunnable(name))) return name;
    for (const dir of pathDirs) {
      const candidate = join(dir, name);
      if (await isRunnable(candidate)) return candidate;
    }
  }
  return null;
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
  const esc = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const script = [
    "#!/bin/sh",
    `exec ${esc(process.execPath)} ${esc(WIRE_TAP)} --tap-config ${esc(tapConfigPath)} "$@"`,
    "",
  ].join("\n");
  await writeFile(shimPath, script, "utf8");
  await chmod(shimPath, 0o755);
  return shimPath;
}

function usageText(spec: ProgramSpec): string {
  const extra =
    spec.id === "custom-acp"
      ? "  --command <cmd>     Full custom ACP command line (required unless --dry-run)\n"
      : `  --program-bin <bin> Explicit path to ${spec.binaryName} (default: found on PATH)\n`;
  return [
    `Live verification script for ${spec.title} (${spec.id})`,
    "",
    "Options:",
    "  --app <path>        Path to a built Electron app (.app, executable, or out/ dir); omit to run from source",
    "  --data-dir <path>   Temporary IncarnaMind data folder (default: fresh folder in tmpdir)",
    "  --home <path>       HOME passed ONLY into the program's env; never read by this script (required unless --dry-run)",
    extra.trimEnd(),
    "  --mode <asks|acts>  Conversation permission mode before the first request (asks=Asks first, acts=On its own)",
    "  --out-dir <path>    Directory for report.md, report.json, and raw-asks.jsonl (default: <data-dir>/report)",
    "  --asks-out <path>   JSONL file for raw ACP session/request_permission wire frames",
    "  --timeout-s <sec>   Per-request timeout in seconds (default: 300)",
    "  --conversation-files  Mirror reachable Documents and other Notes into library/ instead of reading Tools",
    "  --dry-run           Run end-to-end against eval/ownAiLive/dryRunFake.mjs with a temporary empty HOME",
    "  --help              Show this help",
  ].join("\n");
}

export async function runOwnAiLive(
  programId: LiveProgramId,
  argv: readonly string[] = process.argv.slice(2),
): Promise<LiveReport | null> {
  const spec = PROGRAM_SPECS[programId];
  const args = parseCliArgs(argv);
  if (args.help) {
    process.stdout.write(`${usageText(spec)}\n`);
    return null;
  }

  const startedAt = new Date().toISOString();
  const baseTemp = await mkdtemp(join(tmpdir(), `incarnamind-live-${spec.id}-`));
  const dataDir = args.dataDir ? resolve(args.dataDir) : join(baseTemp, "data");
  const appHome = join(dataDir, "app-home");
  const outDir = args.outDir ? resolve(args.outDir) : join(dataDir, "report");
  const asksOut = args.asksOut ? resolve(args.asksOut) : join(outDir, "raw-asks.jsonl");
  const metricsOut = join(outDir, "tap-metrics.jsonl");
  const tapBinDir = join(dataDir, "tap-bin");
  const docsDir = join(dataDir, "fixture-docs");

  // Program HOME is passed ONLY to the target program's env; this script never reads it.
  let programHome: string;
  if (args.home) {
    programHome = resolve(args.home);
  } else if (args.dryRun) {
    programHome = join(baseTemp, "dry-run-home");
    await mkdir(programHome, { recursive: true });
  } else {
    throw new Error(
      `--home <path> is required for real runs (or pass --dry-run to test with a scripted fake).\n\n${usageText(spec)}`,
    );
  }

  await Promise.all([
    mkdir(dataDir, { recursive: true }),
    mkdir(appHome, { recursive: true }),
    mkdir(outDir, { recursive: true }),
    mkdir(tapBinDir, { recursive: true }),
    mkdir(docsDir, { recursive: true }),
  ]);

  const docPaths: string[] = [];
  for (const doc of TEST_DOCUMENTS) {
    const filePath = join(docsDir, doc.filename);
    await writeFile(filePath, doc.content, "utf8");
    docPaths.push(filePath);
  }

  let targetCommand: string;
  let prefixArgs: string[] = [];
  let standaloneArgs: readonly string[] = spec.acpArgs;

  if (args.dryRun) {
    targetCommand = process.execPath;
    prefixArgs = [DRY_RUN_FAKE];
    if (spec.id === "custom-acp") standaloneArgs = [];
  } else if (spec.id === "custom-acp") {
    if (!args.command) {
      throw new Error(`custom-acp requires --command "<binary> [args...]" (or --dry-run).`);
    }
    const tokens = splitCommandLine(args.command);
    const [cmd, ...rest] = tokens;
    if (!cmd) throw new Error("--command cannot be empty");
    targetCommand = cmd;
    prefixArgs = rest;
    standaloneArgs = [];
  } else if (args.programBin) {
    targetCommand = resolve(args.programBin);
    if (!(await isRunnable(targetCommand))) {
      throw new Error(`--program-bin is not executable: ${targetCommand}`);
    }
  } else {
    const candidates = [spec.binaryName, ...(spec.altBinaryNames ?? [])].filter(Boolean);
    const found = await resolveBinaryOnPath(candidates);
    if (!found) {
      throw new Error(
        `Could not find ${candidates.join(" or ")} on PATH. Pass --program-bin <path> or --dry-run.`,
      );
    }
    targetCommand = found;
  }

  const tapConfigPath = join(dataDir, "tap-config.json");
  await writeFile(
    tapConfigPath,
    `${JSON.stringify(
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
    )}\n`,
    "utf8",
  );

  const primaryShimName = spec.binaryName || "custom-acp-tap";
  const tapShimPath = await writeTapShim(tapBinDir, primaryShimName, tapConfigPath);
  for (const alt of spec.altBinaryNames ?? []) {
    await writeTapShim(tapBinDir, alt, tapConfigPath);
  }

  const timeoutMs = Math.round(args.timeoutSec * 1000);
  const host = args.appPath
    ? await openAppHost({
        appPath: args.appPath,
        spec,
        dataDir,
        appHome,
        tapBinDir,
        tapCommand: tapShimPath,
        ...(args.conversationFiles ? { conversationFiles: true } : {}),
      })
    : await openSourceHost({
        spec,
        dataDir,
        appHome,
        tapCommand: tapShimPath,
        timeoutMs,
        ...(args.conversationFiles ? { conversationFiles: true } : {}),
      });

  let noteRows = [];
  try {
    noteRows = await runNoteSequence({
      host,
      spec,
      docPaths,
      customAcpCommand: spec.id === "custom-acp" ? tapShimPath : undefined,
      ...(args.mode ? { mode: args.mode } : {}),
      timeoutMs,
    });
  } finally {
    await host.close();
  }

  const standaloneRows = await runStandaloneSequence({
    tapCommand: tapShimPath,
    acpArgs: standaloneArgs,
    docsDir,
    timeoutMs,
  });

  const finishedAt = new Date().toISOString();
  const rawAskFrameCount = await countRawAskFrames(asksOut);
  const report: LiveReport = {
    program: spec.id,
    title: spec.title,
    host: args.appPath ? "app" : "source",
    dryRun: args.dryRun,
    startedAt,
    finishedAt,
    asksOut,
    rawAskFrameCount,
    rows: [...noteRows, ...standaloneRows],
  };

  const markdown = await writeReportFiles(outDir, report);
  process.stdout.write(`\n${markdown}`);
  return report;
}
