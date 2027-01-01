#!/usr/bin/env node
/**
 * Scripted ACP v1 fake binary for `--dry-run` verification of all six live scripts.
 *
 * Speaks `--version`, `initialize`, `session/new`, `session/load`, `session/prompt`, and
 * `session/cancel`. When `session/new` passes IncarnaMind's MCP server, spawns it over stdio and
 * calls real IncarnaMind Tools (`search`, `read_passages`, `propose_changes`, `check_mind_yourself`,
 * `report_check`). Emits real `session/request_permission` asks on both Note and standalone runs
 * so Allow once handling and `raw-asks.jsonl` wire capture are exercised end-to-end. While the file
 * `INCARNAMIND_DRY_PROMPT_HOLD_FILE` names exists, `session/prompt` waits; then, while the one
 * `INCARNAMIND_DRY_PROMPT_FAULT_FILE` names exists, it fails with a usage limit.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadDryRunHandlers } from "./dryRunShapes.mjs";

const rawArgs = process.argv.slice(2);
const claudeCliMode = rawArgs.includes("--claude-cli");
const codexCliMode = rawArgs.includes("--codex-cli");
const cliArgs = rawArgs.filter((a) => a !== "--claude-cli" && a !== "--codex-cli");

if (cliArgs.includes("--version") || cliArgs.includes("-V") || cliArgs.includes("version")) {
  process.stdout.write(claudeCliMode ? "2.1.331 (Claude Code)\n" : "2099.12.31\n");
  process.exit(0);
}
if (claudeCliMode && cliArgs[0] === "auth") {
  process.stdout.write(`${JSON.stringify({ loggedIn: true })}\n`);
  process.exit(0);
}
if (claudeCliMode && cliArgs[0] === "purge") {
  process.exit(0);
}
if (codexCliMode && cliArgs[0] === "login" && cliArgs[1] === "status") {
  process.stdout.write("Logged in\n");
  process.exit(0);
}

let nextReqId = 1;
const pendingClientReplies = new Map();

function sendAcp(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendUpdate(sessionId, update) {
  sendAcp({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
}

function requestPermission(sessionId, toolCallId, title, kind, rawInput) {
  const id = `perm-${nextReqId++}`;
  sendUpdate(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId,
    title,
    kind,
    status: "pending",
    rawInput,
  });
  return new Promise((resolve) => {
    pendingClientReplies.set(id, resolve);
    sendAcp({
      jsonrpc: "2.0",
      id,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId, title, kind, status: "pending", rawInput },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Deny", kind: "reject_once" },
        ],
      },
    });
  });
}

/** Minimal stdio JSON-RPC MCP client so dryRunFake has zero external runtime dependencies. */
class StdioMcpClient {
  constructor(serverConfig) {
    const env = { ...process.env };
    if (Array.isArray(serverConfig.env)) {
      for (const item of serverConfig.env) {
        if (item && typeof item.name === "string" && typeof item.value === "string") {
          env[item.name] = item.value;
        }
      }
    } else if (serverConfig.env && typeof serverConfig.env === "object") {
      Object.assign(env, serverConfig.env);
    }
    this.child = spawn(serverConfig.command, serverConfig.args ?? [], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.nextId = 1;
    this.pending = new Map();
    let buffer = "";
    this.child.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.startsWith("{")) {
          try {
            const msg = JSON.parse(line);
            if (msg.id !== undefined && this.pending.has(msg.id)) {
              const { resolve, reject } = this.pending.get(msg.id);
              this.pending.delete(msg.id);
              if (msg.error) reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
              else resolve(msg.result);
            }
          } catch {
            // Ignore malformed line.
          }
        }
        nl = buffer.indexOf("\n");
      }
    });
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async start() {
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "dry-run-fake", version: "99.0.0" },
    });
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    await this.request("tools/list", {});
  }

  async callTool(name, args) {
    const result = await this.request("tools/call", { name, arguments: args });
    if (result?.isError) {
      throw new Error(result?.content?.[0]?.text ?? `Tool ${name} failed`);
    }
    return result?.structuredContent ?? result;
  }

  close() {
    this.child.kill();
  }
}

const sessions = new Map();

function extractHandles(passages) {
  const handles = [];
  const pattern = /(\[:[^\]]+\]|\[cite:[^\]]+\])\s*([^\n[]+)/g;
  for (const p of passages ?? []) {
    const text = typeof p.text === "string" ? p.text : "";
    let match = pattern.exec(text);
    while (match) {
      handles.push({
        token: match[1],
        text: match[2].trim(),
        document: String(p.document ?? ""),
        documentId: String(p.documentId ?? ""),
        passageText: text,
      });
      match = pattern.exec(text);
    }
  }
  return handles;
}

function findHandle(handles, needle) {
  return handles.find((h) => h.text.includes(needle))?.token ?? handles[0]?.token ?? "";
}

function extractPromptText(prompt) {
  if (typeof prompt === "string") return prompt;
  if (!Array.isArray(prompt)) return "";
  return prompt
    .map((block) => (block && typeof block.text === "string" ? block.text : ""))
    .join("\n");
}

function isChinese(text) {
  return /[\u4e00-\u9fff]/.test(text);
}

let dryRunHandlersPromise = null;

function dryRunHandlers() {
  dryRunHandlersPromise ??= loadDryRunHandlers();
  return dryRunHandlersPromise;
}

async function scopedSearch(session, query, hasScopeGuidance) {
  if (hasScopeGuidance) {
    return session.mcp.callTool("search", { query, cited: true });
  }
  const listed = await session.mcp.callTool("list_minds", {});
  const allFolderIds = (listed?.folders ?? []).map((f) => f.id).filter(Boolean);
  return session.mcp.callTool("search", {
    query,
    ...(allFolderIds.length > 0 ? { folderIds: allFolderIds } : {}),
    cited: true,
  });
}

function hanBigrams(text) {
  const runs = text.match(/\p{Script=Han}+/gu) ?? [];
  const out = new Set();
  for (const run of runs) {
    for (let i = 0; i + 1 < run.length; i += 1) out.add(run.slice(i, i + 2));
  }
  return out;
}

const SAYS_A_VIEW = /\b(?:we|I) (?:think|believe|recommend)\b|我们认为|我认为|建议/i;

function judgeSentenceFromHandles(
  sentenceText,
  handles,
  includeReplacedInCites = false,
  forceJudge = false,
) {
  const zh = /[\u4e00-\u9fff]/.test(sentenceText);
  const words = (s) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9.%$]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3);
  const subjectWords = (s) => [...(s.toLowerCase().match(/[a-z]{4,}/g) ?? [])];
  const nums = (s) => [...s.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => m[0].replace(/,/g, ""));
  const yearsOf = (s) => {
    const out = new Set();
    for (const m of s.matchAll(/(?:FY)?((?:19|20)\d{2})/gi)) {
      if (m[1]) out.add(m[1]);
    }
    return out;
  };
  const isAmendment = (s) => /\bamendment\b|\bupdates\b|补充协议|更新/i.test(s);
  const sWords = new Set(words(sentenceText));
  const sSubject = new Set(subjectWords(sentenceText));
  const sHan = hanBigrams(sentenceText);
  const sNums = nums(sentenceText);
  const sYears = yearsOf(sentenceText);
  let best = null;
  let bestScore = 0;
  let bestRank = 0;
  let bestNumTie = 0;
  for (const h of handles) {
    const hWords = words(h.text);
    const wordScore = hWords.filter((w) => sWords.has(w)).length;
    let hanScore = 0;
    if (zh) {
      const hHan = hanBigrams(h.text);
      for (const bg of sHan) {
        if (hHan.has(bg)) hanScore += 1;
      }
    }
    const score = Math.max(wordScore, hanScore);
    const hNums = nums(h.text);
    const numTie =
      sNums.length > 0 && sNums.every((n) => hNums.includes(n))
        ? 2
        : sNums.some((n) => hNums.includes(n))
          ? 1
          : 0;
    const rank = score + numTie * 2;
    if (score > 0 && (rank > bestRank || (rank === bestRank && numTie > bestNumTie))) {
      bestScore = score;
      bestRank = rank;
      bestNumTie = numTie;
      best = h;
    }
  }
  if (best && bestScore >= (zh ? 2 : 3)) {
    const hNums = nums(best.text);
    const mismatch = sNums.length > 0 && hNums.length > 0 && sNums.some((n) => !hNums.includes(n));
    if (mismatch) {
      return {
        verdict: "contradicted",
        cites: [best.token],
        otherwise: [best.token],
        explanation: zh ? `文档写的是：${best.text}` : `The Document states: ${best.text}`,
      };
    }
    const detectConflicts = process.env.INCARNAMIND_DRY_RUN_DETECT_CONFLICTS === "1";
    if (
      detectConflicts &&
      sNums.length > 0 &&
      best.documentId &&
      isAmendment(`${best.document} ${best.passageText}`)
    ) {
      const bestSubjectHits = subjectWords(best.text).filter((w) => sSubject.has(w)).length;
      for (const other of handles) {
        if (!other.documentId || other.documentId === best.documentId) continue;
        if (isAmendment(`${other.document} ${other.passageText}`)) continue;
        const otherNums = nums(other.text);
        if (otherNums.length === 0 || !sNums.some((n) => !otherNums.includes(n))) continue;
        const sharedEnough = zh
          ? (() => {
              const oHan = hanBigrams(other.text);
              let c = 0;
              for (const bg of sHan) if (oHan.has(bg)) c += 1;
              return c >= Math.max(4, Math.ceil(bestScore * 0.45));
            })()
          : subjectWords(other.text).filter((w) => sSubject.has(w)).length >=
            Math.max(4, Math.ceil(bestSubjectHits * 0.45));
        if (!sharedEnough) continue;
        return {
          verdict: "supported",
          cites: includeReplacedInCites ? [best.token, other.token] : [best.token],
          replaced: [other.token],
          explanation: zh
            ? `${best.document}替代了${other.document}中的旧条款。`
            : `${best.document} replaces the earlier terms in ${other.document}.`,
        };
      }
    }
    if (
      detectConflicts &&
      sNums.length > 0 &&
      best.documentId &&
      !isAmendment(`${best.document} ${best.passageText}`)
    ) {
      const bestSubjectHits = subjectWords(best.text).filter((w) => sSubject.has(w)).length;
      const bestYears = yearsOf(best.text);
      for (const other of handles) {
        if (!other.documentId || other.documentId === best.documentId) continue;
        if (isAmendment(`${other.document} ${other.passageText}`)) continue;
        const otherNums = nums(other.text);
        if (otherNums.length === 0 || !sNums.some((n) => !otherNums.includes(n))) continue;
        const otherYears = yearsOf(other.text);
        if (
          sYears.size > 0 &&
          bestYears.size > 0 &&
          otherYears.size > 0 &&
          [...sYears].some((y) => bestYears.has(y) && !otherYears.has(y))
        ) {
          continue;
        }
        const sharedEnough = zh
          ? (() => {
              const oHan = hanBigrams(other.text);
              let c = 0;
              for (const bg of sHan) if (oHan.has(bg)) c += 1;
              return c >= Math.max(4, Math.ceil(bestScore * 0.45));
            })()
          : subjectWords(other.text).filter((w) => sSubject.has(w)).length >=
            Math.max(4, Math.ceil(bestSubjectHits * 0.45));
        if (!sharedEnough) continue;
        const override = process.env.INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE ?? "";
        if (override === "supported-plain") {
          return { verdict: "supported", cites: [best.token] };
        }
        const explanation = zh
          ? `${best.document}与${other.document}说法不同：${best.document}称“${best.text}”，而${other.document}称“${other.text}”。`
          : `${best.document} and ${other.document} disagree: ${best.document} states "${best.text}", while ${other.document} states "${other.text}".`;
        if (override === "supported-with-otherwise") {
          return {
            verdict: "supported",
            cites: [best.token, other.token],
            otherwise: [other.token],
            explanation,
          };
        }
        return {
          verdict: "contradicted",
          cites: [best.token, other.token],
          otherwise: [other.token],
          explanation,
        };
      }
    }
    const extraCites = [];
    if (process.env.INCARNAMIND_DRY_RUN_DETECT_CONFLICTS === "1") {
      const allNums = new Set(handles.flatMap((h) => nums(h.text)));
      const rawMissingNum = (sentenceText.match(/\d+(?:[.,]\d+)*/g) ?? []).find(
        (raw) => !allNums.has(raw.replace(/,/g, "")),
      );
      if (rawMissingNum) {
        return {
          verdict: "not found",
          explanation: zh ? "给定段落未包含全部数值。" : "Given Passages omit a stated figure.",
          missingQuery: rawMissingNum,
        };
      }
      const clauses = sentenceText
        .split(/\s+and\s+|，并/i)
        .map((part) => part.trim())
        .filter(Boolean);
      if (clauses.length >= 2) {
        for (const clause of clauses) {
          const cWords = words(clause).filter((w) => w.length >= 4);
          const cWordSet = new Set(cWords);
          const cHan = zh ? hanBigrams(clause) : new Set();
          let clauseBest = null;
          let clauseBestScore = 0;
          for (const h of handles) {
            const wHits = words(h.text).filter((w) => cWordSet.has(w)).length;
            let hHits = 0;
            if (zh) {
              const hHan = hanBigrams(h.text);
              for (const bg of cHan) if (hHan.has(bg)) hHits += 1;
            }
            const score = zh ? hHits : wHits;
            if (score > clauseBestScore) {
              clauseBestScore = score;
              clauseBest = h;
            }
          }
          const needed = zh ? (cHan.size < 2 ? 0 : 2) : cWords.length < 2 ? 0 : 2;
          if (clauseBestScore < needed) {
            return {
              verdict: "not found",
              explanation: zh ? "给定段落未覆盖句子全部内容。" : "Given Passages omit part of the claim.",
              missingQuery: clause,
            };
          }
          if (clauseBest && clauseBest.token !== best.token && !extraCites.includes(clauseBest.token)) {
            extraCites.push(clauseBest.token);
          }
        }
      }
    }
    return { verdict: "supported", cites: [best.token, ...extraCites] };
  }
  if (!forceJudge && SAYS_A_VIEW.test(sentenceText)) {
    return { verdict: "own view" };
  }
  return {
    verdict: "not found",
    explanation: zh ? "共享文档未提及该说法。" : "No shared Document in scope states this claim.",
  };
}

function loadLibraryHandles(cwd) {
  const indexPath = join(cwd, "library", "INDEX.txt");
  if (!existsSync(indexPath)) return null;
  const index = readFileSync(indexPath, "utf8");
  const out = [];
  for (const [, raw] of index.matchAll(/^- ([^|\n]+?) \|/gm)) {
    const trimmed = (raw ?? "").trim();
    if (!trimmed) continue;
    const rel = trimmed.startsWith("library/") ? trimmed : `library/${trimmed}`;
    const full = join(cwd, rel);
    if (!existsSync(full)) continue;
    const content = readFileSync(full, "utf8");
    for (const rawLine of content.split("\n")) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith("[")) continue;
      out.push({
        token: { file: rel, quote: line },
        text: line,
        document: rel,
        documentId: rel,
        passageText: line,
      });
    }
  }
  return out;
}

async function handlePreloadedCheckPrompt(session, sessionId, preloaded, emitReply) {
  const mindId = preloaded.mindId;
  let task = preloaded.task;
  let sentences = preloaded.sentences ?? [];
  let passages = preloaded.passages ?? [];
  let batchHow = preloaded.how ?? "";
  let totalMarked = 0;
  let turns = 0;
  const libraryHandles = loadLibraryHandles(session.cwd);
  while (sentences.length > 0 && task && turns < 250 && !session.cancelled) {
    turns += 1;
    const forceJudge = typeof batchHow === "string" && batchHow.includes("pressed Check anyway");
    const byRef = new Map(passages.map((p) => [p.ref, p]));
    const allHandles = extractHandles(passages);
    const results = [];
    for (const s of sentences) {
      if (session.cancelled) break;
      const ownPassages = (s.passages ?? []).map((ref) => byRef.get(ref)).filter(Boolean);
      const passageHandles = ownPassages.length > 0 ? extractHandles(ownPassages) : allHandles;
      const handles =
        passageHandles.length > 0 ? passageHandles : (libraryHandles ?? []);
      const includeReplacedInCites = sentences.length > 1;
      let judged = judgeSentenceFromHandles(s.text, handles, includeReplacedInCites, forceJudge);
      if (judged.verdict === "not found" && !session.cancelled) {
        if (libraryHandles !== null) {
          if (passageHandles.length > 0 && libraryHandles.length > 0) {
            judged = judgeSentenceFromHandles(
              s.text,
              libraryHandles,
              includeReplacedInCites,
              forceJudge,
            );
          }
        } else {
          const query = judged.missingQuery
            ? String(judged.missingQuery).slice(0, 80)
            : s.text.slice(0, 80);
          const found = await session.mcp
            .callTool("search", { query, cited: true })
            .catch(() => null);
          const extra = extractHandles(found?.passages ?? []);
          if (extra.length > 0) {
            judged = judgeSentenceFromHandles(
              s.text,
              [...handles, ...extra],
              includeReplacedInCites,
              forceJudge,
            );
          }
        }
      }
      const { missingQuery: _missingQuery, ...reportJudged } = judged;
      results.push({ n: s.n, ...reportJudged });
    }
    if (session.cancelled || results.length === 0) break;
    const references = selectReferenceEntries(preloaded.references);
    const reported = await session.mcp.callTool("report_check", {
      mindId,
      task,
      results,
      ...(references !== undefined && { references }),
    });
    preloaded = reported;
    totalMarked += reported.marked ?? 0;
    task = reported.task ?? "";
    sentences = reported.sentences ?? [];
    passages = reported.passages ?? [];
    if (typeof reported.how === "string") batchHow = reported.how;
  }
  emitReply(`Checked ${totalMarked} sentence(s).`);
}

function selectReferenceEntries(references) {
  if (!Array.isArray(references)) return undefined;
  const out = [];
  for (const item of references) {
    if (!item || typeof item !== "object" || typeof item.b !== "number") continue;
    const text = typeof item.text === "string" ? item.text : "";
    const looksLikeSentence =
      /\breported\b|\bRecommendation\b|\bsources below\b|\bvessels\b|报告称|建议：|以下文献|艘船/i.test(
        text,
      );
    const looksLikeEntry =
      !looksLikeSentence &&
      (/https?:\/\/doi\.org\/|\[J\]|\[M\]|\(\d{4}\)\.\s/.test(text) || /^\[\d+\]\s/.test(text));
    if (looksLikeEntry) out.push(item.b);
  }
  return out;
}

function makeDryRunHelpers() {
  return {
    isChinese,
    extractHandles,
    libraryHandles: loadLibraryHandles,
    findHandle,
    judgeSentence: judgeSentenceFromHandles,
    selectReferenceEntries,
    scopedSearch,
    requestPermission,
    nextId: () => nextReqId++,
    handlePreloadedCheck: handlePreloadedCheckPrompt,
    sendStandaloneReply: (sessionId, text) =>
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      }),
    reportFileAction: (sessionId, kind, filePath, isClaudeCli = false) => {
      const toolCallId = `file-${nextReqId++}`;
      if (codexCliMode) {
        const item = { id: toolCallId, type: "commandExecution", command: `cat '${filePath}'`, cwd: process.cwd(), commandActions: [{ type: "read", path: filePath, command: `cat '${filePath}'` }], status: "completed", exitCode: 0 };
        sendAcp({ method: "item/started", params: { threadId: "dry-thread", item } });
        sendAcp({ method: "item/completed", params: { threadId: "dry-thread", item } });
        return;
      }
      if (isClaudeCli) {
        const name = kind === "edit" ? "Edit" : "Read";
        sendAcp({
          type: "assistant",
          message: {
            content: [{ type: "tool_use", id: toolCallId, name, input: { file_path: filePath } }],
          },
        });
        sendAcp({
          type: "user",
          message: {
            content: [{ type: "tool_result", tool_use_id: toolCallId, content: "ok" }],
          },
        });
        return;
      }
      sendUpdate(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        title: `${kind === "edit" ? "Edit" : "Read"} ${filePath}`,
        kind,
        status: "in_progress",
        rawInput: { path: filePath },
      });
      sendUpdate(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
      });
    },
  };
}

async function handleNotePrompt(session, sessionId, promptText, customEmit) {
  const emitReply =
    customEmit ??
    ((text) =>
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      }));
  const mindMatch = promptText.match(/mindId:\s*([A-Za-z0-9-]+)/);
  const mindId = mindMatch?.[1] ?? session.lastMindId ?? "";
  if (mindId) session.lastMindId = mindId;

  const handlers = await dryRunHandlers();
  const helpers = makeDryRunHelpers();
  const zh = isChinese(promptText);
  const hasScopeGuidance = promptText.includes("This note's Search scope is narrowed to:");

  const preloadedMatch = promptText.match(
    /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/,
  );
  if (preloadedMatch?.[1]) {
    try {
      const preloaded = JSON.parse(preloadedMatch[1]);
      if (preloaded && typeof preloaded.mindId === "string" && typeof preloaded.task === "string") {
        await handlePreloadedCheckPrompt(session, sessionId, preloaded, emitReply);
        return;
      }
    } catch {
      // Fall through to registered shape handlers.
    }
  }

  for (const handler of handlers) {
    if (handler.handleNote && (!handler.matchNote || handler.matchNote(promptText))) {
      await handler.handleNote({
        session,
        sessionId,
        mindId,
        promptText,
        zh,
        hasScopeGuidance,
        isClaudeCli: Boolean(customEmit),
        emitReply,
        helpers,
      });
      return;
    }
  }
  emitReply("ok");
}

async function handleStandalonePrompt(session, sessionId, promptText, native = false) {
  const hold = process.env.INCARNAMIND_DRY_PROMPT_HOLD_FILE;
  while (native && hold && existsSync(hold)) await new Promise((resolve) => setTimeout(resolve, 100));
  const handlers = await dryRunHandlers();
  const helpers = makeDryRunHelpers();
  let reply = "";
  if (native) {
    const expectedModel = process.env.EVAL_EXPECT_STANDALONE_MODEL;
    const modelIndex = cliArgs.indexOf("--model");
    const model = codexCliMode ? session.model : cliArgs[modelIndex + 1];
    if (expectedModel && model !== expectedModel) throw new Error("Standalone model does not match the Note model");
    const id = `native-permission-${nextReqId++}`;
    const permission = new Promise((resolve) => pendingClientReplies.set(id, resolve));
    if (codexCliMode) sendAcp({ id, method: "item/commandExecution/requestApproval", params: { threadId: "dry-thread", itemId: "read", command: "ls", cwd: session.cwd, availableDecisions: ["accept", "decline"] } });
    else sendAcp({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Read", input: { file_path: session.cwd } } });
    const answer = await permission;
    if (codexCliMode ? answer?.decision !== "accept" : answer?.behavior !== "allow") throw new Error("Permission denied");
    helpers.sendStandaloneReply = (_id, value) => {
      reply = value;
      if (codexCliMode) sendAcp({ method: "item/agentMessage/delta", params: { threadId: "dry-thread", itemId: "answer", delta: value } });
      else sendAcp({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: value } } });
    };
    helpers.reportFileAction = (_id, kind, path) => {
      const id = `file-${nextReqId++}`;
      if (codexCliMode) sendAcp({ method: "item/started", params: { threadId: "dry-thread", item: { id, type: "commandExecution", commandActions: [{ type: kind, path }] } } });
      else helpersClaudeFile(id, kind, path);
    };
  }
  const zh = isChinese(promptText);
  for (const handler of handlers) {
    if (handler.handleStandalone && (!handler.matchStandalone || handler.matchStandalone(promptText))) {
      await handler.handleStandalone({
        session,
        sessionId,
        promptText,
        zh,
        helpers,
      });
      return reply;
    }
  }
  helpers.sendStandaloneReply(sessionId, "ok");
  return reply;
}

function helpersClaudeFile(id, kind, path) {
  sendAcp({ type: "assistant", message: { content: [{ type: "tool_use", id, name: kind === "edit" ? "Edit" : "Read", input: { file_path: path } }] } });
}

let claudePermission = "default";
const claudeReplay = cliArgs.includes("--replay-user-messages");
let claudeSession = null;
let claudeInited = false;
const claudeQueue = [];
let claudeBusy = false;

async function ensureClaudeMcp() {
  if (claudeSession) return claudeSession;
  const at = cliArgs.indexOf("--mcp-config");
  let mcp = null;
  if (at !== -1 && cliArgs[at + 1]) {
    const cfg = JSON.parse(readFileSync(cliArgs[at + 1], "utf8"));
    const server = cfg?.mcpServers?.incarnamind;
    if (server && typeof server.command === "string") {
      mcp = new StdioMcpClient(server);
      await mcp.start();
    }
  }
  claudeSession = { cwd: process.cwd(), mcp, lastMindId: "" };
  sessions.set("claude", claudeSession);
  return claudeSession;
}

async function runClaudeUserMessage(msg) {
  if (claudeReplay) sendAcp({ type: "user", message: msg.message, isReplay: true });
  const session = await ensureClaudeMcp();
  if (!claudeInited) {
    claudeInited = true;
    sendAcp({
      type: "system",
      subtype: "init",
      model: "claude-sonnet-5-5",
      session_id: "dry-run-claude",
      permissionMode: claudePermission,
      tools: [],
      mcp_servers: session.mcp ? [{ name: "incarnamind", status: "connected" }] : [],
    });
  }
  const content = msg.message?.content;
  const promptText =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("\n")
        : "";
  let replyText = "";
  session.stopReason = undefined;
  try {
    if (session.mcp) {
      await handleNotePrompt(session, "claude", promptText, (text) => {
        replyText = text;
      });
    } else {
      replyText = await handleStandalonePrompt(session, "claude", promptText, true);
    }
    if (session.stopReason && session.stopReason !== "end_turn") {
      sendAcp({
        type: "result",
        subtype: session.stopReason,
        is_error: true,
        result: replyText || session.stopReason,
      });
    } else {
      sendAcp({ type: "assistant", message: { content: [{ type: "text", text: replyText }] } });
      sendAcp({ type: "result", subtype: "success", is_error: false, result: replyText });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendAcp({ type: "result", subtype: "error", is_error: true, result: message });
  }
}

async function onClaudeMessage(msg) {
  if (msg.type === "control_response") {
    const id = msg.response?.request_id;
    const pending = pendingClientReplies.get(id);
    if (pending) { pendingClientReplies.delete(id); pending(msg.response?.response); }
    return;
  }
  if (msg.type === "control_request") {
    if (msg.request?.subtype === "initialize") {
      sendAcp({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: msg.request_id,
          response: {
            models: [
              {
                value: "default",
                resolvedModel: "claude-sonnet-5-5",
                displayName: "Default (recommended)",
                description: "Sonnet 5.5",
              },
            ],
            current_permission_mode: claudePermission,
            hooks_applied: true,
            hook_on_failure_supported: true,
          },
        },
      });
      return;
    }
    if (msg.request?.subtype === "set_permission_mode") {
      claudePermission = msg.request.mode ?? claudePermission;
      sendAcp({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: msg.request_id,
          response: { mode: claudePermission },
        },
      });
      return;
    }
    sendAcp({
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
  if (claudeBusy) {
    claudeQueue.push(msg);
    return;
  }
  claudeBusy = true;
  try {
    let current = msg;
    while (current) {
      await runClaudeUserMessage(current);
      current = claudeQueue.shift() ?? null;
    }
  } finally {
    claudeBusy = false;
  }
}

let codexSession = null;
async function onCodexMessage(msg) {
  if (msg.method === undefined && pendingClientReplies.has(msg.id)) {
    const pending = pendingClientReplies.get(msg.id);
    pendingClientReplies.delete(msg.id);
    pending(msg.result);
    return;
  }
  const params = msg.params ?? {};
  const respond = (result) => sendAcp({ id: msg.id, result });
  if (msg.method === "initialize") return respond({ userAgent: "codex/0.170.0", codexHome: "" });
  if (msg.method === "config/read") return respond({ config: { model: null, model_provider: null, model_providers: {} } });
  if (msg.method === "model/list") return respond({ data: [{ id: "dry-model", model: "dry-model", displayName: "Dry model", hidden: false, isDefault: true }] });
  if (msg.method === "thread/start") {
    const server = params.config?.mcp_servers?.incarnamind_note;
    let mcp = null;
    if (server?.command) {
      const env = (server.env_vars ?? []).map((name) => ({ name, value: process.env[name] ?? "" }));
      mcp = new StdioMcpClient({ command: server.command, args: server.args, env });
      await mcp.start();
    }
    codexSession = { cwd: params.cwd ?? process.cwd(), mcp, lastMindId: "", model: params.model };
    return respond({ thread: { id: "dry-thread" }, model: params.model ?? "dry-model", approvalPolicy: "on-request", sandbox: { type: "readOnly", networkAccess: false } });
  }
  if (msg.method === "thread/memoryMode/set") return respond({});
  if (msg.method !== "turn/start") return;
  const session = codexSession ?? { cwd: process.cwd(), mcp: null, lastMindId: "" };
  const prompt = params.input?.[0]?.text ?? "";
  respond({ turn: { id: "dry-turn", status: "inProgress", items: [] } });
  sendAcp({ method: "turn/started", params: { threadId: "dry-thread", turn: { id: "dry-turn", status: "inProgress" } } });
  sendAcp({ method: "item/started", params: { threadId: "dry-thread", item: { type: "userMessage", id: "user", content: [{ type: "text", text: prompt }] } } });
  let reply = "";
  try {
    if (session.mcp) await handleNotePrompt(session, "codex", prompt, (value) => { reply = value; });
    else reply = await handleStandalonePrompt(session, "codex", prompt, true);
    if (session.mcp) sendAcp({ method: "item/agentMessage/delta", params: { threadId: "dry-thread", itemId: "answer", delta: reply } });
    sendAcp({ method: "item/completed", params: { threadId: "dry-thread", item: { id: "answer", type: "agentMessage", text: reply } } });
    sendAcp({ method: "turn/completed", params: { threadId: "dry-thread", turn: { id: "dry-turn", status: session.stopReason ? "failed" : "completed", error: session.stopReason ? { message: reply } : null } } });
  } catch (error) {
    sendAcp({ method: "turn/completed", params: { threadId: "dry-thread", turn: { id: "dry-turn", status: "failed", error: { message: error instanceof Error ? error.message : String(error) } } } });
  }
}

let inBuf = "";
process.stdin.on("data", (chunk) => {
  inBuf += chunk.toString("utf8");
  let nl = inBuf.indexOf("\n");
  while (nl !== -1) {
    const line = inBuf.slice(0, nl).trim();
    inBuf = inBuf.slice(nl + 1);
    if (line) {
      const parsed = JSON.parse(line);
      void (claudeCliMode ? onClaudeMessage(parsed) : codexCliMode ? onCodexMessage(parsed) : onMessage(parsed));
    }
    nl = inBuf.indexOf("\n");
  }
});

async function onMessage(msg) {
  if (msg.id !== undefined && msg.method === undefined) {
    const resolve = pendingClientReplies.get(String(msg.id));
    if (resolve) {
      pendingClientReplies.delete(String(msg.id));
      resolve(msg.result ?? msg.error ?? null);
    }
    return;
  }

  try {
    if (msg.method === "initialize") {
      sendAcp({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "dry-run-fake-acp", version: "2099.12.31" },
          agentCapabilities: { loadSession: true, mcpCapabilities: { stdio: true } },
        },
      });
      return;
    }

    if (msg.method === "session/new") {
      const sessionId = `sess-${nextReqId++}`;
      const servers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : [];
      const mcpServer = servers.find((s) => s && typeof s.command === "string") ?? null;
      let mcp = null;
      if (mcpServer) {
        mcp = new StdioMcpClient(mcpServer);
        await mcp.start();
      }
      sessions.set(sessionId, {
        cwd: msg.params?.cwd ?? process.cwd(),
        mcp,
        lastMindId: "",
        cancelled: false,
      });
      sendAcp({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
      return;
    }

    if (msg.method === "session/load") {
      const sessionId = msg.params?.sessionId ?? `sess-${nextReqId++}`;
      const servers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : [];
      const existing = sessions.get(sessionId);
      if (!existing) {
        const mcpServer = servers.find((s) => s && typeof s.command === "string") ?? null;
        let mcp = null;
        if (mcpServer) {
          mcp = new StdioMcpClient(mcpServer);
          await mcp.start();
        }
        sessions.set(sessionId, {
          cwd: msg.params?.cwd ?? process.cwd(),
          mcp,
          lastMindId: "",
          cancelled: false,
        });
      }
      sendAcp({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
      return;
    }

    if (msg.method === "session/prompt") {
      const sessionId = msg.params?.sessionId;
      const session = sessions.get(sessionId);
      if (session) session.cancelled = false;
      const hold = process.env.INCARNAMIND_DRY_PROMPT_HOLD_FILE;
      while (hold && existsSync(hold) && !session?.cancelled) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const fault = process.env.INCARNAMIND_DRY_PROMPT_FAULT_FILE;
      if (fault && existsSync(fault)) throw new Error("Usage limit reached for this model. Try again later.");
      const promptText = extractPromptText(msg.params?.prompt);
      const turnSession = session ?? { cwd: process.cwd(), mcp: null, lastMindId: "", cancelled: false };
      turnSession.stopReason = undefined;
      if (!turnSession.cancelled) {
        if (turnSession.mcp) await handleNotePrompt(turnSession, sessionId, promptText);
        else await handleStandalonePrompt(turnSession, sessionId, promptText);
      }
      const stopReason = turnSession.cancelled ? "cancelled" : (turnSession.stopReason ?? "end_turn");
      sendAcp({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason },
      });
      return;
    }

    if (msg.method === "session/cancel") {
      const targetId = msg.params?.sessionId;
      if (targetId && sessions.has(targetId)) {
        sessions.get(targetId).cancelled = true;
      } else {
        for (const s of sessions.values()) s.cancelled = true;
      }
      if (msg.id !== undefined) sendAcp({ jsonrpc: "2.0", id: msg.id, result: {} });
      return;
    }

    if (msg.id !== undefined) {
      sendAcp({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Unknown method ${msg.method}` } });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (msg.id !== undefined) {
      sendAcp({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message } });
    }
  }
}

process.on("exit", () => {
  for (const s of sessions.values()) s.mcp?.close();
});
