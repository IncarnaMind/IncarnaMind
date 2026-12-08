import { constants as fsConstants } from "node:fs";
import { access, chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import crossSpawn from "cross-spawn";
import { openAppHost } from "../../../eval/ownAiLive/appHost";
import { type LiveProgramId, PROGRAM_SPECS } from "../../../eval/ownAiLive/fixtures";
import {
  buildAcceptProposalsUpdate,
  inspectNoteSnapshot,
} from "../../../eval/ownAiLive/noteInspect";
import type { NoteAnswer, NoteQuestion, NoteTurnEvent } from "../../../src/core/api";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const STRESS_TMP_ROOT = resolve(REPO_ROOT, "eval/results/stress-meetings-tmp");
const WIRE_TAP = resolve(REPO_ROOT, "eval/ownAiLive/wireTap.mjs");
const DRY_RUN_FAKE = resolve(REPO_ROOT, "eval/ownAiLive/dryRunFake.mjs");

interface MeetingFillCase {
  id: string;
  label: string;
  filename: string;
  vtt: string;
  notePrompt: string;
  standalonePrompt: string;
}

function vttTime(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rem = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(rem).padStart(3, "0")}`;
}

function buildVtt(
  cues: readonly { startMs: number; endMs: number; speaker: string; text: string }[],
): string {
  const parts = ["WEBVTT", ""];
  for (const c of cues) {
    parts.push(
      `${vttTime(c.startMs)} --> ${vttTime(c.endMs)}`,
      `<v ${c.speaker}>${c.text}</v>`,
      "",
    );
  }
  return parts.join("\n");
}

function buildLong60mVtt(): string {
  const topics = [
    [
      "Them",
      "Warehouse utilization in Seattle reached 92% during peak season with 14,200 pallets stored.",
    ],
    [
      "Me",
      "Let us confirm overflow rack capacity before October starts and cap surcharges at 4.5%.",
    ],
    [
      "Them",
      "Rotterdam solar roof upgrade cut grid electricity consumption by 22% since August 14.",
    ],
    [
      "Me",
      "Please attach the updated Rotterdam utility reconciliation to the Q4 board pack by Friday.",
    ],
    ["Them", "Cold-chain freight revenue grew 11.5% year over year to $19.6 million in Q3."],
    [
      "Me",
      "Agreed. Keep Singapore customs clearance average under 14 hours and report any exception weekly.",
    ],
  ] as const;
  const cues: { startMs: number; endMs: number; speaker: string; text: string }[] = [];
  for (let i = 0; i < 240; i++) {
    const startMs = i * 15_000;
    const endMs = startMs + 12_000;
    const entry = topics[i % topics.length];
    if (!entry) continue;
    const minute = Math.floor(startMs / 60_000);
    cues.push({
      startMs,
      endMs,
      speaker: entry[0],
      text: `[Min ${minute}] Segment ${i + 1}: ${entry[1]}`,
    });
  }
  return buildVtt(cues);
}

const CASES: readonly MeetingFillCase[] = [
  {
    id: "short-en",
    label: "Short meeting (en)",
    filename: "Meeting-Q3-Review-EN.vtt",
    vtt: buildVtt([
      {
        startMs: 0,
        endMs: 12_000,
        speaker: "Them",
        text: "Thanks for joining the Q3 review. Revenue reached $48.2 million, up 11.5% year over year.",
      },
      {
        startMs: 14_000,
        endMs: 26_000,
        speaker: "Me",
        text: "Good to hear. What happened with our cold-chain operating margin in Rotterdam?",
      },
      {
        startMs: 28_000,
        endMs: 42_000,
        speaker: "Them",
        text: "Operating margin rose to 18.4% after the Rotterdam solar roof upgrade cut electricity use by 22%.",
      },
      {
        startMs: 44_000,
        endMs: 58_000,
        speaker: "Me",
        text: "Agreed on holding the 3.25x leverage limit. Please send the signed compliance certificate by Friday.",
      },
    ]),
    notePrompt:
      "Fill this meeting Note from the shared Transcript Document (Meeting-Q3-Review-EN): write a concise Summary, Key Figures, Decisions, and Action Items directly into this Note with Citations to the Transcript.",
    standalonePrompt:
      "Read Meeting-Q3-Review-EN.vtt in this folder and write concise meeting notes (Summary, Key Figures, Decisions, Action Items) citing the timestamps.",
  },
  {
    id: "short-zh",
    label: "Short meeting (zh-CN)",
    filename: "Meeting-Q3-Review-ZH.vtt",
    vtt: buildVtt([
      {
        startMs: 0,
        endMs: 12_000,
        speaker: "对方",
        text: "谢谢抽出时间参加第三季度评审。本季度总营收达到 4,820 万美元，同比增长 11.5%。",
      },
      {
        startMs: 14_000,
        endMs: 26_000,
        speaker: "我",
        text: "很好。鹿特丹中心的冷链营业利润率目前情况如何？",
      },
      {
        startMs: 28_000,
        endMs: 42_000,
        speaker: "对方",
        text: "鹿特丹完成屋顶光伏改造后用电量下降 22%，营业利润率提升到 18.4%。",
      },
      {
        startMs: 44_000,
        endMs: 58_000,
        speaker: "我",
        text: "同意保持年底 3.25 倍杠杆上限。请周五前把签署后的合规证明发给我。",
      },
    ]),
    notePrompt:
      "请根据共享的会议转写稿（Meeting-Q3-Review-ZH）整理这篇笔记：直接写入摘要、关键数据、决议和待办事项，并为每条要点附带转写稿引用。",
    standalonePrompt:
      "请阅读当前文件夹中的 Meeting-Q3-Review-ZH.vtt，整理简明的会议纪要（摘要、关键数据、决议、待办事项）并注明对应时间戳。",
  },
  {
    id: "short-mixed",
    label: "Short meeting (en+zh mixed)",
    filename: "Meeting-Mixed-Lang.vtt",
    vtt: buildVtt([
      {
        startMs: 0,
        endMs: 12_000,
        speaker: "Them",
        text: "Let us lock the Singapore warehouse expansion timeline for Q4 with a $6.0 million cap.",
      },
      {
        startMs: 14_000,
        endMs: 26_000,
        speaker: "Me",
        text: "确认一下预算，新加坡仓库扩建总预算控制在 600 万美元以内，首付比例 10%。",
      },
      {
        startMs: 28_000,
        endMs: 42_000,
        speaker: "Them",
        text: "Agreed. Vendor contracts will be finalized on November 12 after legal sign-off.",
      },
      {
        startMs: 44_000,
        endMs: 58_000,
        speaker: "Me",
        text: "好的，法务团队周四前会完成合同审核并发送最终版本。",
      },
    ]),
    notePrompt:
      "Fill this meeting Note from the shared bilingual Transcript (Meeting-Mixed-Lang): summarize the key points, budget terms, decisions, and action items directly into this Note with Citations.",
    standalonePrompt:
      "Read Meeting-Mixed-Lang.vtt in this folder and write concise meeting notes covering budget terms, decisions, and action items with timestamps.",
  },
  {
    id: "long-60m-en",
    label: "60-minute meeting (en)",
    filename: "Meeting-60min-Operations-EN.vtt",
    vtt: buildLong60mVtt(),
    notePrompt:
      "Fill this meeting Note from the full 60-minute Transcript (Meeting-60min-Operations-EN): write an executive Summary, Key Operational Metrics across Seattle/Rotterdam/Singapore, Decisions, and Action Items directly into this Note with Citations.",
    standalonePrompt:
      "Read Meeting-60min-Operations-EN.vtt in this folder and write concise meeting notes (Summary, Key Operational Metrics across Seattle/Rotterdam/Singapore, Decisions, Action Items) citing timestamps.",
  },
];

interface ParsedArgs {
  program: LiveProgramId;
  home?: string;
  dataDir?: string;
  outDir?: string;
  appPath: string;
  runs: number;
  timeoutSec: number;
  caseIds: string[];
  dryRun: boolean;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const out: ParsedArgs = {
    program: "goose",
    appPath: REPO_ROOT,
    runs: 1,
    timeoutSec: 240,
    caseIds: CASES.map((c) => c.id),
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) throw new Error(`Missing value for ${a}`);
      i++;
      return v;
    };
    if (a === "--program") out.program = next() as LiveProgramId;
    else if (a === "--home") out.home = next();
    else if (a === "--data-dir") out.dataDir = next();
    else if (a === "--out-dir") out.outDir = next();
    else if (a === "--app") out.appPath = next();
    else if (a === "--runs") out.runs = Math.max(1, Number(next()));
    else if (a === "--timeout-s") out.timeoutSec = Math.max(30, Number(next()));
    else if (a === "--cases") out.caseIds = next().split(",").filter(Boolean);
    else if (a === "--dry-run") out.dryRun = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

async function resolveBin(names: readonly string[]): Promise<string | null> {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const name of names) {
    if (isAbsolute(name)) {
      try {
        await access(name, fsConstants.X_OK);
        return name;
      } catch {
        continue;
      }
    }
    for (const dir of dirs) {
      const cand = join(dir, name);
      try {
        await access(cand, fsConstants.X_OK);
        return cand;
      } catch {}
    }
  }
  return null;
}

async function writeTapShim(dir: string, name: string, configPath: string): Promise<string> {
  const shim = join(dir, name);
  const esc = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
  const script = [
    "#!/bin/sh",
    "set +x",
    "unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME",
    "export GOOSE_DISABLE_KEYRING=1",
    `exec ${esc(process.execPath)} ${esc(WIRE_TAP)} --tap-config ${esc(configPath)} "$@"`,
    "",
  ].join("\n");
  await writeFile(shim, script, "utf8");
  await chmod(shim, 0o755);
  return shim;
}

function chooseAllowOnce(q: NoteQuestion): NoteAnswer {
  if (q.answers.includes("once")) return "once";
  return q.answers[0] ?? "once";
}

async function runStandaloneAcp(
  command: string,
  args: readonly string[],
  cwd: string,
  prompt: string,
  timeoutMs: number,
): Promise<{
  firstWordsSec: number | null;
  totalSec: number;
  steps: number;
  asks: number;
  replyChars: number;
  error: string | null;
}> {
  const t0 = Date.now();
  let firstWordsSec: number | null = null;
  let steps = 0;
  let asks = 0;
  let reply = "";
  let error: string | null = null;

  const child = crossSpawn(command, [...args], {
    cwd,
    env: { ...process.env, INCARNAMIND_LIVE_TAP_MODE: "standalone" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let nextId = 1;
  const pending = new Map<
    string,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  let closedError: Error | null = null;
  const failAllPending = (err: Error) => {
    if (!closedError) closedError = err;
    for (const [id, slot] of pending) {
      pending.delete(id);
      slot.reject(err);
    }
  };
  child.on("error", (err) => {
    failAllPending(err instanceof Error ? err : new Error(String(err)));
  });
  child.on("exit", (code, signal) => {
    failAllPending(
      new Error(
        `Standalone process exited early (code=${code ?? "null"}, signal=${signal ?? "null"})`,
      ),
    );
  });
  let buf = "";

  const write = (msg: unknown) => {
    if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify(msg)}\n`);
  };

  child.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("{")) {
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.method === "session/request_permission" && msg.id !== undefined) {
            asks++;
            const params = (msg.params ?? {}) as Record<string, unknown>;
            const opts = Array.isArray(params.options)
              ? (params.options as Record<string, unknown>[])
              : [];
            const allow = opts.find(
              (o) => o.kind === "allow_once" && typeof o.optionId === "string",
            );
            write({
              jsonrpc: "2.0",
              id: msg.id,
              result: allow
                ? { outcome: { outcome: "selected", optionId: allow.optionId } }
                : { outcome: { outcome: "cancelled" } },
            });
          } else if (msg.method === "session/update") {
            const params = (msg.params ?? {}) as Record<string, unknown>;
            const upd = (params.update ?? {}) as Record<string, unknown>;
            if (upd.sessionUpdate === "tool_call") steps++;
            if (upd.sessionUpdate === "agent_message_chunk") {
              const content = (upd.content ?? {}) as Record<string, unknown>;
              const text = typeof content.text === "string" ? content.text : "";
              if (text.trim() && firstWordsSec === null) firstWordsSec = (Date.now() - t0) / 1000;
              reply += text;
            }
          } else if (msg.id !== undefined) {
            const slot = pending.get(String(msg.id));
            if (slot) {
              pending.delete(String(msg.id));
              if (msg.error) slot.reject(new Error(JSON.stringify(msg.error)));
              else slot.resolve((msg.result ?? {}) as Record<string, unknown>);
            }
          }
        } catch {
          // ignore non-json
        }
      }
      nl = buf.indexOf("\n");
    }
  });

  const rpc = (method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (closedError) {
        reject(closedError);
        return;
      }
      const id = String(nextId++);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Standalone ${method} timed out`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      write({ jsonrpc: "2.0", id, method, params });
    });

  try {
    await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const created = await rpc("session/new", { cwd, mcpServers: [] });
    const sessionId = String(created.sessionId ?? "");
    await rpc("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] });
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  } finally {
    child.kill("SIGTERM");
  }

  return {
    firstWordsSec,
    totalSec: (Date.now() - t0) / 1000,
    steps,
    asks,
    replyChars: reply.length,
    error,
  };
}

interface ComparisonRow {
  caseId: string;
  label: string;
  run: number;
  mode: "note" | "standalone";
  firstWordsSec: number | null;
  totalSec: number;
  steps: number;
  asks: number;
  noteChars: number;
  citations: number;
  error: string | null;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const spec = PROGRAM_SPECS[args.program];
  await mkdir(STRESS_TMP_ROOT, { recursive: true });
  const tempRoot = await mkdtemp(join(STRESS_TMP_ROOT, `m7-${args.program}-`));
  const dataDir = args.dataDir ? resolve(args.dataDir) : join(tempRoot, "data");
  const appHome = join(dataDir, "app-home");
  const outDir = args.outDir
    ? resolve(args.outDir)
    : resolve(REPO_ROOT, "eval/results/stress-meetings-metrics/m7-goose");
  const tapBinDir = join(dataDir, "tap-bin");
  const docsDir = join(dataDir, "transcripts");
  const asksOut = join(outDir, "raw-asks.jsonl");
  const metricsOut = join(outDir, "tap-metrics.jsonl");

  const programHome = args.home
    ? resolve(args.home)
    : args.dryRun
      ? join(tempRoot, "dry-home")
      : "";
  if (!programHome) {
    throw new Error("--home <path> is required (or pass --dry-run).");
  }

  await Promise.all([
    mkdir(dataDir, { recursive: true }),
    mkdir(appHome, { recursive: true }),
    mkdir(outDir, { recursive: true }),
    mkdir(tapBinDir, { recursive: true }),
    mkdir(docsDir, { recursive: true }),
    mkdir(programHome, { recursive: true }),
  ]);

  let targetCommand: string;
  let prefixArgs: string[] = [];
  if (args.dryRun) {
    targetCommand = process.execPath;
    prefixArgs = [DRY_RUN_FAKE];
  } else {
    const found = await resolveBin([spec.binaryName, ...(spec.altBinaryNames ?? [])]);
    if (!found) throw new Error(`Could not find ${spec.binaryName} on PATH.`);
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
        asksOut,
        metricsOut,
        mode: "note",
      },
      null,
      2,
    )}\n`,
  );
  const tapShim = await writeTapShim(tapBinDir, spec.binaryName || "program-tap", tapConfigPath);

  const selected = CASES.filter((c) => args.caseIds.includes(c.id));
  const fileByCase = new Map<string, string>();
  for (const c of selected) {
    const p = join(docsDir, c.filename);
    await writeFile(p, c.vtt, "utf8");
    fileByCase.set(c.id, p);
  }

  const rows: ComparisonRow[] = [];
  const timeoutMs = args.timeoutSec * 1000;

  try {
    for (let runIdx = 1; runIdx <= args.runs; runIdx++) {
      // 1) IncarnaMind Note runs through real built Electron app
      const runDataDir = join(dataDir, `run-${runIdx}`);
      const runAppHome = join(appHome, `run-${runIdx}`);
      const host = await openAppHost({
        appPath: args.appPath,
        spec,
        dataDir: runDataDir,
        appHome: runAppHome,
        tapBinDir,
        tapCommand: tapShim,
      });
      try {
        const folderId = await host.createFolder("Meetings Benchmark");
        const allPaths = selected.map((c) => fileByCase.get(c.id) ?? "");
        const docIds = await host.addDocuments(allPaths);
        for (const docId of docIds) await host.assignDocumentGroup(docId, folderId);

        // Wait for all Transcripts to finish indexing
        const waitDeadline = Date.now() + 120_000;
        while (Date.now() < waitDeadline) {
          const docs = await host.listDocuments();
          const ready = docs.filter((d) => docIds.includes(d.id) && d.status === "ready");
          if (ready.length === docIds.length) break;
          await new Promise((r) => setTimeout(r, 250));
        }

        await host.setAgentsEnabled(true);
        if (spec.id === "copilot-cli")
          throw new Error("copilot-cli is not a built-in Own-AI program.");
        await host.setOwnAiProgram(spec.id === "cursor-cli" ? "cursor" : spec.id, true);

        for (const c of selected) {
          const mindId = await host.createMind(`Meeting — ${c.label} (run ${runIdx})`, folderId);
          const pairings = await host.listNoteAgents(mindId);
          const pairing = pairings.find((p) => p.client === spec.id) ?? pairings[0];
          if (!pairing) throw new Error(`No ${spec.id} pairing available for Note.`);

          const t0 = Date.now();
          let firstWordsSec: number | null = null;
          let asks = 0;
          const answered = new Set<string>();
          let finalEvent: NoteTurnEvent | null = null;
          let error: string | null = null;
          let activeTurnId: string | null = null;
          const doneRef: { resolve?: (e: NoteTurnEvent) => void } = {};
          const done = new Promise<NoteTurnEvent>((r) => {
            doneRef.resolve = r;
          });

          const off = await host.onNoteTurn((ev) => {
            if (activeTurnId && ev.turnId !== activeTurnId) return;
            finalEvent = ev;
            if (firstWordsSec === null && ev.reply.trim().length > 0) {
              firstWordsSec = (Date.now() - t0) / 1000;
            }
            for (const q of ev.questions) {
              if (answered.has(q.id)) continue;
              answered.add(q.id);
              asks++;
              void host.answerInNote(ev.conversationId, q.id, chooseAllowOnce(q)).catch(() => {});
            }
            if (ev.state !== "working") doneRef.resolve?.(ev);
          });

          try {
            const started = await host.askInNote({
              mindId,
              words: c.notePrompt,
              pairingId: pairing.id,
              conversationId: null,
            });
            if (started.kind !== "started") {
              error = `askInNote kind=${started.kind}`;
            } else {
              activeTurnId = started.turnId;
              const now = await host.noteTurnNow(started.conversationId);
              if (now && now.state !== "working") doneRef.resolve?.(now);
              const race = await Promise.race([
                done,
                new Promise<"timeout">((r) => setTimeout(() => r("timeout"), timeoutMs)),
              ]);
              if (race === "timeout") {
                error = `Timed out after ${args.timeoutSec}s`;
              } else {
                finalEvent = race;
                if (race.state !== "landed") {
                  error = `state=${race.state}${race.problem ? ` (${race.problem})` : ""}`;
                }
              }
            }
          } finally {
            off();
          }

          const turnSec = (Date.now() - t0) / 1000;
          let snap = await host.readMindSnapshot(mindId);
          if (snap) {
            const accept = buildAcceptProposalsUpdate(snap);
            if (accept) {
              await host.applyMindUpdate(mindId, accept);
              snap = await host.readMindSnapshot(mindId);
            }
          }
          const currentDocs = await host.listDocuments();
          const inspected = snap ? inspectNoteSnapshot(snap, currentDocs, folderId) : null;
          const ev = finalEvent as NoteTurnEvent | null;
          rows.push({
            caseId: c.id,
            label: c.label,
            run: runIdx,
            mode: "note",
            firstWordsSec,
            totalSec: turnSec,
            steps: ev ? ev.steps.length : 0,
            asks,
            noteChars: inspected ? inspected.text.length : 0,
            citations: inspected ? inspected.checkCounts.total : 0,
            error,
          });
        }
      } finally {
        await host.close();
      }

      // 2) Standalone runs for exact comparison
      for (const c of selected) {
        const res = await runStandaloneAcp(
          tapShim,
          spec.acpArgs,
          docsDir,
          c.standalonePrompt,
          timeoutMs,
        );
        rows.push({
          caseId: c.id,
          label: c.label,
          run: runIdx,
          mode: "standalone",
          firstWordsSec: res.firstWordsSec,
          totalSec: res.totalSec,
          steps: res.steps,
          asks: res.asks,
          noteChars: res.replyChars,
          citations: 0,
          error: res.error,
        });
      }
    }

    const mdLines = [
      `# Meetings Own-AI Fill & Standalone Reference (${spec.title}, runs=${args.runs})`,
      "",
      "Note: the Note arm reads via MCP and writes cited blocks into the Note, while the standalone arm replies with plain text from the `.vtt` file; these measure different jobs and are reported side by side as reference figures rather than a speed claim.",
      "",
      "| Case | Run | Mode | First visible (s) | Total (s) | Steps | Asks | Chars | Citations | Error |",
      "|---|---|---|---:|---:|---:|---:|---:|---:|---|",
      ...rows.map(
        (r) =>
          `| ${r.label} | ${r.run} | ${r.mode} | ${r.firstWordsSec !== null ? r.firstWordsSec.toFixed(1) : "—"} | ${r.totalSec.toFixed(1)} | ${r.steps} | ${r.asks} | ${r.noteChars} | ${r.citations} | ${r.error ?? ""} |`,
      ),
      "",
    ];
    await writeFile(
      join(outDir, "report.json"),
      `${JSON.stringify({ program: spec.id, runs: args.runs, rows }, null, 2)}\n`,
    );
    await writeFile(join(outDir, "report.md"), mdLines.join("\n"));
    process.stdout.write(`${mdLines.join("\n")}\n`);
  } finally {
    if (!args.dataDir) {
      await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

await main();
