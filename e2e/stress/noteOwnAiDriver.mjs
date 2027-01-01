// Deterministic Claude Code CLI stand-in for Note own-AI stress tests (#4226).
// Speaks real Claude Code stream-json + partial-messages + MCP stdio protocol.
// Reads per-Note scenario file "<scenarioDir>/scenario.<mindId>.json" first, falling back to
// "<scenarioDir>/scenario.json". Supports gated steps, PID recording for SIGKILL, streaming
// 3,000-word/100-Citation reports, multi-card proposals, queueing, mid-run steering, stop at
// each stage, and failure modes (signed-out, error, network-drop, ask).

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { plainHeading } from "../fixtures/plainHeading.mjs";
import { runSealedCheck } from "./checkDriverHelper.mjs";
import { answerToolFreeMeetingPrompt, runMeetingFill } from "./meetingDriverHelpers.mjs";

/** The line of a laid-out file sharing the most words or CJK characters with `sentence`. */
function closestLine(text, sentence) {
  const tokensOf = (raw) => {
    const out = new Set();
    for (const word of raw.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      if (word.length >= 2 || /\d/.test(word)) out.add(word);
    }
    const han = raw.match(/[\p{Script=Han}]/gu) ?? [];
    for (let i = 0; i < han.length; i += 1) {
      out.add(han[i]);
      if (i + 1 < han.length) out.add(han[i] + han[i + 1]);
    }
    return out;
  };
  const words = tokensOf(sentence);
  const candidates = [];
  const cleanLine = (rawLine) => {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#") || /^\[[^\]]+\]$/.test(trimmed)) return "";
    return trimmed
      .replace(/^(?:\[\d+:\d+(?::\d+)?\]\s*)?(?:Me|Them|Speaker \d+|我|对方)\s*[:：]\s*/iu, "")
      .trim();
  };
  for (const rawLine of text.split("\n")) {
    const line = cleanLine(rawLine);
    if (line !== "") candidates.push(line);
  }
  for (const para of text.split(/\n{2,}/)) {
    const lines = para.split("\n").map(cleanLine).filter(Boolean);
    if (lines.length < 2) continue;
    const joined = lines.join(" ").replace(/\s+/g, " ").trim();
    if (joined === "") continue;
    const sentences = joined
      .split(/(?:(?<=[.!?])\s+|(?<=[。！？])\s*)/u)
      .map((each) => each.trim())
      .filter(Boolean);
    if (sentences.length > 0) {
      candidates.push(...sentences);
    } else {
      candidates.push(joined);
    }
  }
  let best = null;
  for (const line of candidates) {
    let score = 0;
    for (const token of tokensOf(line)) {
      if (words.has(token)) score += token.length >= 2 ? 2 : 1;
    }
    if (!best || score > best.score || (score === best.score && line.length < best.line.length)) {
      best = { line, score };
    }
  }
  return best && best.score > 0 ? best : null;
}

/** Files listed in `library/INDEX.txt` under `cwd`, each as `{ file, text }`. */
function readLaidOutLibrary(cwd) {
  const indexPath = join(cwd, "library", "INDEX.txt");
  if (!existsSync(indexPath)) return [];
  const index = readFileSync(indexPath, "utf8");
  const out = [];
  for (const [, raw] of index.matchAll(/^- ([^|\n]+?) \|/gm)) {
    const trimmed = (raw ?? "").trim();
    if (!trimmed) continue;
    const rel = trimmed.startsWith("library/") ? trimmed : `library/${trimmed}`;
    const full = join(cwd, rel);
    if (!existsSync(full)) continue;
    try {
      out.push({ file: rel, text: readFileSync(full, "utf8") });
    } catch {
      // Skip unreadable entries.
    }
  }
  return out;
}

const args = process.argv.slice(2);
const scenarioDir = process.env.INCARNAMIND_STRESS_SCENARIO_DIR ?? "";

const readJsonOr = (path, fallback) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
};
const readTextOr = (path, fallback) => {
  try {
    return readFileSync(path, "utf8").trim() || fallback;
  } catch {
    return fallback;
  }
};

const globalControl = () => readJsonOr(join(scenarioDir, "control.json"), {});

if (args[0] === "--version") {
  const ctrl = globalControl();
  if (ctrl.versionFail) {
    process.stderr.write("binary broken\n");
    process.exit(1);
  }
  console.log(`${ctrl.version ?? "2.1.331"} (Claude Code)`);
  process.exit(0);
}
if (args[0] === "auth") {
  const ctrl = globalControl();
  if (ctrl.signedOut) {
    console.log(JSON.stringify({ loggedIn: false }));
    process.exit(1);
  }
  console.log(JSON.stringify({ loggedIn: true }));
  process.exit(0);
}
if (args[0] === "purge") process.exit(0);

/** Each program started, for a test that counts those running and looks that none is left. */
const logProgram = (entry) => {
  if (!scenarioDir) return;
  appendFileSync(
    join(scenarioDir, "programs.jsonl"),
    `${JSON.stringify({ ...entry, at: Date.now() })}\n`,
  );
};
logProgram({
  pid: process.pid,
  kind: args.includes("--restricted")
    ? "check"
    : args.includes("--safe-mode")
      ? "meeting"
      : "conversation",
});

const say = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gateFile = (key) => join(scenarioDir, `step.${key}`);
const waitGate = async (key, target) => {
  while (Number(readTextOr(gateFile(key), "0")) < target) await sleep(35);
};
const markStage = (key, stage) => {
  if (!scenarioDir) return;
  writeFileSync(join(scenarioDir, `stage.${key}`), `${stage}\n`);
};

const serverOf = () => {
  const at = args.indexOf("--mcp-config");
  return JSON.parse(readFileSync(args[at + 1] ?? "", "utf8")).mcpServers.incarnamind;
};

const DRIVER_MODEL = process.env.INCARNAMIND_DRIVER_MODEL || "claude-sonnet-5-5";
const MODELS = [
  {
    value: "default",
    resolvedModel: DRIVER_MODEL,
    displayName: "Default (recommended)",
    description: `${DRIVER_MODEL} · Best for everyday tasks`,
  },
];

let permission = "default";
const replay = args.includes("--replay-user-messages");
const pending = [];
let busy = false;
let activeScenarioKey = null;
let turnCounter = 0;
const answered = new Map();
let askSeq = 0;

const askPermission = (request) =>
  new Promise((resolve) => {
    const id = `stress-ask-${++askSeq}`;
    answered.set(id, resolve);
    say({
      type: "control_request",
      request_id: id,
      request: { subtype: "can_use_tool", ...request },
    });
  });

const takeMessage = (msg) => {
  if (replay) say({ type: "user", message: msg.message, isReplay: true });
};

const askedWordsOf = (prompt) => {
  const hit = prompt.match(/the User's request:\s*([^\n]*)/);
  if (hit) return hit[1].trim();
  const lines = prompt.trim().split("\n");
  return lines[lines.length - 1] ?? "";
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === "control_response") {
    const resp = msg.response ?? {};
    answered.get(resp.request_id)?.(resp.response ?? {});
    answered.delete(resp.request_id);
    return;
  }
  if (msg.type === "control_request") {
    if (msg.request?.subtype === "initialize") {
      say({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: msg.request_id,
          response: {
            models: MODELS,
            current_permission_mode: permission,
            hooks_applied: true,
            hook_on_failure_supported: true,
          },
        },
      });
      return;
    }
    if (msg.request?.subtype === "set_permission_mode") {
      permission = msg.request.mode ?? permission;
      say({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: msg.request_id,
          response: { mode: permission },
        },
      });
      return;
    }
    say({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: msg.request_id,
        response: { effective: { disableAllHooks: true }, sources: [] },
      },
    });
    return;
  }
  if (msg.type !== "user") return;
  if (busy) {
    pending.push(msg);
    if (activeScenarioKey) markStage(activeScenarioKey, "steer-queued");
    return;
  }
  busy = true;
  try {
    let current = msg;
    let queued = false;
    while (current) {
      takeMessage(current);
      await runTurn(current, queued);
      current = pending.shift() ?? null;
      queued = true;
    }
  } finally {
    busy = false;
  }
});

async function runTurn(message, queued = false) {
  turnCounter += 1;
  const prompt = String(message.message?.content ?? "");
  const frontMindId = prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
  const scenarioPath =
    frontMindId && existsSync(join(scenarioDir, `scenario.${frontMindId}.json`))
      ? join(scenarioDir, `scenario.${frontMindId}.json`)
      : join(scenarioDir, "scenario.json");
  const scenario = readJsonOr(scenarioPath, { mode: "plain-reply" });
  const key = scenario.key || frontMindId || "default";

  // Record PID for SIGKILL tests (N14)
  if (scenarioDir) {
    writeFileSync(join(scenarioDir, `pid.${key}`), `${process.pid}\n`);
    appendFileSync(
      join(scenarioDir, "turns.log"),
      `${key}:turn=${turnCounter}:mode=${scenario.mode}\n`,
    );
  }

  const sayText = (text) =>
    say({ type: "assistant", message: { content: [{ type: "text", text }] } });
  const finish = (result, isError = false) =>
    say({ type: "result", subtype: isError ? "error" : "success", is_error: isError, result });

  // Sealed tool-free meeting turns (--safe-mode) from summarizeWithMeetingAgent
  // (meeting-brief, call-help, meeting-summary, candidate-review).
  if (args.includes("--safe-mode")) {
    const reply = answerToolFreeMeetingPrompt(prompt, globalControl());
    if (reply === null) {
      finish("Meeting agent stand-in simulated failure.", true);
      return;
    }
    finish(reply);
    return;
  }

  // Held before it starts until the gate reaches `holdBeforeStart`, so a spec sees the Note while
  // the request is going and before anything it writes lands (#4291).
  if (scenario.holdBeforeStart) {
    markStage(key, "held");
    await waitGate(key, Number(scenario.holdBeforeStart));
  }

  // Fault modes that fail before or without MCP
  if (scenario.mode === "signed-out") {
    say({
      type: "system",
      subtype: "init",
      model: DRIVER_MODEL,
      session_id: `stress-${key}`,
      permissionMode: permission,
      tools: [],
      mcp_servers: [],
    });
    say({
      type: "assistant",
      error: "authentication_failed",
      message: { content: [{ type: "text", text: "Invalid API key · Please run /login" }] },
    });
    say({
      type: "result",
      subtype: "success",
      is_error: true,
      result: "Invalid API key · Please run /login",
    });
    return;
  }
  if (scenario.mode === "limit") {
    say({
      type: "system",
      subtype: "init",
      model: DRIVER_MODEL,
      session_id: `stress-${key}`,
      permissionMode: permission,
      tools: [],
      mcp_servers: [],
    });
    say({ type: "system", subtype: "api_retry", error: "rate_limit", attempt: 1 });
    say({
      type: "result",
      subtype: "error",
      is_error: true,
      result: "You've hit your limit · resets 2am",
    });
    return;
  }
  if (scenario.mode === "service-error") {
    say({
      type: "system",
      subtype: "init",
      model: DRIVER_MODEL,
      session_id: `stress-${key}`,
      permissionMode: permission,
      tools: [],
      mcp_servers: [],
    });
    say({
      type: "result",
      subtype: "error",
      is_error: true,
      result: "API Error: 503 Service temporarily overloaded",
    });
    return;
  }
  if (scenario.mode === "network-drop") {
    say({
      type: "system",
      subtype: "init",
      model: DRIVER_MODEL,
      session_id: `stress-${key}`,
      permissionMode: permission,
      tools: [],
      mcp_servers: [],
    });
    sayText(scenario.lang === "zh" ? "正在连接服务…" : "Contacting upstream service…");
    await sleep(120);
    process.stderr.write("FetchError: request failed, reason: ECONNRESET network disconnected\n");
    say({
      type: "result",
      subtype: "error",
      is_error: true,
      result: "Connection error: ECONNRESET (network unreachable)",
    });
    return;
  }

  const agent = new Client({ name: "stress-driver", version: "1.0.0" });
  const transport = new StdioClientTransport({ ...serverOf(), stderr: "pipe" });
  await agent.connect(transport);
  logProgram({ pid: transport.pid, kind: "server" });
  const { tools } = await agent.listTools();
  say({
    type: "system",
    subtype: "init",
    model: DRIVER_MODEL,
    session_id: `stress-${key}`,
    permissionMode: permission,
    tools: tools.map((t) => `mcp__incarnamind__${t.name}`),
    mcp_servers: [{ name: "incarnamind", status: "connected" }],
  });

  const callTool = async (name, toolArgs) => {
    const id = `toolu_${key}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    say({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id, name: `mcp__incarnamind__${name}`, input: toolArgs }],
      },
    });
    const from = Date.now();
    const res = await agent.callTool({ name, arguments: toolArgs });
    if (existsSync(join(scenarioDir, "calls.jsonl")))
      appendFileSync(
        join(scenarioDir, "calls.jsonl"),
        `${JSON.stringify({ pid: process.pid, tool: name, from, to: Date.now() })}\n`,
      );
    say({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            ...(res.isError ? { is_error: true } : {}),
            content: res.isError
              ? String(res.content?.[0]?.text ?? "Tool error")
              : JSON.stringify(res.structuredContent ?? res.content ?? {}),
          },
        ],
      },
    });
    return res.isError ? null : res.structuredContent;
  };

  const targetMindId = scenario.targetMindId || frontMindId;

  // Sealed Check turn (--restricted with MCP) started by core.checkItem / Check button / Write notes auto-check (#4256).
  if (args.includes("--restricted")) {
    await runSealedCheck({ prompt, scenario, scenarioDir, callTool, say, finish });
    await agent.close();
    return;
  }

  // Note-conversation Check on the files path: reads library/ files and calls report_check with { file, quote } cites (#4392).
  if (
    targetMindId &&
    existsSync(join(process.cwd(), "library", "INDEX.txt")) &&
    /(?:check\s+(?:this|the)\s+note|核对(?:这|当前)篇?笔记|check_mind_yourself|preloaded-check)/i.test(
      prompt,
    )
  ) {
    const library = readLaidOutLibrary(process.cwd());
    const zh = /[\u4e00-\u9fff]/.test(prompt);
    const exactCodeMatch = (sentenceText) => {
      const code =
        sentenceText.match(/\bF\d-\d{2}\b/)?.[0] ??
        sentenceText.match(/(?:Interview \d+ key finding:|访谈 \d+ 核心结论：)/)?.[0] ??
        null;
      if (!code) return null;
      for (const entry of library) {
        for (const rawLine of entry.text.split("\n")) {
          const trimmed = rawLine.trim();
          if (!trimmed.includes(code)) continue;
          const cleaned = trimmed
            .replace(/^\[[^\]]+\]\s*/, "")
            .replace(
              /^(?:\[\d+:\d+(?::\d+)?\]\s*)?(?:Me|Them|Speaker \d+|我|对方)\s*[:：]\s*/iu,
              "",
            )
            .replace(/^<v [^>]+>/, "")
            .trim();
          return { file: entry.file, quote: cleaned };
        }
      }
      return null;
    };
    let batch = await callTool("check_mind_yourself", { mindId: targetMindId });
    let totalMarked = 0;
    for (let round = 0; round < 80; round += 1) {
      const sentences = Array.isArray(batch?.sentences) ? batch.sentences : [];
      const task = typeof batch?.task === "string" ? batch.task : "";
      if (sentences.length === 0 || !task) break;
      const results = sentences.map((sentence) => {
        const text = String(sentence.text ?? "");
        const trimmed = text.trim();
        if (
          (!sentence.cell && plainHeading(text)) ||
          trimmed === "Regional" ||
          trimmed === "区域" ||
          /^TBL-\d{2}$/.test(trimmed) ||
          /\bScope:\s*Regional\b/i.test(trimmed) ||
          /类别[：:]\s*区域/.test(trimmed)
        ) {
          return { n: sentence.n, verdict: "nothing to check" };
        }
        const direct = exactCodeMatch(text);
        let best = direct ? { ...direct, score: 1000 } : null;
        if (!best) {
          for (const entry of library) {
            const match = closestLine(entry.text, text);
            if (match && (!best || match.score > best.score)) {
              best = { file: entry.file, quote: match.line, score: match.score };
            }
          }
        }
        if (best) {
          return {
            n: sentence.n,
            verdict: "supported",
            cites: [{ file: best.file, quote: best.quote }],
            explanation: zh ? "文档是这样写的。" : "The Document says so.",
          };
        }
        return {
          n: sentence.n,
          verdict: "not found",
          explanation: zh ? "文档中未找到相关内容。" : "Not found in the Documents.",
        };
      });
      const reported = await callTool("report_check", { mindId: targetMindId, task, results });
      totalMarked += Number(reported?.marked ?? results.length);
      if (!reported?.task) break;
      batch = reported;
    }
    const done = zh ? `已核对 ${totalMarked} 句话。` : `Checked ${totalMarked} sentence(s).`;
    sayText(done);
    await agent.close();
    finish(done);
    return;
  }

  // Stage-gated stop before first word (N9a) or kill mid-run (N14)
  if (scenario.mode === "gate-before-first-word") {
    markStage(key, "before-first-word");
    await waitGate(key, 1);
    await agent.close();
    finish(scenario.lang === "zh" ? "已完成。" : "Completed after gate.");
    return;
  }

  // Stage-gated stop during a Tool call (N9b)
  if (scenario.mode === "gate-during-tool") {
    const id = `toolu_${key}_read_hold`;
    say({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id,
            name: "mcp__incarnamind__read_mind",
            input: { mindId: targetMindId, named: true },
          },
        ],
      },
    });
    markStage(key, "during-tool");
    await waitGate(key, 1);
    const res = await agent.callTool({
      name: "read_mind",
      arguments: { mindId: targetMindId, named: true },
    });
    say({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: JSON.stringify(res.structuredContent ?? {}),
          },
        ],
      },
    });
    await agent.close();
    finish("Read completed.");
    return;
  }

  // Ask permission card state (for UI comparison captures)
  if (scenario.mode === "ask-permission") {
    sayText(
      scenario.lang === "zh"
        ? "需要运行一条命令来核对文件。"
        : "Need to run a command to check the files.",
    );
    const ans = await askPermission({
      tool_name: "Bash",
      input: {
        command: "ls -la ./reports/q3-2026-harbour-summary",
        description:
          scenario.lang === "zh"
            ? "列出报告目录以核对文件列表"
            : "List report directory to check files",
      },
      decision_reason:
        scenario.lang === "zh"
          ? "列出报告目录以核对文件列表"
          : "List report directory to check files",
      ...(scenario.fourAnswers
        ? {
            permission_suggestions: [
              {
                type: "addRules",
                behavior: "allow",
                destination: "session",
                rules: [{ toolName: "Bash", ruleContent: "ls:*" }],
              },
              {
                type: "addRules",
                behavior: "allow",
                destination: "localSettings",
                rules: [{ toolName: "Bash", ruleContent: "ls:*" }],
              },
            ],
          }
        : {}),
    });
    await agent.close();
    finish(
      ans?.behavior === "allow"
        ? scenario.lang === "zh"
          ? "已运行命令。"
          : "Ran the command."
        : scenario.lang === "zh"
          ? "已跳过该命令。"
          : "Skipped the command.",
    );
    return;
  }

  // N1: Question answered on the files path (checked via reply Check to open page 17 of PDF, #4392)
  if (scenario.mode === "question-cited") {
    readLaidOutLibrary(process.cwd());
    const reply =
      scenario.lang === "zh"
        ? "根据文档记录，鹿特丹港区在 2026 年第三季度共完成 4,820 次集装箱吊装。"
        : "According to the report, Rotterdam terminal completed 4,820 container lifts during Q3 2026.";
    sayText(reply);
    await agent.close();
    finish(reply);
    return;
  }

  /** Reads numbered factual lines (`Metric F...` / `指标 F...`) from laid-out `library/` files. */
  const collectLibraryFacts = (limit) => {
    const library = readLaidOutLibrary(process.cwd());
    const facts = [];
    for (const entry of library) {
      for (const rawLine of entry.text.split("\n")) {
        const line = rawLine.trim();
        if (!/^(?:Metric|指标)\s+F\d-\d{2}/.test(line)) continue;
        facts.push({ file: entry.file, text: line });
        if (facts.length >= limit) return facts;
      }
    }
    return facts;
  };

  const cleanText = (raw) =>
    raw
      .replace(/\[:\d+\.\d+[a-z]{2}\]/g, "")
      .replace(/\s+([.,;!?。！？，；])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();

  const extractExpectedBlocks = (markdown, handleMap) => {
    const blocks = [];
    const tableCells = [];
    const handleRe = /\[:\d+\.\d+[a-z]{2}\]/g;
    const citationsIn = (raw) =>
      [...raw.matchAll(handleRe)].map((m) => {
        const info = handleMap.get(m[0]);
        return {
          handle: m[0],
          documentId: info?.docId ?? "",
          quote: info?.quote ?? "",
        };
      });

    for (const rawLine of String(markdown ?? "").split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/^\|(?:\s*:?-+:?\s*\|)+\s*$/.test(line)) continue;
      if (line.startsWith("|") && line.endsWith("|")) {
        const cells = line
          .slice(1, -1)
          .split("|")
          .map((c) => c.trim());
        for (const cell of cells) {
          const text = cleanText(cell);
          tableCells.push(text);
          if (text.length > 0) {
            blocks.push({ text, citations: citationsIn(cell) });
          }
        }
        continue;
      }
      const stripped = line.replace(/^#{1,6}\s+/, "").replace(/^-\s+/, "");
      const text = cleanText(stripped);
      if (text.length > 0) {
        blocks.push({ text, citations: citationsIn(stripped) });
      }
    }
    return { blocks, tableCells };
  };

  const writeExpectedManifest = (manifest) => {
    if (!scenarioDir) return;
    writeFileSync(
      join(scenarioDir, `expected.${key}.json`),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
  };

  // Helper to stream propose_changes input_json_delta and optionally gate before landing
  const streamAndPropose = async ({
    mindId,
    version,
    changes,
    chunkSize = 180,
    sleepMs = 4,
    gateMidWrite = false,
  }) => {
    const part = (event) => say({ type: "stream_event", event });
    part({ type: "message_start", message: {} });
    const callId = `toolu_write_${key}_${Date.now()}`;
    part({
      type: "content_block_start",
      index: 1,
      content_block: {
        type: "tool_use",
        id: callId,
        name: "mcp__incarnamind__propose_changes",
        input: {},
      },
    });
    const fullJson = JSON.stringify({ mindId, ...(version ? { version } : {}), changes });
    const half = Math.floor(fullJson.length / 2);
    let gated = false;
    for (let i = 0; i < fullJson.length; i += chunkSize) {
      const piece = fullJson.slice(i, i + chunkSize);
      part({
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: piece },
      });
      if (gateMidWrite && !gated && i + chunkSize >= half) {
        gated = true;
        markStage(key, "mid-write");
        await waitGate(key, 1);
      }
      if (sleepMs > 0) await sleep(sleepMs);
    }
    part({ type: "content_block_stop", index: 1 });
    const res = await agent.callTool({
      name: "propose_changes",
      arguments: { mindId, ...(version ? { version } : {}), changes },
    });
    const errorText = res.isError ? String(res.content?.[0]?.text ?? "") : "";
    if (res.isError && scenarioDir) {
      appendFileSync(
        join(scenarioDir, "propose-refusals.jsonl"),
        `${JSON.stringify({ text: errorText })}\n`,
      );
    }
    say({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: callId,
            ...(res.isError ? { is_error: true } : {}),
            content: res.isError ? errorText : JSON.stringify(res.structuredContent ?? {}),
          },
        ],
      },
    });
    return res.isError ? null : res.structuredContent;
  };

  // N2: Three-point summary into empty Note (or appended when scenario.append is true)
  if (scenario.mode === "three-point-summary") {
    const facts = collectLibraryFacts(90);
    const pick = (code, fallback) => facts.find((f) => f.text.includes(code))?.text ?? fallback;
    const f1 = pick(
      "F1-01",
      scenario.lang === "zh"
        ? "指标 F1-01：西雅图枢纽第 1 条航线季度货运量保持强劲增长。"
        : "Metric F1-01: Seattle Hub corridor 1 delivered strong quarterly freight volume.",
    );
    const f2 = pick(
      "F2-01",
      scenario.lang === "zh"
        ? "指标 F2-01：鹿特丹枢纽持续提升港口吞吐效率。"
        : "Metric F2-01: Rotterdam Hub sustained high throughput across corridors.",
    );
    const f3 = pick(
      "F3-01",
      scenario.lang === "zh"
        ? "指标 F3-01：新加坡枢纽整体运营利润率稳步改善。"
        : "Metric F3-01: Singapore Hub maintained resilient operating margins.",
    );
    const body =
      scenario.lang === "zh"
        ? ["## 运营三点摘要", "", `- ${f1}`, `- ${f2}`, `- ${f3}`].join("\n")
        : ["## Three-Point Operations Summary", "", `- ${f1}`, `- ${f2}`, `- ${f3}`].join("\n");
    let version;
    let paragraph = "¶0+";
    if (scenario.append) {
      const read = await callTool("read_mind", { mindId: targetMindId, named: true });
      version = read?.version;
      paragraph = "¶end+";
    }
    writeExpectedManifest(extractExpectedBlocks(body, new Map()));
    await streamAndPropose({
      mindId: targetMindId,
      ...(version ? { version } : {}),
      changes: [{ paragraph, text: body }],
      chunkSize: 120,
      sleepMs: 5,
    });
    await agent.close();
    finish(
      scenario.lang === "zh"
        ? "已将三点摘要写入笔记。"
        : "Wrote the three-point summary into the Note.",
    );
    return;
  }

  // N3: 3,000-word report with a 25-row table and 100 citable facts (cited via Check on the files path, #4392)
  if (scenario.mode === "long-report-100-cites") {
    const facts = collectLibraryFacts(100);
    const stripEnd = (s) => s.replace(/[.。]+$/, "");
    const sections = [];
    sections.push(
      scenario.lang === "zh"
        ? "# 2026 年全球枢纽运营深度报告（100 处引用）"
        : "# 2026 Global Hub Operations Comprehensive Report (100 Citations)",
    );
    sections.push("");

    // 75 single-sentence body paragraphs (~45 words / ~95 CJK chars each => ~3,400+ words / ~7,100+ chars)
    for (let i = 0; i < 75; i += 1) {
      const fact = stripEnd(facts[i]?.text ?? `Metric F1-${String(i + 1).padStart(2, "0")}`);
      const marker = `SEC-${String(i + 1).padStart(3, "0")}`;
      if (i % 15 === 0) {
        sections.push(
          scenario.lang === "zh"
            ? `## 第 ${Math.floor(i / 15) + 1} 部分：区域表现复盘`
            : `## Section ${Math.floor(i / 15) + 1}: Regional Performance Review`,
        );
        sections.push("");
      }
      const para =
        scenario.lang === "zh"
          ? `条目 ${marker} 核实${fact}；同时该站点在季度调度复盘中展现出稳定的周转能力与舱位利用率，运营团队通过提前排班、优化冷链装卸窗口、加强岸电协同并跟踪设备维护周期，使单箱等待时长明显缩短且高峰期运力衔接平稳。`
          : `Entry ${marker} confirms ${fact}; operational review further verified disciplined vessel turnaround, steady berth utilization, predictable cold-chain transfer windows, early manifest checks, shore-power readiness, crane preventative maintenance, and balanced shift rosters so peak cargo arrivals cleared without backlogs or avoidable overtime expenses.`;
      sections.push(para);
      sections.push("");
    }

    // 25-row summary table carrying the remaining 25 citable facts (total = 100 Citations after Check!)
    sections.push(scenario.lang === "zh" ? "## 指标汇总表" : "## Metrics Summary Table");
    sections.push("");
    sections.push(
      scenario.lang === "zh" ? "| 编号 | 类别 | 核验记录 |" : "| Row | Scope | Verified Record |",
    );
    sections.push("| --- | --- | --- |");
    for (let r = 0; r < 25; r += 1) {
      const idx = 75 + r;
      const fact = facts[idx]?.text ?? `Metric F4-${String(r + 1).padStart(2, "0")}.`;
      const rowCode = `TBL-${String(r + 1).padStart(2, "0")}`;
      sections.push(
        scenario.lang === "zh"
          ? `| ${rowCode} | 区域 | ${fact} |`
          : `| ${rowCode} | Regional | ${fact} |`,
      );
    }

    const reportText = sections.join("\n");
    writeExpectedManifest(extractExpectedBlocks(reportText, new Map()));
    await streamAndPropose({
      mindId: targetMindId,
      changes: [{ paragraph: "¶0+", text: reportText }],
      chunkSize: 450,
      sleepMs: 2,
    });
    await agent.close();
    finish(
      scenario.lang === "zh"
        ? `已将包含表格与 ${facts.length} 处事实的长报告写入笔记。`
        : `Wrote the 3,000-word report with a 25-row table and ${facts.length} sourced facts into the Note.`,
    );
    return;
  }

  // N9c / N13: Stream mid-write and gate before calling propose_changes
  if (scenario.mode === "gate-mid-write") {
    const read = await callTool("read_mind", { mindId: targetMindId, named: true });
    const draftText =
      scenario.draftText ||
      (scenario.lang === "zh"
        ? "这是一段正在流式写入的草稿内容，第一句用于验证中途停止或重启后不会残留在笔记里。\n\n第二段草稿内容同样在正式提交前被暂停，应当彻底清除。"
        : "This is a streamed draft paragraph verifying that stopping or quitting mid-write leaves zero leaked words behind.\n\nA second streamed draft paragraph also held before landing so it must vanish cleanly.");
    await streamAndPropose({
      mindId: targetMindId,
      version: read.version,
      changes: [{ paragraph: "¶end+", text: draftText }],
      chunkSize: 40,
      sleepMs: 10,
      gateMidWrite: true,
    });
    await agent.close();
    finish("Write landed after gate.");
    return;
  }

  // N4 / N5 / N6 / N11: Propose changes on existing Note (single or separate calls for multi-card)
  if (scenario.mode === "propose-existing") {
    const read = await callTool("read_mind", { mindId: targetMindId, named: true });
    let version = read?.version;
    const resolveParagraph = (c) => {
      if (c.paragraph || !c.matchText) return c.paragraph;
      const line = String(read?.markdown ?? "")
        .split("\n")
        .find((l) => l.includes(c.matchText));
      return line?.match(/^(¶\d+)/)?.[1] ?? "¶1";
    };
    const changes = (scenario.changes ?? []).map((c) => {
      const { matchText: _matchText, ...rest } = c;
      return {
        ...rest,
        paragraph: resolveParagraph(c),
        ...(typeof c.text === "string" ? { text: c.text.replaceAll("{{H}}", "") } : {}),
      };
    });
    writeExpectedManifest({
      changes: changes.map((c) => ({
        paragraph: c.paragraph,
        ...extractExpectedBlocks(c.text ?? "", new Map()),
      })),
    });
    let res;
    if (scenario.separateCalls) {
      for (const each of changes) {
        res = await callTool("propose_changes", {
          mindId: targetMindId,
          version,
          changes: [each],
        });
        if (res?.version) version = res.version;
      }
    } else {
      res = await callTool("propose_changes", {
        mindId: targetMindId,
        version,
        changes,
      });
    }
    await agent.close();
    finish(
      scenario.reply ||
        (scenario.lang === "zh"
          ? `已提出 ${changes.length} 处修订（状态：${res?.status ?? "ok"}）。`
          : `Proposed ${changes.length} change(s) (${res?.status ?? "ok"}).`),
    );
    return;
  }

  // N7: Queued messages (holds turn 1 until gate 1, then runs queued turns cleanly)
  if (scenario.mode === "queue-turns") {
    const asked = askedWordsOf(prompt);
    sayText(
      scenario.lang === "zh"
        ? `正在处理第 ${turnCounter} 条请求…`
        : `Working on request ${turnCounter}…`,
    );
    if (turnCounter === 1) {
      markStage(key, "turn1-working");
      await waitGate(key, 1);
    }
    const read = await callTool("read_mind", { mindId: targetMindId, named: true });
    const added =
      scenario.lang === "zh"
        ? `队列回合 ${turnCounter} 写入：${asked}`
        : `Queued turn ${turnCounter} wrote: ${asked}`;
    const prevManifest =
      turnCounter > 1 && scenarioDir
        ? readJsonOr(join(scenarioDir, `expected.${key}.json`), { blocks: [], tableCells: [] })
        : { blocks: [], tableCells: [] };
    writeExpectedManifest({
      blocks: [...prevManifest.blocks, ...extractExpectedBlocks(added, new Map()).blocks],
      tableCells: [],
    });
    await callTool("propose_changes", {
      mindId: targetMindId,
      version: read.version,
      changes: [{ paragraph: "¶end+", text: added }],
    });
    await agent.close();
    finish(
      scenario.lang === "zh"
        ? `已完成第 ${turnCounter} 条：${asked}`
        : `Finished turn ${turnCounter}: ${asked}`,
    );
    return;
  }

  // N8: Steer mid-run (takes injected message between tool calls and writes steered text)
  if (scenario.mode === "steer-mid-run") {
    activeScenarioKey = key;
    try {
      sayText(scenario.lang === "zh" ? "先读取笔记与文档…" : "Reading Note and Documents first…");
      const read = await callTool("read_mind", { mindId: targetMindId, named: true });
      markStage(key, "before-steer");
      await waitGate(key, 1);
      const steeredMessages = pending.splice(0);
      if (steeredMessages.length === 0) {
        await agent.close();
        say({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          errors: ["No mid-run steer message was delivered before gate release."],
        });
        return;
      }
      let activeAsked = "";
      for (const steered of steeredMessages) {
        takeMessage(steered);
        activeAsked = askedWordsOf(String(steered.message?.content ?? ""));
      }
      const steeredLine =
        scenario.lang === "zh"
          ? `已按中途调整写入：${activeAsked}`
          : `Steered write applied: ${activeAsked}`;
      writeExpectedManifest(extractExpectedBlocks(steeredLine, new Map()));
      await callTool("propose_changes", {
        mindId: targetMindId,
        version: read.version,
        changes: [{ paragraph: "¶end+", text: steeredLine }],
      });
      await agent.close();
      finish(
        scenario.lang === "zh"
          ? `已按新方向更新笔记：${activeAsked}`
          : `Updated Note with steered direction: ${activeAsked}`,
      );
      return;
    } finally {
      activeScenarioKey = null;
    }
  }

  // N10: Concurrent run in one of 3 Notes
  if (scenario.mode === "concurrent-note") {
    markStage(key, "running");
    if (scenario.gated) await waitGate(key, 1);
    const read = await callTool("read_mind", { mindId: targetMindId, named: true });
    const marker = scenario.marker || `NOTE-${key}`;
    const text =
      scenario.lang === "zh"
        ? `并发写入标记 ${marker}：该段落仅属于当前笔记，引用核验正常。`
        : `Concurrent write marker ${marker}: This paragraph belongs exclusively to this Note with verified citation.`;
    writeExpectedManifest(extractExpectedBlocks(text, new Map()));
    await streamAndPropose({
      mindId: targetMindId,
      version: read.version,
      changes: [{ paragraph: "¶end+", text }],
      chunkSize: 60,
      sleepMs: 8,
    });
    await agent.close();
    finish(`Concurrent ${marker} done.`);
    return;
  }

  // N12: Summarize 10 long Transcripts on the files path (cited via Check, #4392)
  if (scenario.mode === "ten-transcripts-summary") {
    const library = readLaidOutLibrary(process.cwd());
    const findings = [];
    for (const entry of library) {
      for (const rawLine of entry.text.split("\n")) {
        const line = rawLine
          .trim()
          .replace(/^\[[^\]]+\]\s*/, "")
          .replace(/^(?:\[\d+:\d+(?::\d+)?\]\s*)?(?:Me|Them|Speaker \d+|我|对方)\s*[:：]\s*/iu, "")
          .replace(/^<v [^>]+>/, "")
          .trim();
        const m = line.match(/(?:Interview (\d+) key finding:|访谈 (\d+) 核心结论：)/);
        if (!m) continue;
        findings.push({ num: Number(m[1] ?? m[2]), line });
        break;
      }
    }
    findings.sort((a, b) => a.num - b.num);
    const lines = [
      scenario.lang === "zh"
        ? "## 十份访谈转写稿综合摘要"
        : "## Summary Across Ten Interview Transcripts",
      "",
      ...findings.map((f) => `- ${f.line}`),
    ];
    const read = await callTool("read_mind", { mindId: targetMindId, named: true });
    const summaryText = lines.join("\n");
    writeExpectedManifest(extractExpectedBlocks(summaryText, new Map()));
    await streamAndPropose({
      mindId: targetMindId,
      version: read.version,
      changes: [{ paragraph: "¶0+", text: summaryText }],
      chunkSize: 160,
      sleepMs: 4,
    });
    await agent.close();
    finish(
      scenario.lang === "zh"
        ? "已综合全部十份转写稿并写入摘要。"
        : "Summarized all ten transcripts into the Note.",
    );
    return;
  }

  // Update the sentence for a stale Citation (#4285): triggered automatically by the update prompt
  // (or explicitly via scenario.mode === "update-citation"), supporting noop/fail/gate modes.
  const isUpdateCitation =
    scenario.mode === "update-citation" ||
    /The Document cited by this sentence in my note changed\.|我笔记里这句话引用的文档已更新。/.test(
      prompt,
    );
  if (isUpdateCitation) {
    const dryModeFile = process.env.INCARNAMIND_DRY_UPDATE_MODE_FILE;
    let fileUpdateMode = "";
    if (!scenario.updateMode && dryModeFile) {
      try {
        fileUpdateMode = readFileSync(dryModeFile, "utf8").trim();
      } catch {
        fileUpdateMode = "";
      }
    }
    const updateMode = scenario.updateMode || fileUpdateMode || "update";
    if (updateMode === "fail") {
      await agent.close();
      finish("Update citation request failed (simulated).", true);
      return;
    }
    if (updateMode === "noop") {
      const msg = scenario.lang === "zh" ? "未修改笔记。" : "No change made to the Note.";
      sayText(msg);
      await agent.close();
      finish(msg);
      return;
    }
    if (updateMode === "gate") {
      markStage(key, "update-waiting");
      await waitGate(key, 1);
      await agent.close();
      finish("Released after gate.");
      return;
    }
    if (updateMode === "other-note" && scenario.otherMindId) {
      const otherRead = await callTool("read_mind", {
        mindId: scenario.otherMindId,
        named: true,
      });
      let refusedText = "";
      try {
        const res = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: scenario.otherMindId,
            version: otherRead.version,
            changes: [{ paragraph: "¶0+", text: "Hijacked other Note during update-citation." }],
          },
        });
        if (res.isError) {
          refusedText = (res.content ?? [])
            .map((part) => (typeof part.text === "string" ? part.text : ""))
            .join(" ");
        }
      } catch (err) {
        refusedText = String(err instanceof Error ? err.message : err);
      }
      const msg = refusedText || "Other-note write was not refused.";
      sayText(msg);
      await agent.close();
      finish(msg);
      return;
    }
    if (updateMode === "gate-recite-only") {
      markStage(key, "update-waiting");
      await waitGate(key, 1);
    }
    const zhPrompt = /我笔记里这句话引用的文档已更新。/.test(prompt);
    const docMatch = prompt.match(/new version of [“"]([^”"]+)[”"]|新版《([^》]+)》/);
    const docName = (docMatch?.[1] ?? docMatch?.[2] ?? "").trim();
    const quoteMatch = prompt.match(/(?:The new version says:|新版本写的是：)\s*[“"]([^”"]+)[”"]/);
    // A laid-out file's name may hold brackets of its own: it runs to the words after it.
    const filesMatch = prompt.match(
      /[(（]((?:incarnamind-)?library\/.+?)[)）](?:, rewrite only|，只用)/,
    );
    const file = filesMatch?.[1]?.trim() || null;
    const afterPrompt = prompt.split(
      /The Document cited by this sentence in my note changed\.[^\n]*\n+|我笔记里这句话引用的文档已更新。[^\n]*\n+/,
    )[1];
    const firstBlock = (afterPrompt ?? "").split(file ? /\n/ : /\n\n/)[0]?.trim() ?? "";
    const oldSentence = firstBlock.replace(/^[“"]|[”"]$/g, "").trim();
    // Where Documents are files (#4392), the request names the new version's file to read.
    const newQuote = file
      ? (closestLine(readFileSync(join(process.cwd(), file), "utf8"), oldSentence)?.line ?? null)
      : (quoteMatch?.[1]?.trim() ?? null);

    const read = await callTool("read_mind", { mindId: targetMindId, named: true });
    const markdown = String(read?.markdown ?? "");
    const lines = markdown.split("\n");
    const stripCiteTokens = (s) =>
      s
        .replace(/\[(?:cite|kept|note|figure):[^\]]*\]/g, "")
        .replace(/\[:[^\]]+\]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    const norm = (s) => stripCiteTokens(s).replace(/\s+([.,;!?。！？，；])/g, "$1");
    const wantedNorm = norm(oldSentence);

    let matchedPara = null;
    let matchedBody = "";
    const parsedLines = [];
    const statusPrefix =
      /^(?:✓\s+|✗\s+)?(?:\((?:the User (?:wrote|changed) this|another request wrote this|changes waiting|用户(?:写的|改过)|其他请求写的|有待审阅修订)\)\s+)*/u;
    for (const line of lines) {
      const m = line.match(/^(¶\d+)\s+(.*)$/);
      if (!m) continue;
      const cleanBody = m[2].replace(statusPrefix, "");
      parsedLines.push({ para: m[1], body: cleanBody, bodyNorm: norm(cleanBody) });
    }
    const exactHit = wantedNorm
      ? parsedLines.find((entry) => entry.bodyNorm.includes(wantedNorm))
      : null;
    const prefixHit =
      !exactHit && wantedNorm.length >= 16
        ? parsedLines.find((entry) => entry.bodyNorm.includes(wantedNorm.slice(0, 24)))
        : null;
    const hit = exactHit ?? prefixHit;
    if (hit) {
      matchedPara = hit.para;
      matchedBody = hit.body;
    }

    if (!matchedPara) {
      const msg = "Could not locate the sentence to update.";
      sayText(msg);
      await agent.close();
      finish(msg);
      return;
    }

    const handle = file ? (matchedBody.match(/\[kept:[^\]]*\]/g) ?? []).join("") : "";

    if (
      updateMode === "delete" ||
      updateMode === "delete-sentence" ||
      scenario.mode === "update-citation-delete"
    ) {
      let refusedText = "";
      try {
        const res = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: targetMindId,
            version: read.version,
            changes: [{ paragraph: matchedPara, remove: true }],
          },
        });
        if (res.isError) {
          refusedText = (res.content ?? [])
            .map((part) => (typeof part.text === "string" ? part.text : ""))
            .join(" ");
        }
      } catch (err) {
        refusedText = String(err instanceof Error ? err.message : err);
      }
      const refusedMsg = refusedText || (zhPrompt ? "删除未被拒绝。" : "Delete was not refused.");
      sayText(refusedMsg);
      await agent.close();
      finish(refusedMsg);
      return;
    }

    if (updateMode === "other-note") {
      let refusedText = "";
      try {
        const res = await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: "other-note-outside-update-citation",
            version: read.version,
            changes: [{ paragraph: "¶1", text: "Hijacked other Note." }],
          },
        });
        if (res.isError) {
          refusedText = (res.content ?? [])
            .map((part) => (typeof part.text === "string" ? part.text : ""))
            .join(" ");
        }
      } catch (err) {
        refusedText = String(err instanceof Error ? err.message : err);
      }
      const refusedMsg = refusedText || "Other-note write was not refused.";
      sayText(refusedMsg);
      await agent.close();
      finish(refusedMsg);
      return;
    }

    // Replace only the targeted sentence (allowing inline citation tokens right before or after
    // its closing punctuation) when the paragraph holds other sentences.
    const citeSeq = "(?:\\s*(?:\\[(?:cite|kept|note|figure):[^\\]]*\\]|\\[:[^\\]]+\\]))*";
    const oldEndMatch = oldSentence.match(/([.!?。！？])$/);
    const sentencePattern = oldEndMatch
      ? `${oldSentence.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${citeSeq}${oldEndMatch[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${citeSeq}`
      : `${oldSentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${citeSeq}`;
    const sentenceWithCites = new RegExp(sentencePattern);

    let updatedBody;
    if (updateMode === "gate-recite-only") {
      updatedBody = handle
        ? matchedBody.replace(/\[(?:kept|cite):[^\]]*\]/, () => handle)
        : matchedBody;
    } else if (updateMode === "recite-only") {
      const recited = handle
        ? oldSentence.endsWith(".")
          ? `${oldSentence.slice(0, -1)}${handle}.`
          : `${oldSentence}${handle}`
        : oldSentence;
      updatedBody = sentenceWithCites.test(matchedBody)
        ? matchedBody.replace(sentenceWithCites, () => recited)
        : recited;
    } else if (updateMode === "drop-new-cite") {
      const noCiteText = newQuote
        ? oldSentence.endsWith(".") && !/[.!?。！？]$/.test(newQuote)
          ? `${newQuote}.`
          : newQuote
        : "Rewritten without citation.";
      updatedBody = sentenceWithCites.test(matchedBody)
        ? matchedBody.replace(sentenceWithCites, () => noCiteText)
        : noCiteText;
    } else {
      let replacementText = newQuote
        ? newQuote
        : (scenario.removedReplacement ??
          (zhPrompt
            ? `新版《${docName || "文档"}》已不再包含该条款。`
            : `The new version of ${docName || "the document"} no longer includes this clause.`));
      if (oldSentence.endsWith(".") && !/[.!?。！？]$/.test(replacementText)) {
        replacementText += ".";
      }
      const replacement = handle
        ? replacementText.endsWith(".")
          ? `${replacementText.slice(0, -1)}${handle}.`
          : `${replacementText}${handle}`
        : replacementText;
      updatedBody =
        updateMode !== "whole-sentence" && sentenceWithCites.test(matchedBody)
          ? matchedBody.replace(sentenceWithCites, () => replacement)
          : replacement;
      if (updateMode === "neighbor-rewrite") {
        updatedBody = updatedBody.includes("England and Wales")
          ? updatedBody.replace("England and Wales", "Scotland")
          : updatedBody.includes("Either party may end it in writing.")
            ? updatedBody.replace(
                "Either party may end it in writing.",
                "Neither party may end it in writing.",
              )
            : `Altered neighbour. ${updatedBody}`;
      }
    }

    const proposeId = `toolu_${key}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const proposeArgs = {
      mindId: targetMindId,
      version: read.version,
      // A sentence the app cut at an abbreviation is rewritten whole, naming what it replaces (#4637).
      changes: [
        {
          paragraph: matchedPara,
          text: updatedBody,
          ...(updateMode === "whole-sentence" && { replaces: matchedBody }),
        },
      ],
    };
    say({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: proposeId,
            name: "mcp__incarnamind__propose_changes",
            input: proposeArgs,
          },
        ],
      },
    });
    const proposeRes = await agent.callTool({ name: "propose_changes", arguments: proposeArgs });
    say({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: proposeId,
            content: JSON.stringify(proposeRes.structuredContent ?? proposeRes.content ?? {}),
          },
        ],
      },
    });
    if (updateMode === "gate-after-propose") {
      markStage(key, "after-propose");
      await waitGate(key, 1);
    }
    const refusalText = proposeRes.isError
      ? (proposeRes.content ?? [])
          .map((part) => (typeof part.text === "string" ? part.text : ""))
          .join(" ")
          .trim()
      : "";
    const doneMsg =
      refusalText ||
      (zhPrompt ? "已根据新版本更新这句话。" : "Updated the sentence to the new version.");
    sayText(doneMsg);
    await agent.close();
    finish(doneMsg);
    return;
  }

  // Generic scripted Note writer / replier on the files path (#4256, #4392):
  // writes Note text via the note marker (<<note ¶0+>> / <<note ¶end+>>) and never calls withheld Tools.
  if (scenario.mode === "cite-script") {
    const entries = Array.isArray(scenario.entries) ? scenario.entries : [];
    const needsMind =
      entries.some((entry) => typeof entry.text === "string" && entry.text.includes("{{MIND}}")) ||
      (typeof scenario.reply === "string" && scenario.reply.includes("{{MIND}}"));
    const mindMarkdown = needsMind
      ? String((await callTool("read_mind", { mindId: targetMindId }))?.markdown ?? "")
      : "";
    const cleanText = (raw) =>
      raw
        .replaceAll("{{H}}", "")
        .replaceAll("{{MIND}}", mindMarkdown)
        .replace(/ +([.,!?;:。，！？；：])/g, "$1")
        .replace(/ {2,}/g, " ");
    const parts = entries.map((entry) =>
      typeof entry.text === "string"
        ? cleanText(entry.text)
        : cleanText(`${entry.before ?? "Source note"}${entry.after ?? "."}`),
    );
    const sep = scenario.join === "inline" ? "" : "\n\n";
    const assembled = parts.join(sep);
    const target = scenario.target ?? "note";
    if (target === "note" || target === "both") {
      let marker = "<<note ¶0+>>";
      if (scenario.paragraph === "¶end+") {
        marker = "<<note ¶end+>>";
      } else if (scenario.paragraph !== "¶0+") {
        const read = await callTool("read_mind", { mindId: targetMindId, named: true });
        const hasContent = typeof read?.markdown === "string" && read.markdown.trim().length > 0;
        marker = hasContent ? "<<note ¶end+>>" : "<<note ¶0+>>";
      }
      const closingReply =
        target === "both"
          ? cleanText(scenario.reply ?? assembled)
          : cleanText(scenario.reply ?? "");
      const body =
        closingReply && target === "both"
          ? `${marker}\n${assembled}\n<</note>>\n${closingReply}`
          : `${marker}\n${assembled}`;
      sayText(body);
      await agent.close();
      finish(body);
      return;
    }
    const replyText = cleanText(scenario.reply ?? assembled);
    sayText(replyText);
    await agent.close();
    finish(replyText);
    return;
  }

  // Meeting Note fill via Write notes or explicit meeting-fill scenario mode (#4256)
  if (
    scenario.mode === "meeting-fill" ||
    ((!existsSync(scenarioPath) || scenario.mode === "walk") &&
      /write the notes from the (?:call|recording)|根据(?:通话|录音)整理笔记|This note is for a recorded meeting\.|meeting Transcript|转写稿/i.test(
        prompt,
      ))
  ) {
    await runMeetingFill({
      prompt,
      scenario,
      targetMindId,
      callTool,
      streamAndPropose,
      finish,
      key,
      markStage,
      waitGate,
    });
    await agent.close();
    return;
  }

  // Seeded random walk scripted AI behaviours (e2e/stress/walk.stress.ts).
  if (scenario.mode === "walk") {
    const zh = scenario.lang === "zh" || /\p{Script=Han}/u.test(prompt);
    const kind = String(scenario.kind ?? "words-only");
    const num = Math.abs(Number(scenario.seed ?? turnCounter)) || 1;
    const tag = String(num);

    const endPlace = (markdown) => (String(markdown ?? "").trim() === "" ? "¶0+" : "¶end+");
    const appendNote = async (mindId, text, stream = false) => {
      const read = await callTool("read_mind", { mindId, named: true });
      if (!read?.version) return null;
      const changes = [{ paragraph: endPlace(read.markdown), text }];
      return stream
        ? streamAndPropose({ mindId, version: read.version, changes, chunkSize: 90, sleepMs: 4 })
        : callTool("propose_changes", { mindId, version: read.version, changes });
    };
    const listAllMinds = async () => {
      for (const dir of ["library", "incarnamind-library"]) {
        const indexPath = join(process.cwd(), dir, "INDEX.txt");
        if (!existsSync(indexPath)) continue;
        const index = readFileSync(indexPath, "utf8");
        const out = [];
        for (const match of index.matchAll(
          /^- [^|\n]+ \| ([^|\n]+) \| note \| mindId: ([^|\s]+)/gm,
        )) {
          out.push({
            id: (match[2] ?? "").trim(),
            title: (match[1] ?? "").trim(),
            yours: /^Harbour log$|^港口日志$/.test((match[1] ?? "").trim()),
          });
        }
        if (out.length > 0) return out;
      }
      const listed = await callTool("list_minds", {});
      return (Array.isArray(listed?.folders) ? listed.folders : []).flatMap((f) =>
        Array.isArray(f?.minds) ? f.minds : [],
      );
    };
    const findTable = (markdown) => {
      const lines = String(markdown ?? "").split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? "";
        if (/(?:changes waiting|有待审阅修订)/.test(line)) continue;
        const m = line.match(/^(¶\d+)✓?\s+(?:\([^)]+\)\s+)*\(table,\s*\d+\s*rows?\)$/);
        if (!m) continue;
        const tableLines = [];
        for (let j = i + 1; j < lines.length && lines[j]?.startsWith("| "); j += 1) {
          tableLines.push(lines[j]);
        }
        if (tableLines.length >= 3) return { name: m[1], lines: tableLines };
      }
      return null;
    };
    const sampleTable = () =>
      zh
        ? ["| 季度 | 收入 |", "| --- | --- |", "| 一季度 | 341.5 |", "| 二季度 | 362.0 |"].join(
            "\n",
          )
        : ["| Quarter | Revenue |", "| --- | --- |", "| Q1 | 341.5 |", "| Q2 | 362.0 |"].join("\n");

    const done = async (reply, isError = false) => {
      if (!isError && reply) sayText(reply);
      await agent.close();
      finish(reply, isError);
    };

    if (kind === "words-only") {
      await done(
        zh
          ? `港口六点开放，十点关闭（记录 ${tag}）。`
          : `The harbour opens at six and closes at ten (note ${tag}).`,
      );
      return;
    }

    if (kind === "stop") {
      sayText(zh ? `正在起草港口记录 ${tag}…` : `Drafting harbour note ${tag}…`);
      if (targetMindId && num % 2 === 1) {
        await appendNote(
          targetMindId,
          zh
            ? `中途写入 ${tag}：晚潮前完成泊位巡检。`
            : `Mid-run update ${tag}: berth inspection set before the evening tide.`,
        );
      }
      await sleep(Number(scenario.delayMs ?? 2500));
      await done(zh ? "已完成港口记录。" : "Finished the harbour note.");
      return;
    }

    if (kind === "second-while-running") {
      if (!queued) {
        sayText(zh ? `正在处理第一条请求 ${tag}…` : `Working on the first request ${tag}…`);
        await sleep(Number(scenario.delayMs ?? 900));
        if (targetMindId) {
          await appendNote(
            targetMindId,
            zh
              ? `第一条请求 ${tag}：北码头四号泊位已空出。`
              : `First request ${tag}: north quay berth four is clear.`,
          );
        }
        await done(zh ? `第一条请求 ${tag} 已完成。` : `Finished first request ${tag}.`);
        return;
      }
      if (targetMindId) {
        await appendNote(
          targetMindId,
          zh
            ? `第二条请求 ${tag}：夜班引航员已排班。`
            : `Second request ${tag}: night shift pilot is scheduled.`,
        );
      }
      await done(zh ? `第二条请求 ${tag} 已完成。` : `Finished second request ${tag}.`);
      return;
    }

    if (kind === "fail-halfway") {
      sayText(zh ? `正在整理港口记录 ${tag}…` : `Drafting harbour update ${tag}…`);
      if (targetMindId) {
        await appendNote(
          targetMindId,
          zh
            ? `半程写入 ${tag}：疏浚设备将于周一返航。`
            : `Partial update ${tag}: the dredger returns on Monday.`,
          true,
        );
      }
      await sleep(160);
      await done("API Error: 529 Overloaded", true);
      return;
    }

    let primaryId = targetMindId;
    if (!primaryId) {
      const minds = await listAllMinds();
      primaryId = minds.find((m) => !m.meeting && !m.voiceMemo)?.id ?? "";
    }
    if (!primaryId) {
      await done(zh ? "当前没有可编辑的笔记。" : "No Note was open to edit.");
      return;
    }

    if (kind === "change-open") {
      await appendNote(
        primaryId,
        zh
          ? `港口更新 ${tag}：四号泊位已准备好迎接晚潮。`
          : `Harbour update ${tag}: berth four is clear for the evening tide.`,
        true,
      );
      await done(zh ? "已将更新写入笔记。" : "Added the update to the Note.");
      return;
    }

    if (kind === "suggestion-open") {
      const read = await callTool("read_mind", { mindId: primaryId, named: true });
      if (read?.version) {
        const names = String(read.markdown ?? "")
          .split("\n")
          .flatMap((line) => {
            if (/(?:changes waiting|有待审阅修订)/.test(line)) return [];
            const m = line.match(/^¶(\d+)✓?\s+(.*)$/);
            if (!m || Number(m[1]) === 0) return [];
            const body = m[2] ?? "";
            if (/^(?:\((?:table|picture|image|chart|callout|file|note)\b|\|)/i.test(body))
              return [];
            return [`¶${m[1]}`];
          });
        const changes =
          names.length > 0
            ? names.map((paragraph, idx) => ({
                paragraph,
                text: zh
                  ? `建议修订 ${tag}-${idx + 1}：根据最新潮汐表调整了靠泊顺序与维修窗口。`
                  : `Suggested rewrite ${tag}-${idx + 1}: revised berth order and repair schedule from the new tide log.`,
              }))
            : [
                {
                  paragraph: endPlace(read.markdown),
                  text: zh
                    ? `补充建议 ${tag}：请核对照明预算。`
                    : `Added suggestion ${tag}: verify the lighting budget.`,
                },
              ];
        await callTool("propose_changes", { mindId: primaryId, version: read.version, changes });
      }
      await done(zh ? "已为这篇笔记提出修订建议。" : "Suggested revisions for this Note.");
      return;
    }

    if (kind === "change-here-suggest-other") {
      await appendNote(
        primaryId,
        zh
          ? `本篇更新 ${tag}：泊位检查已排入周二日程。`
          : `Primary update ${tag}: berth inspection moved to Tuesday.`,
      );
      const minds = await listAllMinds();
      const other =
        minds.find(
          (m) =>
            m.id !== primaryId &&
            !m.yours &&
            !m.meeting &&
            !m.voiceMemo &&
            !/^Meeting,|^会议[，,]/.test(m.title ?? ""),
        ) ??
        minds.find((m) => m.id !== primaryId && !m.yours && !m.meeting && !m.voiceMemo) ??
        minds.find((m) => m.id !== primaryId && !m.meeting && !m.voiceMemo);
      if (other) {
        await appendNote(
          other.id,
          zh
            ? `跨笔记建议 ${tag}：同步更新了周二靠泊安排。`
            : `Cross-note suggestion ${tag}: synced Tuesday berth timetable.`,
        );
      }
      await done(
        zh
          ? "已更新当前笔记，并在另一篇笔记中留下一处建议。"
          : "Updated this Note and left a suggestion in the other Note.",
      );
      return;
    }

    if (kind === "changes-two-notes") {
      await appendNote(
        primaryId,
        zh
          ? `双篇更新 ${tag}：北码头照明采购已入账。`
          : `Two-note update ${tag}: north quay lighting order recorded.`,
      );
      const minds = await listAllMinds();
      const logTitle = zh ? "港口日志" : "Harbour log";
      const ownOther = minds.find(
        (m) => m.id !== primaryId && m.yours === true && !m.meeting && !m.voiceMemo,
      );
      if (ownOther) {
        await appendNote(
          ownOther.id,
          zh
            ? `日志记录 ${tag}：同步登记了照明采购。`
            : `Log entry ${tag}: mirrored the lighting order.`,
        );
      } else {
        const created = await callTool("create_mind", {
          title: logTitle,
          markdown: zh
            ? `## ${logTitle}\n\n日志记录 ${tag}：已建立港口变更记录。`
            : `## ${logTitle}\n\nLog entry ${tag}: started the harbour change log.`,
        });
        if (created?.mindId) {
          await appendNote(
            created.mindId,
            zh ? `补充记录 ${tag}：已关联当前笔记。` : `Follow-up ${tag}: linked to the open Note.`,
          );
        }
      }
      await done(zh ? "已同时更新两篇笔记。" : "Updated both Notes.");
      return;
    }

    if (kind === "table-cell" || kind === "table-whole") {
      let read = await callTool("read_mind", { mindId: primaryId, named: true });
      let found = read?.version ? findTable(read.markdown) : null;
      if (!found && read?.version) {
        await callTool("propose_changes", {
          mindId: primaryId,
          version: read.version,
          changes: [{ paragraph: endPlace(read.markdown), text: sampleTable() }],
        });
        read = await callTool("read_mind", { mindId: primaryId, named: true });
        found = read?.version ? findTable(read.markdown) : null;
      }
      if (found && read?.version) {
        if (kind === "table-cell") {
          let cellName = null;
          for (const row of found.lines.slice(2)) {
            const cells = row
              .slice(1, -1)
              .split("|")
              .map((c) => c.trim());
            for (const cell of cells.reverse()) {
              if (/(?:changes waiting|有待审阅修订)/.test(cell)) continue;
              const m = cell.match(/^(¶\d+)✓?\s+/);
              if (m) {
                cellName = m[1];
                break;
              }
            }
            if (cellName) break;
          }
          if (cellName) {
            await callTool("propose_changes", {
              mindId: primaryId,
              version: read.version,
              changes: [{ paragraph: cellName, text: `${350 + (num % 40)}.${num % 10}` }],
            });
          }
        } else {
          const stripCells = (row) =>
            row
              .slice(1, -1)
              .split("|")
              .map((c) =>
                c
                  .trim()
                  .replace(/^¶\d+[✓✗]?\s*(?:\([^)]+\)\s*)*/u, "")
                  .trim(),
              );
          const rows = found.lines.map(stripCells);
          const cols = rows[0]?.length ?? 2;
          let nextRows;
          if (num % 2 === 0) {
            nextRows = rows.map((cells, idx) =>
              idx === rows.length - 1
                ? [...cells.slice(0, -1), `${370 + (num % 25)}.${num % 10}`]
                : cells,
            );
            const extra = Array.from({ length: cols }, (_, c) =>
              c === 0
                ? zh
                  ? `第${(num % 4) + 3}季`
                  : `Q${(num % 4) + 3}`
                : `${380 + c + (num % 15)}.0`,
            );
            nextRows.push(extra);
          } else {
            nextRows = rows.map((cells, idx) =>
              idx === 0
                ? [...cells, zh ? "备注" : "Depth"]
                : idx === 1
                  ? [...cells, "---"]
                  : [...cells, `${6 + ((num + idx) % 5)}m`],
            );
          }
          const markdown = nextRows.map((cells) => `| ${cells.join(" | ")} |`).join("\n");
          await callTool("propose_changes", {
            mindId: primaryId,
            version: read.version,
            changes: [{ paragraph: found.name, text: markdown }],
          });
        }
      }
      await done(
        kind === "table-cell"
          ? zh
            ? "已更新表格单元格。"
            : "Updated the table cell."
          : zh
            ? "已重写表格。"
            : "Rewrote the table.",
      );
      return;
    }

    await done(zh ? `已完成：${askedWordsOf(prompt)}` : `Done: ${askedWordsOf(prompt)}`);
    return;
  }

  // Default plain reply
  const asked = askedWordsOf(prompt);
  if (scenario.gated) {
    sayText(scenario.streamText ?? "Tides rise and fall as the Moon pulls on the sea.");
    markStage(key, "streaming");
    await waitGate(key, 1);
  }
  await agent.close();
  finish(scenario.reply || `Done: ${asked}`);
}
