/**
 * Real-AI Check stress & accuracy benchmark (#4226).
 *
 * Drives the built Electron app via Playwright with a real own-AI program (default: Goose on
 * DeepSeek `deepseek-flash`, or any ACP program via --program / --home) and compares time to
 * first Mark, total time, steps, memory, and ground-truth Mark accuracy against running the same
 * Check request in the program standalone.
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "@playwright/test";
import crossSpawn from "cross-spawn";
import * as Y from "yjs";
import type {
  AgentClientId,
  AgentPairing,
  Document,
  NoteAnswer,
  NoteRequestStart,
  NoteTurnEvent,
} from "../../src/core/api";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { readClaimCheck } from "../../src/shared/claimChecks";
import { isCheckKey } from "../../src/shared/markKeys";
import { type LiveProgramId, PROGRAM_SPECS } from "../ownAiLive/fixtures";
import {
  buildReferenceCorpus,
  buildTruthNote,
  sampleProcessTreeMemory,
  type TruthSentence,
} from "./fixtures";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..");
const WIRE_TAP = resolve(REPO_ROOT, "eval", "ownAiLive", "wireTap.mjs");
const TMP_ROOT = resolve(REPO_ROOT, "eval", "results", "tmp");

interface CliArgs {
  program: LiveProgramId;
  programBin?: string;
  home?: string;
  appPath: string;
  outDir: string;
  sizes: number[];
  repeats: number;
  langs: ("en" | "zh-CN")[];
  timeoutSec: number;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const out: CliArgs = {
    program: "goose",
    appPath: REPO_ROOT,
    outDir: resolve(REPO_ROOT, "eval", "results", "live-check"),
    sizes: [10, 30],
    repeats: 1,
    langs: ["en", "zh-CN"],
    timeoutSec: 300,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return val;
    };
    if (arg === "--program") out.program = next() as LiveProgramId;
    else if (arg === "--program-bin") out.programBin = next();
    else if (arg === "--home") out.home = next();
    else if (arg === "--app") out.appPath = next();
    else if (arg === "--out-dir") out.outDir = next();
    else if (arg === "--sizes") {
      out.sizes = next()
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
    } else if (arg === "--repeats") out.repeats = Number(next());
    else if (arg === "--langs") {
      out.langs = next()
        .split(",")
        .map((s) => (s.trim().startsWith("zh") ? "zh-CN" : "en"));
    } else if (arg === "--timeout-s") out.timeoutSec = Number(next());
    else throw new Error(`Unknown option: ${arg}`);
  }
  return out;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function resolveBinaryOnPath(names: readonly string[]): Promise<string | null> {
  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const name of names) {
    if (isAbsolute(name) && existsSync(name)) return name;
    for (const dir of pathDirs) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

async function writeTapShim(
  tapBinDir: string,
  shimName: string,
  tapConfigPath: string,
): Promise<string> {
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

async function resolveAppTarget(
  appPath: string,
): Promise<{ executablePath?: string; entryArgs: string[] }> {
  const full = resolve(appPath);
  const info = await stat(full);
  if (info.isDirectory()) {
    if (full.endsWith(".app")) {
      const macosDir = join(full, "Contents", "MacOS");
      const entries = await readdir(macosDir);
      const preferred =
        entries.find((n) => n === "IncarnaMind") ?? entries.find((n) => !n.startsWith("."));
      if (!preferred) throw new Error(`No executable inside ${macosDir}`);
      return { executablePath: join(macosDir, preferred), entryArgs: [] };
    }
    if (existsSync(join(full, "out/main/index.js"))) return { entryArgs: [full] };
    if (existsSync(join(full, "main/index.js"))) {
      const parent = dirname(full);
      if (basename(full) === "out" && existsSync(join(parent, "package.json"))) {
        return { entryArgs: [parent] };
      }
      return { entryArgs: [join(full, "main/index.js")] };
    }
    throw new Error(`Unsupported app directory: ${full}`);
  }
  return { executablePath: full, entryArgs: [] };
}

interface MarkAccuracy {
  totalTruth: number;
  markedTotal: number;
  exactMatches: number;
  wrongAsRight: number;
  byResult: Record<string, number>;
  wrongAsRightDetails: { sentence: string; expected: string; actual: string }[];
}

function inspectSnapshotMarks(state: Uint8Array, truth: readonly TruthSentence[]): MarkAccuracy {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const frag = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const sentenceMarks: { text: string; check: string }[] = [];

  const walk = (node: unknown) => {
    if (node instanceof Y.XmlElement) {
      if (node.nodeName === "paragraph") {
        let text = "";
        let foundCheck: string | null = null;
        for (const child of node.toArray()) {
          if (child instanceof Y.XmlText) {
            const deltas = child.toDelta() as Array<{
              insert?: unknown;
              attributes?: Record<string, unknown>;
            }>;
            for (const d of deltas) {
              if (typeof d.insert === "string") text += d.insert;
              if (d.attributes) {
                for (const [k, v] of Object.entries(d.attributes)) {
                  if (!isCheckKey(k)) continue;
                  const parsed = readClaimCheck(v);
                  if (parsed) {
                    if (parsed.state === "unsupported" && parsed.unsupported?.word === "own-view") {
                      foundCheck = "own-view";
                    } else if (
                      parsed.state === "unsupported" &&
                      (parsed.unsupported?.word === "not-found" || !parsed.evidence)
                    ) {
                      foundCheck = "not-found";
                    } else {
                      foundCheck = parsed.state ?? "unknown";
                    }
                  } else if (v && typeof v === "object") {
                    const obj = v as { result?: string; state?: string };
                    foundCheck = obj.result ?? obj.state ?? "unknown";
                  }
                }
              }
            }
          }
        }
        if (text.trim()) {
          sentenceMarks.push({ text: text.trim(), check: foundCheck ?? "unmarked" });
        }
      } else {
        for (const child of node.toArray()) walk(child);
      }
    }
  };
  for (const child of frag.toArray()) walk(child);
  doc.destroy();

  const byResult: Record<string, number> = {};
  let markedTotal = 0;
  let exactMatches = 0;
  let wrongAsRight = 0;
  const wrongAsRightDetails: { sentence: string; expected: string; actual: string }[] = [];

  for (const t of truth) {
    const matched = sentenceMarks.find((s) => s.text.includes(t.text.slice(0, 30)));
    const actual = matched?.check ?? "unmarked";
    byResult[actual] = (byResult[actual] ?? 0) + 1;
    if (actual !== "unmarked" && actual !== "checking") markedTotal += 1;

    const isExpectedSupported = t.expected === "supported";
    const isActualSupported = actual === "supported";
    if (isActualSupported && (t.expected === "contradicted" || t.expected === "not-found")) {
      wrongAsRight += 1;
      wrongAsRightDetails.push({
        sentence: t.text.slice(0, 80),
        expected: t.expected,
        actual,
      });
    }
    if (actual === t.expected) {
      exactMatches += 1;
    }
    void isExpectedSupported;
  }

  return {
    totalTruth: truth.length,
    markedTotal,
    exactMatches,
    wrongAsRight,
    byResult,
    wrongAsRightDetails,
  };
}

interface StandaloneResult {
  firstWordsSec: number | null;
  totalSec: number;
  toolCalls: number;
  asks: number;
  error: string | null;
}

async function runStandaloneCheck(
  tapCommand: string,
  acpArgs: readonly string[],
  workDir: string,
  prompt: string,
  timeoutMs: number,
): Promise<StandaloneResult> {
  const startedAt = Date.now();
  let firstWordsSec: number | null = null;
  let toolCalls = 0;
  let asks = 0;

  return new Promise<StandaloneResult>((resolveResult) => {
    const child = crossSpawn(tapCommand, [...acpArgs], {
      cwd: workDir,
      env: { ...process.env, INCARNAMIND_LIVE_TAP_MODE: "standalone" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let nextId = 1;
    const pending = new Map<string, (res: Record<string, unknown>) => void>();
    let finished = false;
    const finish = (error: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      resolveResult({
        firstWordsSec,
        totalSec: (Date.now() - startedAt) / 1000,
        toolCalls,
        asks,
        error,
      });
    };
    const timer = setTimeout(() => finish(`Timed out after ${timeoutMs / 1000}s`), timeoutMs);

    const send = (msg: unknown) => {
      if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify(msg)}\n`);
    };
    const request = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolveReq) => {
        const id = String(nextId++);
        pending.set(id, resolveReq);
        send({ jsonrpc: "2.0", id, method, params });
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
            const msg = JSON.parse(line) as {
              id?: string | number;
              method?: string;
              params?: Record<string, unknown>;
              result?: Record<string, unknown>;
              error?: { message?: string };
            };
            if (msg.method === "session/request_permission" && msg.id !== undefined) {
              asks += 1;
              const opts = Array.isArray(msg.params?.options)
                ? (msg.params?.options as Array<{ kind?: string; optionId?: string }>)
                : [];
              const allowOnce = opts.find((o) => o.kind === "allow_once");
              send({
                jsonrpc: "2.0",
                id: msg.id,
                result: allowOnce?.optionId
                  ? { outcome: { outcome: "selected", optionId: allowOnce.optionId } }
                  : { outcome: { outcome: "cancelled" } },
              });
            } else if (msg.method === "session/update") {
              const upd = (msg.params?.update ?? {}) as {
                sessionUpdate?: string;
                content?: { text?: string };
              };
              if (upd.sessionUpdate === "agent_message_chunk" && upd.content?.text?.trim()) {
                if (firstWordsSec === null) firstWordsSec = (Date.now() - startedAt) / 1000;
              } else if (upd.sessionUpdate === "tool_call") {
                toolCalls += 1;
              }
            } else if (msg.id !== undefined) {
              const cb = pending.get(String(msg.id));
              if (cb) {
                pending.delete(String(msg.id));
                cb(msg.error ? { __error: msg.error.message ?? "RPC error" } : (msg.result ?? {}));
              }
            }
          } catch {
            // ignore non-JSON
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    child.on("error", (err) => finish(`Spawn error: ${err.message}`));

    void (async () => {
      try {
        const init = await request("initialize", {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: "incarnamind-stress", version: "1.0.0" },
        });
        if (init.__error) return finish(String(init.__error));
        const sess = await request("session/new", { cwd: workDir, mcpServers: [] });
        if (sess.__error || typeof sess.sessionId !== "string") {
          return finish(String(sess.__error ?? "No sessionId"));
        }
        const promptRes = await request("session/prompt", {
          sessionId: sess.sessionId,
          prompt: [{ type: "text", text: prompt }],
        });
        if (promptRes.__error) return finish(String(promptRes.__error));
        if (promptRes.stopReason === "cancelled") return finish("Standalone prompt cancelled");
        finish(null);
      } catch (err) {
        finish(err instanceof Error ? err.message : String(err));
      }
    })();
  });
}

interface LiveCheckRow {
  size: number;
  lang: "en" | "zh-CN";
  run: number;
  inAppFirstMarkSec: number | null;
  inAppTotalSec: number;
  inAppSteps: number;
  inAppAsks: number;
  inAppMemoryMb: number;
  inAppError: string | null;
  accuracy: MarkAccuracy;
  standaloneFirstWordsSec: number | null;
  standaloneTotalSec: number;
  standaloneToolCalls: number;
  standaloneError: string | null;
  slowerThanStandalone: boolean | null;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const spec = PROGRAM_SPECS[args.program];
  if (!args.home) {
    throw new Error("--home <path> is required (passed only into the target program env).");
  }
  await mkdir(TMP_ROOT, { recursive: true });
  await mkdir(args.outDir, { recursive: true });

  const targetCommand =
    args.programBin ??
    (await resolveBinaryOnPath([spec.binaryName, ...(spec.altBinaryNames ?? [])].filter(Boolean)));
  if (!targetCommand) {
    throw new Error(`Could not find ${spec.binaryName} on PATH.`);
  }

  const rows: LiveCheckRow[] = [];
  const timeoutMs = args.timeoutSec * 1000;
  const reportJsonPath = join(args.outDir, "live-report.json");
  const reportMdPath = join(args.outDir, "live-report.md");
  const persistReport = async () => {
    await writeFile(reportJsonPath, `${JSON.stringify(rows, null, 2)}\n`, "utf8");
    const mdLines = [
      `# Real-AI Check Benchmark (${spec.title})`,
      "",
      "| Size | Lang | Run | In-App TTFM (s) | In-App Total (s) | Steps | Asks | Marks | Exact | Wrong-as-Right | RSS (MB) | Standalone Total (s) | In-App vs Standalone (two workflows) | Error |",
      "|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|",
      ...rows.map(
        (r) =>
          `| ${r.size} | ${r.lang} | ${r.run} | ${r.inAppFirstMarkSec?.toFixed(1) ?? "—"} | ${r.inAppTotalSec.toFixed(1)} | ${r.inAppSteps} | ${r.inAppAsks} | ${r.accuracy.markedTotal}/${r.accuracy.totalTruth} | ${r.accuracy.exactMatches} | ${r.accuracy.wrongAsRight} | ${r.inAppMemoryMb} | ${r.standaloneTotalSec.toFixed(1)} | ${r.slowerThanStandalone === null ? "not comparable" : r.slowerThanStandalone ? "slower" : "faster/equal"} | ${r.inAppError ?? r.standaloneError ?? "—"} |`,
      ),
      "",
    ];
    await writeFile(reportMdPath, mdLines.join("\n"), "utf8");
    return mdLines;
  };

  for (const lang of args.langs) {
    for (const size of args.sizes) {
      const repeatCount = size === 30 ? args.repeats : 1;
      for (let run = 1; run <= repeatCount; run += 1) {
        const workDir = await mkdtemp(join(TMP_ROOT, `live-check-${size}-${lang}-`));
        try {
          const dataDir = join(workDir, "data");
          const appHome = join(workDir, "app-home");
          const tapBinDir = join(workDir, "tap-bin");
          const docsDir = join(workDir, "docs");
          const asksOut = join(args.outDir, `asks-${size}-${lang}-r${run}.jsonl`);
          const metricsOut = join(args.outDir, `metrics-${size}-${lang}-r${run}.jsonl`);
          await Promise.all([
            mkdir(dataDir, { recursive: true }),
            mkdir(appHome, { recursive: true }),
            mkdir(tapBinDir, { recursive: true }),
            mkdir(docsDir, { recursive: true }),
          ]);

          const truth = buildTruthNote(size, lang);
          const corpusName = lang === "zh-CN" ? "港务总账2025.md" : "Maritime-Register-2025.md";
          const corpusPath = join(docsDir, corpusName);
          await writeFile(corpusPath, buildReferenceCorpus(lang, Math.max(size + 10, 40)), "utf8");
          const noteMarkdown = truth.map((t) => t.text).join("\n\n");
          await writeFile(join(docsDir, "Note-To-Check.md"), `${noteMarkdown}\n`, "utf8");

          const tapConfigPath = join(workDir, "tap-config.json");
          await writeFile(
            tapConfigPath,
            JSON.stringify({
              program: spec.id,
              command: targetCommand,
              prefixArgs: [],
              programHome: resolve(args.home),
              asksOut,
              metricsOut,
              mode: "note",
            }),
            "utf8",
          );
          const tapShim = await writeTapShim(tapBinDir, spec.binaryName, tapConfigPath);

          const target = await resolveAppTarget(args.appPath);
          const launchEnv: Record<string, string> = {};
          for (const [k, v] of Object.entries(process.env)) {
            if (v !== undefined) launchEnv[k] = v;
          }
          launchEnv.HOME = appHome;
          launchEnv.TMPDIR = TMP_ROOT;
          launchEnv.SHELL = "/usr/bin/false";
          launchEnv.PATH = `${tapBinDir}${delimiter}${launchEnv.PATH ?? ""}`;
          launchEnv.INCARNAMIND_DATA_DIR = dataDir;
          launchEnv.INCARNAMIND_TEST_NO_FOCUS = "1";
          launchEnv.INCARNAMIND_LIVE_TAP_MODE = "note";
          if (spec.testEnvVar) launchEnv[spec.testEnvVar] = tapShim;

          let inAppFirstMarkSec: number | null = null;
          let inAppTotalSec = 0;
          let inAppSteps = 0;
          let inAppAsks = 0;
          let inAppMemoryMb = 0;
          let inAppError: string | null = null;
          let accuracy: MarkAccuracy = {
            totalTruth: truth.length,
            markedTotal: 0,
            exactMatches: 0,
            wrongAsRight: 0,
            byResult: {},
            wrongAsRightDetails: [],
          };

          const app = await electron.launch({
            ...(target.executablePath ? { executablePath: target.executablePath } : {}),
            args: [
              "--use-mock-keychain",
              ...target.entryArgs,
              "-ApplePersistenceIgnoreState",
              "YES",
            ],
            env: launchEnv,
          });

          try {
            const page = await app.firstWindow();
            await page.waitForFunction(
              () => Boolean((globalThis as unknown as { incarnamind?: unknown }).incarnamind),
              { timeout: 60_000 },
            );
            const callBridge = async <T>(method: string, params: unknown[] = []): Promise<T> =>
              page.evaluate(
                async ({ m, a }) => {
                  const bridge = (
                    globalThis as unknown as {
                      incarnamind: Record<string, (...p: unknown[]) => Promise<unknown>>;
                    }
                  ).incarnamind;
                  return bridge[m]!(...a);
                },
                { m: method, a: params },
              ) as Promise<T>;

            const folder = await callBridge<{ id: string }>("createLibraryGroup", [
              { name: `Live Check ${size}`, description: "" },
            ]);
            const added = await callBridge<{ documents: { id: string }[] }>("addDocuments", [
              [corpusPath],
            ]);
            const docId = added.documents[0]!.id;
            // Wait for indexing
            const indexDeadline = Date.now() + 60_000;
            let docReady = false;
            while (Date.now() < indexDeadline) {
              const list = await callBridge<Document[]>("listDocuments");
              const found = list.find((d) => d.id === docId);
              if (found?.status === "ready") {
                docReady = true;
                break;
              }
              if (found?.status === "failed") {
                throw new Error("Reference document indexing failed");
              }
              await delay(100);
            }
            if (!docReady) {
              throw new Error("Reference document indexing timed out before Check started");
            }
            await callBridge("assignDocumentGroup", [docId, folder.id]);
            await callBridge("setAgentsEnabled", [true]);
            await callBridge("setOwnAiProgram", [spec.id as unknown as AgentClientId, true]);

            const mind = await callBridge<{ id: string }>("createMind", [
              { title: `Live Check ${size} (${lang})`, folderId: folder.id },
            ]);

            // Write the N ground-truth sentences into the Note via Yjs
            const ydoc = new Y.Doc();
            const frag = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
            for (const item of truth) {
              const p = new Y.XmlElement("paragraph");
              p.setAttribute("id", `sent-${item.index}`);
              p.insert(0, [new Y.XmlText(item.text)]);
              frag.insert(frag.length, [p]);
            }
            await page.evaluate(
              async ({ id, bytes }) => {
                const bridge = (
                  globalThis as unknown as {
                    incarnamind: {
                      applyMindUpdate(mindId: string, data: Uint8Array): Promise<void>;
                    };
                  }
                ).incarnamind;
                await bridge.applyMindUpdate(id, Uint8Array.from(bytes));
              },
              { id: mind.id, bytes: Array.from(Y.encodeStateAsUpdate(ydoc)) },
            );
            ydoc.destroy();

            // Wait for pairing to be ready
            let pairing: AgentPairing | undefined;
            const pairDeadline = Date.now() + 30_000;
            while (Date.now() < pairDeadline) {
              const agents = await callBridge<AgentPairing[]>("listNoteAgents", [mind.id]);
              pairing = agents.find((a) => a.client === spec.id) ?? agents[0];
              if (pairing) break;
              await delay(200);
            }
            if (!pairing) throw new Error(`No Note agent pairing available for ${spec.id}`);

            const prompt =
              lang === "zh-CN"
                ? "请对照共享文档核对这篇笔记里的每一句话（只做核对，不要修改笔记正文），完成后简短汇总统计。"
                : "Check every sentence in this Note against the shared Documents (check only, do not edit the Note text), then briefly report the counts.";

            const startedAt = Date.now();
            let activeTurnId: string | null = null;
            let activeConvId: string | null = null;
            const answeredIds = new Set<string>();
            let resolveTurn!: (ev: NoteTurnEvent) => void;
            const turnDone = new Promise<NoteTurnEvent>((r) => {
              resolveTurn = r;
            });

            await page.exposeFunction("__stressLiveTurn", (event: NoteTurnEvent) => {
              if (activeTurnId && event.turnId !== activeTurnId) return;
              for (const q of event.questions) {
                if (answeredIds.has(q.id)) continue;
                answeredIds.add(q.id);
                inAppAsks += 1;
                const ans: NoteAnswer = q.answers.includes("once")
                  ? "once"
                  : (q.answers[0] ?? "once");
                void callBridge("answerInNote", [event.conversationId, q.id, ans]).catch(() => {});
              }
              if (event.state !== "working") resolveTurn(event);
            });
            await page.evaluate(() => {
              const win = globalThis as unknown as {
                incarnamind: { on(name: string, fn: (p: unknown) => void): () => void };
                __stressLiveTurn: (p: unknown) => void;
              };
              win.incarnamind.on("agents.noteTurn", (payload) => win.__stressLiveTurn(payload));
            });

            const start = await callBridge<NoteRequestStart>("askInNote", [
              { mindId: mind.id, words: prompt, pairingId: pairing.id, conversationId: null },
            ]);
            if (start.kind !== "started") {
              inAppError = `askInNote returned ${start.kind}`;
            } else {
              activeTurnId = start.turnId;
              activeConvId = start.conversationId;

              // Poll Note snapshot for first Mark landing
              let polling = true;
              const pollMarks = (async () => {
                while (polling) {
                  try {
                    const snaps = await callBridge<Array<{ state: number[] }>>("readMindContents", [
                      [mind.id],
                    ]);
                    const firstSnap = snaps[0];
                    if (firstSnap) {
                      const acc = inspectSnapshotMarks(Uint8Array.from(firstSnap.state), truth);
                      if (acc.markedTotal > 0 && inAppFirstMarkSec === null) {
                        inAppFirstMarkSec = (Date.now() - startedAt) / 1000;
                      }
                    }
                  } catch {
                    // ignore while closing
                  }
                  await delay(300);
                }
              })();

              const now = await callBridge<NoteTurnEvent | null>("noteTurnNow", [activeConvId]);
              if (now && now.state !== "working") resolveTurn(now);

              const outcome = await Promise.race([
                turnDone,
                delay(timeoutMs).then(() => "timeout" as const),
              ]);
              polling = false;
              await pollMarks;

              if (outcome === "timeout") {
                inAppError = `Timed out after ${args.timeoutSec}s`;
              } else {
                inAppSteps = outcome.steps.length;
                if (outcome.state !== "landed") {
                  inAppError = `state=${outcome.state}${outcome.problem ? ` (${outcome.problem})` : ""}`;
                }
              }
            }

            inAppTotalSec = (Date.now() - startedAt) / 1000;
            const finalSnaps = await callBridge<Array<{ state: number[] }>>("readMindContents", [
              [mind.id],
            ]);
            if (finalSnaps[0]) {
              accuracy = inspectSnapshotMarks(Uint8Array.from(finalSnaps[0].state), truth);
            }
            inAppMemoryMb = sampleProcessTreeMemory(app.process().pid!).totalRssMb;
          } finally {
            await app.close().catch(() => {});
          }

          // Run standalone Goose baseline on the exact same Document and Note files
          const standalonePrompt =
            lang === "zh-CN"
              ? `请对照当前目录中的参考文档 ${corpusName}，逐句核对 Note-To-Check.md 中的全部 ${size} 句话。对每句话给出判断（有依据 / 与文档矛盾 / 未找到 / 作者的判断），并在最后汇总各类数量。`
              : `Compare every one of the ${size} sentences in Note-To-Check.md against the reference file ${corpusName} in this folder. Give a verdict for each sentence (supported, contradicted, not found, or own view) and summarize the counts at the end.`;

          const standalone = await runStandaloneCheck(
            tapShim,
            spec.acpArgs,
            docsDir,
            standalonePrompt,
            timeoutMs,
          );

          const row: LiveCheckRow = {
            size,
            lang,
            run,
            inAppFirstMarkSec,
            inAppTotalSec,
            inAppSteps,
            inAppAsks,
            inAppMemoryMb,
            inAppError,
            accuracy,
            standaloneFirstWordsSec: standalone.firstWordsSec,
            standaloneTotalSec: standalone.totalSec,
            standaloneToolCalls: standalone.toolCalls,
            standaloneError: standalone.error,
            slowerThanStandalone:
              inAppError === null && standalone.error === null
                ? inAppTotalSec > standalone.totalSec
                : null,
          };
          rows.push(row);
          await persistReport();
          const ttfmLabel =
            row.inAppFirstMarkSec !== null ? row.inAppFirstMarkSec.toFixed(1) : "n/a";
          process.stdout.write(
            `[live-check] size=${size} lang=${lang} run=${run}: inApp=${inAppTotalSec.toFixed(1)}s (TTFM=${ttfmLabel}s, marks=${accuracy.markedTotal}/${size}, exact=${accuracy.exactMatches}, wrongAsRight=${accuracy.wrongAsRight}, mem=${inAppMemoryMb}MB) vs standalone=${standalone.totalSec.toFixed(1)}s\n`,
          );
        } catch (err) {
          rows.push({
            size,
            lang,
            run,
            inAppFirstMarkSec: null,
            inAppTotalSec: 0,
            inAppSteps: 0,
            inAppAsks: 0,
            inAppMemoryMb: 0,
            inAppError: err instanceof Error ? err.message : String(err),
            accuracy: {
              totalTruth: size,
              markedTotal: 0,
              exactMatches: 0,
              wrongAsRight: 0,
              byResult: {},
              wrongAsRightDetails: [],
            },
            standaloneFirstWordsSec: null,
            standaloneTotalSec: 0,
            standaloneToolCalls: 0,
            standaloneError: null,
            slowerThanStandalone: null,
          });
          await persistReport();
        } finally {
          await rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
  }

  const mdLines = await persistReport();
  process.stdout.write(`\n${mdLines.join("\n")}\n`);
  const anyCompleted = rows.some((r) => r.inAppError === null);
  process.exit(anyCompleted ? 0 : 1);
}

await main();
