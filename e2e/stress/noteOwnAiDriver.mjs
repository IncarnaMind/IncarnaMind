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
    while (current) {
      takeMessage(current);
      await runTurn(current);
      current = pending.shift() ?? null;
    }
  } finally {
    busy = false;
  }
});

async function runTurn(message) {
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
  await agent.connect(new StdioClientTransport({ ...serverOf(), stderr: "pipe" }));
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
    const res = await agent.callTool({ name, arguments: toolArgs });
    say({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: JSON.stringify(res.structuredContent ?? res.content ?? {}),
          },
        ],
      },
    });
    return res.structuredContent;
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
    let batch = await callTool("check_mind_yourself", { mindId: targetMindId });
    let totalMarked = 0;
    for (let round = 0; round < 50; round += 1) {
      const sentences = Array.isArray(batch?.sentences) ? batch.sentences : [];
      const task = typeof batch?.task === "string" ? batch.task : "";
      if (sentences.length === 0 || !task) break;
      const results = sentences.map((sentence) => {
        const text = String(sentence.text ?? "");
        let best = null;
        for (const entry of library) {
          const match = closestLine(entry.text, text);
          if (match && (!best || match.score > best.score)) {
            best = { file: entry.file, quote: match.line, score: match.score };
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
            name: "mcp__incarnamind__read_passages",
            input: { documentId: scenario.docId, cited: true },
          },
        ],
      },
    });
    markStage(key, "during-tool");
    await waitGate(key, 1);
    const res = await agent.callTool({
      name: "read_passages",
      arguments: { documentId: scenario.docId, cited: true },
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

  // N1: Question answered with Citations (including deep PDF page)
  if (scenario.mode === "question-cited") {
    const docIds = scenario.docIds ?? [];
    const tokens = [];
    for (const docId of docIds) {
      const read = await callTool("read_passages", { documentId: docId, cited: true });
      const passages = Array.isArray(read?.passages) ? read.passages : [];
      for (const p of passages) {
        const text = String(p.text ?? "");
        if (scenario.quoteMatch && !text.includes(scenario.quoteMatch)) continue;
        if (scenario.quoteMatch) {
          // Handles prefix each sentence (`[:P.Sxx] Sentence text`), so pick the last handle BEFORE quoteMatch
          const at = text.indexOf(scenario.quoteMatch);
          const before = text.slice(0, at);
          const allBefore = before.match(/\[:\d+\.\d+[a-z]{2}\]/g);
          const match = allBefore?.at(-1);
          if (match) {
            tokens.push(match);
            break;
          }
        }
        const match = text.match(/\[:\d+\.\d+[a-z]{2}\]/);
        if (match) {
          tokens.push(match[0]);
          break;
        }
      }
      if (tokens.length === 0 && passages[0]?.text) {
        const match = String(passages[0].text).match(/\[:\d+\.\d+[a-z]{2}\]/);
        if (match) tokens.push(match[0]);
      }
    }
    const reply =
      scenario.lang === "zh"
        ? `根据文档记录，鹿特丹港区在 2026 年第三季度共完成 4,820 次集装箱吊装 ${tokens[0] ?? ""}。`
        : `According to the report, Rotterdam terminal completed 4,820 container lifts during Q3 2026 ${tokens[0] ?? ""}.`;
    sayText(reply);
    await agent.close();
    finish(reply);
    return;
  }

  // Helper to collect N citation handles from docs with exact sentence quotes
  const collectHandles = async (docIds, limit) => {
    const collected = [];
    const handleRe = /\[:\d+\.\d+[a-z]{2}\]/g;
    for (const docId of docIds) {
      if (collected.length >= limit) break;
      const read = await callTool("read_passages", { documentId: docId, cited: true });
      const passages = Array.isArray(read?.passages) ? read.passages : [];
      for (const p of passages) {
        const text = String(p.text ?? "");
        const lines = text.split("\n");
        for (const l of lines) {
          const matches = [...l.matchAll(handleRe)];
          for (let i = 0; i < matches.length; i += 1) {
            if (collected.length >= limit) break;
            const m = matches[i];
            const handle = m[0];
            const start = (m.index ?? 0) + handle.length;
            const end = i + 1 < matches.length ? (matches[i + 1].index ?? l.length) : l.length;
            const quote = l.slice(start, end).replace(/\s+/g, " ").trim();
            collected.push({ handle, docId, quote });
          }
          if (collected.length >= limit) break;
        }
        if (collected.length >= limit) break;
      }
    }
    return collected;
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
    const handles = await collectHandles(scenario.docIds ?? [], 3);
    const body =
      scenario.lang === "zh"
        ? [
            "## 运营三点摘要",
            "",
            `- 第一点：西雅图枢纽第 1 条航线季度货运量保持强劲增长 ${handles[0]?.handle ?? ""}。`,
            `- 第二点：鹿特丹枢纽持续提升港口吞吐效率 ${handles[1]?.handle ?? ""}。`,
            `- 第三点：新加坡枢纽整体运营利润率稳步改善 ${handles[2]?.handle ?? ""}。`,
          ].join("\n")
        : [
            "## Three-Point Operations Summary",
            "",
            `- First point: Seattle Hub corridor 1 delivered strong quarterly freight volume ${handles[0]?.handle ?? ""}.`,
            `- Second point: Rotterdam Hub sustained high throughput across corridors ${handles[1]?.handle ?? ""}.`,
            `- Third point: Singapore Hub maintained resilient operating margins ${handles[2]?.handle ?? ""}.`,
          ].join("\n");
    let version;
    let paragraph = "¶0+";
    if (scenario.append) {
      const read = await callTool("read_mind", { mindId: targetMindId, named: true });
      version = read?.version;
      paragraph = "¶end+";
    }
    const handleMap = new Map(handles.map((h) => [h.handle, h]));
    writeExpectedManifest(extractExpectedBlocks(body, handleMap));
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

  // N3: 3,000-word report with a 25-row table and 100 Citations
  if (scenario.mode === "long-report-100-cites") {
    const handles = await collectHandles(scenario.docIds ?? [], 100);
    const sections = [];
    sections.push(
      scenario.lang === "zh"
        ? "# 2026 年全球枢纽运营深度报告（100 处引用）"
        : "# 2026 Global Hub Operations Comprehensive Report (100 Citations)",
    );
    sections.push("");

    // 75 body paragraphs (~40 words each => ~3,000+ words) with 1 Citation each (75 citations)
    for (let i = 0; i < 75; i += 1) {
      const h = handles[i]?.handle ?? "";
      const marker = `SEC-${String(i + 1).padStart(3, "0")}`;
      if (i % 15 === 0) {
        sections.push(
          scenario.lang === "zh"
            ? `## 第 ${Math.floor(i / 15) + 1} 部分：区域走廊表现分析`
            : `## Section ${Math.floor(i / 15) + 1}: Regional Corridor Performance Review`,
        );
        sections.push("");
      }
      const para =
        scenario.lang === "zh"
          ? `条目 ${marker}：该走廊在 2026 年季度调度复盘中展现出稳定的周转能力与舱位利用率，运营团队通过提前排班、优化冷链装卸窗口以及加强岸电协同，使单箱等待时长明显缩短并保持较高准点表现 ${h}。同时各站点持续跟踪能耗、加班工时与设备维护周期，确保高峰期运力平稳衔接并降低突发延误风险。`
          : `Entry ${marker}: Operational review across this regional corridor confirmed disciplined vessel turnaround, steady berth utilization, and predictable cold-chain transfer windows throughout the 2026 schedule ${h}. Dispatch teams coordinated early manifest verification, shore-power readiness, crane preventative maintenance, and balanced shift rosters so peak cargo arrivals cleared without backlogs or avoidable overtime expenses.`;
      sections.push(para);
      sections.push("");
    }

    // 25-row summary table carrying the remaining 25 Citations (total = 100 Citations!)
    sections.push(
      scenario.lang === "zh" ? "## 走廊指标汇总表" : "## Corridor Metrics Summary Table",
    );
    sections.push("");
    sections.push(
      scenario.lang === "zh"
        ? "| 编号 | 走廊区域 | 核验记录 |"
        : "| Row | Corridor | Verified Record |",
    );
    sections.push("| --- | --- | --- |");
    for (let r = 0; r < 25; r += 1) {
      const idx = 75 + r;
      const h = handles[idx]?.handle ?? "";
      const rowCode = `TBL-${String(r + 1).padStart(2, "0")}`;
      sections.push(
        scenario.lang === "zh"
          ? `| ${rowCode} | 走廊 ${idx + 1} | 季度运营数据已核验 ${h} |`
          : `| ${rowCode} | Corridor ${idx + 1} | Quarterly corridor record verified ${h} |`,
      );
    }

    const reportText = sections.join("\n");
    const handleMap = new Map(handles.map((h) => [h.handle, h]));
    writeExpectedManifest(extractExpectedBlocks(reportText, handleMap));
    await streamAndPropose({
      mindId: targetMindId,
      changes: [{ paragraph: "¶0+", text: reportText }],
      chunkSize: 450,
      sleepMs: 2,
    });
    await agent.close();
    finish(
      scenario.lang === "zh"
        ? `已将包含表格与 ${handles.length} 处引用的长报告写入笔记。`
        : `Wrote the 3,000-word report with a 25-row table and ${handles.length} Citations into the Note.`,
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
    const handles = scenario.docIds?.length ? await collectHandles(scenario.docIds, 5) : [];
    const resolveParagraph = (c) => {
      if (c.paragraph || !c.matchText) return c.paragraph;
      const line = String(read?.markdown ?? "")
        .split("\n")
        .find((l) => l.includes(c.matchText));
      return line?.match(/^(¶\d+)/)?.[1] ?? "¶1";
    };
    const changes = (scenario.changes ?? []).map((c, idx) => {
      const { matchText: _matchText, ...rest } = c;
      return {
        ...rest,
        paragraph: resolveParagraph(c),
        ...(typeof c.text === "string"
          ? {
              text: c.text.replaceAll(
                "{{H}}",
                handles[idx % Math.max(1, handles.length)]?.handle ?? "",
              ),
            }
          : {}),
      };
    });
    const handleMap = new Map(handles.map((h) => [h.handle, h]));
    writeExpectedManifest({
      changes: changes.map((c) => ({
        paragraph: c.paragraph,
        ...extractExpectedBlocks(c.text ?? "", handleMap),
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
    const handles = scenario.docIds?.length ? await collectHandles(scenario.docIds, 2) : [];
    markStage(key, "running");
    if (scenario.gated) await waitGate(key, 1);
    const read = await callTool("read_mind", { mindId: targetMindId, named: true });
    const marker = scenario.marker || `NOTE-${key}`;
    const text =
      scenario.lang === "zh"
        ? `并发写入标记 ${marker}：该段落仅属于当前笔记，引用核验正常 ${handles[0]?.handle ?? ""}。`
        : `Concurrent write marker ${marker}: This paragraph belongs exclusively to this Note with verified citation ${handles[0]?.handle ?? ""}.`;
    const handleMap = new Map(handles.map((h) => [h.handle, h]));
    writeExpectedManifest(extractExpectedBlocks(text, handleMap));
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

  // N12: Summarize 10 long Transcripts
  if (scenario.mode === "ten-transcripts-summary") {
    const docIds = scenario.docIds ?? [];
    const lines = [
      scenario.lang === "zh"
        ? "## 十份访谈转写稿综合摘要"
        : "## Summary Across Ten Interview Transcripts",
      "",
    ];
    const handleMap = new Map();
    const handleRe = /\[:\d+\.\d+[a-z]{2}\]/g;
    for (let i = 0; i < docIds.length; i += 1) {
      const read = await callTool("read_passages", { documentId: docIds[i], cited: true });
      const passages = Array.isArray(read?.passages) ? read.passages : [];
      let handle = "";
      for (const p of passages) {
        for (const l of String(p.text ?? "").split("\n")) {
          const matches = [...l.matchAll(handleRe)];
          if (matches.length > 0) {
            const m = matches[0];
            handle = m[0];
            const start = (m.index ?? 0) + handle.length;
            const end = matches.length > 1 ? (matches[1].index ?? l.length) : l.length;
            const quote = l.slice(start, end).replace(/\s+/g, " ").trim();
            handleMap.set(handle, { handle, docId: docIds[i], quote });
            break;
          }
        }
        if (handle) break;
      }
      lines.push(
        scenario.lang === "zh"
          ? `- 访谈 ${i + 1} 要点：泊位 ${i + 1} 早高峰延误及通道扩容建议已核实 ${handle}。`
          : `- Interview ${i + 1} takeaway: Berth ${i + 1} morning delay and lane expansion recommendation verified ${handle}.`,
      );
    }
    const read = await callTool("read_mind", { mindId: targetMindId, named: true });
    const summaryText = lines.join("\n");
    writeExpectedManifest(extractExpectedBlocks(summaryText, handleMap));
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

    let handle = "";
    if (file) {
      handle = (matchedBody.match(/\[kept:[^\]]*\]/g) ?? []).join("");
    } else if (newQuote) {
      const found = await callTool("search", { query: newQuote, cited: true });
      const passages = Array.isArray(found?.passages) ? found.passages : [];
      const handleRe = /\[:\d+\.\d+[a-z]{2}\]/g;
      // A handle can fall inside the quote where the passage splits at an abbreviation (#4637).
      const quoteAt = (text) =>
        text.includes(newQuote) ? text.indexOf(newQuote) : text.indexOf(newQuote.slice(-20));
      for (const p of passages) {
        const text = String(p.text ?? "");
        if (quoteAt(text) !== -1) {
          const before = text.slice(0, quoteAt(text));
          const allBefore = before.match(handleRe);
          handle = allBefore?.at(-1) ?? "";
          if (handle) break;
        }
      }
      if (!handle && passages[0]) {
        const readDoc = await callTool("read_passages", {
          documentId: passages[0].documentId,
          cited: true,
        });
        for (const p of readDoc?.passages ?? []) {
          const text = String(p.text ?? "");
          if (quoteAt(text) !== -1) {
            const before = text.slice(0, quoteAt(text));
            handle = before.match(handleRe)?.at(-1) ?? "";
            if (handle) break;
          }
        }
      }
    }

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
      const recited =
        !file && handle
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
    (!existsSync(scenarioPath) &&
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
