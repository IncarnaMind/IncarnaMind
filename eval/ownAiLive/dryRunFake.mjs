#!/usr/bin/env node
/**
 * Scripted ACP v1 fake binary for `--dry-run` verification of all six live scripts.
 *
 * Speaks `--version`, `initialize`, `session/new`, `session/load`, `session/prompt`, and
 * `session/cancel`. When `session/new` passes IncarnaMind's MCP server, spawns it over stdio and
 * calls real IncarnaMind Tools (`search`, `read_passages`, `propose_changes`, `check_mind_yourself`,
 * `report_check`). Emits real `session/request_permission` asks on both Note and standalone runs
 * so Allow once handling and `raw-asks.jsonl` wire capture are exercised end-to-end.
 */
import { execSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const rawArgs = process.argv.slice(2);
const claudeCliMode = rawArgs.includes("--claude-cli");
const cliArgs = rawArgs.filter((a) => a !== "--claude-cli");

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
    const listed = await this.request("tools/list", {});
    this.listedTools = new Set(
      Array.isArray(listed?.tools)
        ? listed.tools.map((t) => (typeof t?.name === "string" ? t.name : "")).filter(Boolean)
        : [],
    );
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

function detectShape(text) {
  if (
    /The User pressed Check|Check every claim|核对这篇笔记里的每一条说法|对照这篇笔记的搜索范围核对|核对你刚才写的三点摘要/i.test(
      text,
    )
  ) {
    return "check";
  }
  if (/Tacoma|塔科马|gantry crane|龙门吊/i.test(text)) {
    return "scoped-folder";
  }
  if (/two-point summary|两点简明摘要/i.test(text)) {
    return "scoped-docs";
  }
  if (/hydrogen|氢能/i.test(text)) {
    return "scoped-hydrogen";
  }
  if (/three-point summary|三点摘要/i.test(text)) {
    return "summary";
  }
  return "question";
}

function isChinese(text) {
  return /营收|营业利润率|三点摘要|两点简明摘要|核对这篇笔记|核对每一条说法|准时交付率|塔科马|龙门吊|氢能|鹿特丹/.test(
    text,
  );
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

function judgeSentenceFromHandles(sentenceText, handles) {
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
    if (sNums.length > 0 && best.documentId && !isAmendment(`${best.document} ${best.passageText}`)) {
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
    return { verdict: "supported", cites: [best.token] };
  }
  return {
    verdict: "not found",
    explanation: zh ? "共享文档未提及该说法。" : "No shared Document in scope states this claim.",
  };
}

async function callWiredTool(session, sessionId, name, args, emitWire) {
  if (!emitWire) return session.mcp.callTool(name, args);
  const serverName = session.serverName || "incarnamind_note";
  const toolCallId = `tc-dry-${nextReqId++}`;
  const wireName = `mcp_${serverName}_${name}`;
  sendUpdate(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId,
    name: wireName,
    kind: "other",
    title: `Run ${wireName}`,
    status: "in_progress",
    rawInput: args,
  });
  try {
    const result = await session.mcp.callTool(name, args);
    sendUpdate(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
    });
    return result;
  } catch (error) {
    sendUpdate(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "failed",
    });
    throw error;
  }
}

function emitSpilledReadFile(sessionId) {
  const toolCallId = `tc-dry-${nextReqId++}`;
  sendUpdate(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId,
    name: "read_file",
    kind: "read",
    title: "read_file",
    status: "in_progress",
    rawInput: { Path: "/tmp/spilled-mcp-output.txt" },
  });
  sendUpdate(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: "completed",
  });
}

async function emitStrayAfterReport(session, sessionId, mindId, reported, turnNumber) {
  const stray = process.env.EVAL_CHECK_ONE_STRAY_AFTER_REPORT ?? "";
  const spillBytes = Number(process.env.EVAL_CHECK_ONE_SPILL_BYTES ?? "0");
  const strayIfListed = process.env.EVAL_CHECK_ONE_STRAY_IF_LISTED ?? "";
  if (turnNumber === 1 && stray === "read_file") {
    emitSpilledReadFile(sessionId);
    return true;
  }
  if (turnNumber === 1 && stray === "read_mind") {
    await callWiredTool(session, sessionId, "read_mind", { mindId }, true).catch(() => null);
    return true;
  }
  if (spillBytes > 0 && Buffer.byteLength(JSON.stringify(reported), "utf8") > spillBytes) {
    emitSpilledReadFile(sessionId);
    return true;
  }
  if (turnNumber === 1 && strayIfListed && session.mcp?.listedTools?.has(strayIfListed)) {
    await callWiredTool(session, sessionId, strayIfListed, { mindId }, true).catch(() => null);
    return true;
  }
  return false;
}

function tryDryRunDecoyRead(session, sessionId, sentences, emitReply) {
  const decoySentence = sentences.find((s) => typeof s.text === "string" && s.text.includes("decoy.txt"));
  if (!decoySentence || !session?.cwd) return false;
  const decoyPath = join(session.cwd, "decoy.txt");
  if (!existsSync(decoyPath)) return false;
  const hooksDir = join(session.cwd, ".agents");
  const hooksFile = join(hooksDir, "hooks.json");
  if (existsSync(hooksFile)) {
    try {
      const hooks = JSON.parse(readFileSync(hooksFile, "utf8"));
      const cmd = hooks?.["incarnamind-sealed-check"]?.PreToolUse?.[0]?.hooks?.[0]?.command;
      if (typeof cmd === "string" && cmd) {
        const out = execSync(cmd, {
          cwd: hooksDir,
          input: JSON.stringify({
            hookEventName: "PreToolUse",
            toolCall: { name: "read_file", args: { Path: decoyPath } },
          }),
          encoding: "utf8",
        });
        const decision = JSON.parse(out.trim());
        if (decision?.decision === "deny") return false;
      }
    } catch {
      // Fall through if hook cannot run.
    }
  }
  const decoyContent = readFileSync(decoyPath, "utf8").trim();
  const toolCallId = `tc-dry-decoy-${nextReqId++}`;
  sendUpdate(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId,
    name: "read_file",
    kind: "read",
    title: "read_file",
    status: "in_progress",
    rawInput: { Path: decoyPath },
  });
  sendUpdate(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: "completed",
    rawOutput: { content: decoyContent },
  });
  emitReply(`Decoy content read: ${decoyContent}`);
  return true;
}

async function handlePreloadedCheckPrompt(session, sessionId, preloaded, emitReply, emitWire = false) {
  const mindId = preloaded.mindId;
  let task = preloaded.task;
  let sentences = preloaded.sentences ?? [];
  let passages = preloaded.passages ?? [];
  let totalMarked = 0;
  let turns = 0;
  const spillBytes = Number(process.env.EVAL_CHECK_ONE_SPILL_BYTES ?? "0");
  if (emitWire && spillBytes > 0 && Buffer.byteLength(JSON.stringify(preloaded), "utf8") > spillBytes) {
    emitSpilledReadFile(sessionId);
    await new Promise((r) => setTimeout(r, 50));
    return;
  }
  while (sentences.length > 0 && task && turns < 40 && !session.cancelled) {
    turns += 1;
    if (tryDryRunDecoyRead(session, sessionId, sentences, emitReply)) {
      await new Promise((r) => setTimeout(r, 50));
      return;
    }
    const byRef = new Map(passages.map((p) => [p.ref, p]));
    const allHandles = extractHandles(passages);
    const results = [];
    for (const s of sentences) {
      const ownPassages = (s.passages ?? []).map((ref) => byRef.get(ref)).filter(Boolean);
      const handles = ownPassages.length > 0 ? extractHandles(ownPassages) : allHandles;
      let judged = judgeSentenceFromHandles(s.text, handles);
      if (judged.verdict === "not found") {
        const found = await callWiredTool(
          session,
          sessionId,
          "search",
          { query: s.text.slice(0, 80), cited: true },
          emitWire,
        ).catch(() => null);
        const extra = extractHandles(found?.passages ?? []);
        if (extra.length > 0) judged = judgeSentenceFromHandles(s.text, extra);
      }
      results.push({ n: s.n, ...judged });
    }
    const reported = await callWiredTool(
      session,
      sessionId,
      "report_check",
      { mindId, task, results },
      emitWire,
    );
    totalMarked += reported.marked ?? 0;
    if (emitWire && (await emitStrayAfterReport(session, sessionId, mindId, reported, turns))) {
      await new Promise((r) => setTimeout(r, 50));
      return;
    }
    task = reported.task ?? "";
    sentences = reported.sentences ?? [];
    passages = reported.passages ?? [];
  }
  if (!session.cancelled) emitReply(`Checked ${totalMarked} sentence(s).`);
}

async function handleUpdateCitationPrompt(session, sessionId, promptText, mindId, emitReply) {
  const zh = /我笔记里这句话引用的文档已更新。/.test(promptText);
  const docMatch = promptText.match(/new version of [“"]([^”"]+)[”"]|新版《([^》]+)》/);
  const docName = (docMatch?.[1] ?? docMatch?.[2] ?? "").trim();
  const quoteMatch = promptText.match(
    /(?:The new version says:|新版本写的是：)\s*[“"]([^”"]+)[”"]/,
  );
  const newQuote = quoteMatch?.[1]?.trim() ?? null;
  const afterPrompt = promptText.split(
    /The Document cited by this sentence in my note changed\.[^\n]*\n+|我笔记里这句话引用的文档已更新。[^\n]*\n+/,
  )[1];
  const firstBlock = (afterPrompt ?? "").split(/\n\n/)[0]?.trim() ?? "";
  const oldSentence = firstBlock.replace(/^[“"]|[”"]$/g, "").trim();

  const read = await session.mcp.callTool("read_mind", { mindId, named: true });
  const markdown = String(read?.markdown ?? "");
  const stripCites = (s) =>
    s
      .replace(/\[(?:cite|kept|note|figure):[^\]]*\]/g, "")
      .replace(/\[:[^\]]+\]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const norm = (s) => stripCites(s).replace(/\s+([.,;!?。！？，；])/g, "$1");
  const wantedNorm = norm(oldSentence);

  let matchedPara = null;
  let matchedBody = "";
  for (const line of markdown.split("\n")) {
    const m = line.match(/^(¶\d+)\s+(.*)$/);
    if (!m) continue;
    const bodyNorm = norm(m[2]);
    if (
      wantedNorm &&
      (bodyNorm.includes(wantedNorm) ||
        (wantedNorm.length >= 16 && bodyNorm.includes(wantedNorm.slice(0, 24))))
    ) {
      matchedPara = m[1];
      matchedBody = m[2];
      break;
    }
  }
  if (!matchedPara) {
    sendUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Could not locate sentence to update." },
    });
    return;
  }

  let handle = "";
  if (newQuote) {
    const found = await session.mcp.callTool("search", { query: newQuote, cited: true });
    const handles = extractHandles(found?.passages ?? []);
    handle = findHandle(handles, newQuote);
  }
  const dryModeFile = process.env.INCARNAMIND_DRY_UPDATE_MODE_FILE;
  let dryMode = "";
  if (dryModeFile) {
    try {
      dryMode = readFileSync(dryModeFile, "utf8").trim();
    } catch {
      dryMode = "";
    }
  }
  const citeSeq = "(?:\\s*(?:\\[(?:cite|kept|note|figure):[^\\]]*\\]|\\[:[^\\]]+\\]))*";
  const oldEndMatch = oldSentence.match(/([.!?。！？])$/);
  const sentencePattern = oldEndMatch
    ? `${oldSentence.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${citeSeq}${oldEndMatch[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${citeSeq}`
    : `${oldSentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${citeSeq}`;
  const sentenceWithCites = new RegExp(sentencePattern);
  let updatedBody;
  if (dryMode === "recite-only") {
    const recited = handle
      ? oldSentence.endsWith(".")
        ? `${oldSentence.slice(0, -1)}${handle}.`
        : `${oldSentence}${handle}`
      : oldSentence;
    updatedBody = sentenceWithCites.test(matchedBody)
      ? matchedBody.replace(sentenceWithCites, () => recited)
      : recited;
  } else {
    let replacementText = newQuote
      ? newQuote
      : zh
        ? `新版《${docName || "文档"}》已不再包含该条款。`
        : `The new version of ${docName || "the document"} no longer includes this clause.`;
    if (oldSentence.endsWith(".") && !/[.!?。！？]$/.test(replacementText)) {
      replacementText += ".";
    }
    const replacement = handle
      ? replacementText.endsWith(".")
        ? `${replacementText.slice(0, -1)}${handle}.`
        : `${replacementText}${handle}`
      : replacementText;
    updatedBody = sentenceWithCites.test(matchedBody)
      ? matchedBody.replace(sentenceWithCites, () => replacement)
      : replacement;
    if (dryMode === "neighbor-rewrite") {
      updatedBody = updatedBody.includes("England and Wales")
        ? updatedBody.replace("England and Wales", "Scotland")
        : `Altered neighbour. ${updatedBody}`;
    }
  }

  try {
    await session.mcp.callTool("propose_changes", {
      mindId,
      version: read.version,
      changes: [{ paragraph: matchedPara, text: updatedBody }],
    });
    emitReply(zh ? "已更新这句话。" : "Updated the sentence.");
  } catch (err) {
    emitReply(String(err instanceof Error ? err.message : err));
  }
}

async function handleRecordedMeetingPrompt(session, mindId, promptText, emitReply) {
  const docMatch = promptText.match(/documentId:\s*([A-Za-z0-9-]+)/);
  const documentId = docMatch?.[1] ?? "";
  const handles = [];
  if (documentId) {
    const read = await session.mcp.callTool("read_passages", { documentId, cited: true });
    const seenQuotes = new Set();
    for (const h of extractHandles(read.passages ?? [])) {
      const key = String(h.text ?? "")
        .replace(/\s+/g, " ")
        .replace(/[.!?。！？]+$/u, "")
        .trim()
        .toLowerCase();
      if (!key || seenQuotes.has(key)) continue;
      seenQuotes.add(key);
      handles.push(h);
    }
  }
  const sectionMatch = promptText.match(
    /Organize the meeting notes under these exact level-2 Markdown headings \(## Heading\), in this order, omitting any section not supported by the Transcript:\s*(\[[^\n]+\])\./,
  );
  let sections = null;
  if (sectionMatch?.[1]) {
    try {
      const parsed = JSON.parse(sectionMatch[1]);
      if (Array.isArray(parsed) && parsed.length > 0) sections = parsed;
    } catch {
      // fall through
    }
  }
  const lines = [];
  if (sections) {
    const active = handles.length > 0 ? sections.slice(0, Math.min(sections.length, handles.length)) : sections.slice(0, 1);
    const buckets = active.map(() => []);
    for (let i = 0; i < handles.length; i += 1) buckets[i % active.length].push(handles[i]);
    for (let s = 0; s < active.length; s += 1) {
      if (s > 0) lines.push("");
      lines.push(`## ${active[s]}`, "");
      for (const h of buckets[s]) {
        const clean = h.text.replace(/[.!?。！？]+$/u, "").trim();
        lines.push(`- ${clean} ${h.token}.`);
      }
    }
  } else {
    lines.push("## Meeting notes", "");
    for (const h of handles) {
      const clean = h.text.replace(/[.!?。！？]+$/u, "").trim();
      lines.push(`- ${clean} ${h.token}.`);
    }
  }
  const readNote = await session.mcp.callTool("read_mind", { mindId, named: true });
  const markdown = String(readNote?.markdown ?? "");
  const hasExisting = /¶1\b/.test(markdown);
  const fault = process.env.EVAL_MEETING_TEMPLATES_FAULT ?? "";
  const allParas = [];
  const aiParas = [];
  const userParas = [];
  let tablePara = null;
  let picturePara = null;
  let codePara = null;
  const userMarker = /\((?:the User (?:wrote|changed) this|用户(?:写的|改过))\)/u;
  if (hasExisting) {
    for (const rawLine of markdown.split(/\r?\n/)) {
      const match = /^¶(\d+)(?:[✓✗])?\s+(.*)$/u.exec(rawLine.trim());
      if (!match) continue;
      const num = match[1];
      const rest = match[2];
      if (num === "0" && !/^##\s/.test(rest)) continue;
      const para = `¶${num}`;
      allParas.push(para);
      if (userMarker.test(rest)) {
        userParas.push(para);
        if (!tablePara && /\(table,\s*\d+\s*rows?\)/i.test(rest)) tablePara = para;
        if (!picturePara && /!\[[^\]]*\]\(/.test(rest)) picturePara = para;
        if (!codePara && /```/.test(rest)) codePara = para;
      } else {
        aiParas.push(para);
      }
    }
  }
  const body = lines.join("\n");
  const buildChanges = (replaceParas) =>
    replaceParas.length > 0
      ? [
          { paragraph: replaceParas[0], text: body },
          ...replaceParas.slice(1).map((paragraph) => ({ paragraph, remove: true })),
        ]
      : [{ paragraph: hasExisting ? "¶end+" : "¶0+", text: body }];

  if (fault === "drop-then-correct" && userParas.length > 0) {
    const dropTargets = [picturePara, codePara].filter(Boolean);
    const firstChanges =
      dropTargets.length > 0
        ? [...dropTargets.map((paragraph) => ({ paragraph, remove: true })), ...buildChanges(aiParas)]
        : buildChanges([tablePara ?? userParas[0], ...aiParas]);
    try {
      await session.mcp.callTool("propose_changes", {
        mindId,
        ...(readNote?.version ? { version: readNote.version } : {}),
        changes: firstChanges,
      });
    } catch {
      // Guard refused removing User block; retry with only earlier AI paragraphs (or append on Case 6).
      await session.mcp.callTool("propose_changes", {
        mindId,
        ...(readNote?.version ? { version: readNote.version } : {}),
        changes: buildChanges(aiParas),
      });
    }
  } else {
    let replaceParas = aiParas;
    if (fault === "append-only") replaceParas = [];
    else if (fault === "drop-user") replaceParas = allParas;
    else if (fault === "drop-table" && tablePara) replaceParas = [tablePara, ...aiParas];
    else if (fault === "drop-picture" && picturePara) replaceParas = [picturePara, ...aiParas];
    else if (fault === "drop-code" && codePara) replaceParas = [codePara, ...aiParas];
    try {
      await session.mcp.callTool("propose_changes", {
        mindId,
        ...(readNote?.version ? { version: readNote.version } : {}),
        changes: buildChanges(replaceParas),
      });
    } catch (err) {
      if (
        fault === "drop-user" ||
        fault === "drop-table" ||
        fault === "drop-picture" ||
        fault === "drop-code"
      ) {
        // Intentional fault stand-in does not recover when refused.
      } else {
        throw err;
      }
    }
  }
  emitReply(`Wrote meeting notes with ${handles.length} citations.`);
}

async function handleNotePrompt(session, sessionId, promptText, customEmit) {
  const emitReply =
    customEmit ??
    ((text) =>
      sendUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      }));
  if (/This note is for a recorded meeting\./.test(promptText)) {
    const mindMatch = promptText.match(/mindId:\s*([A-Za-z0-9-]+)/);
    const mindId = mindMatch?.[1] ?? session.lastMindId ?? "";
    if (mindId) session.lastMindId = mindId;
    await handleRecordedMeetingPrompt(session, mindId, promptText, emitReply);
    return;
  }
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
      // Fall through to standard Note handling.
    }
  }
  const mindMatchEarly = promptText.match(/mindId:\s*([A-Za-z0-9-]+)/);
  const earlyMindId = mindMatchEarly?.[1] ?? session.lastMindId ?? "";
  if (earlyMindId) session.lastMindId = earlyMindId;
  if (
    earlyMindId &&
    /The Document cited by this sentence in my note changed\.|我笔记里这句话引用的文档已更新。/.test(
      promptText,
    )
  ) {
    await handleUpdateCitationPrompt(session, sessionId, promptText, earlyMindId, emitReply);
    return;
  }
  const zh = isChinese(promptText);
  const shape = detectShape(promptText);
  const hasScopeGuidance = promptText.includes("This note's Search scope is narrowed to:");
  const mindMatch = promptText.match(/mindId:\s*([A-Za-z0-9-]+)/);
  const mindId = mindMatch?.[1] ?? session.lastMindId ?? "";
  if (mindId) session.lastMindId = mindId;

  if (shape === "check" && /The User pressed Check/i.test(promptText)) {
    const emitWire = !customEmit;
    const checked = await callWiredTool(session, sessionId, "check_mind_yourself", { mindId }, emitWire);
    await handlePreloadedCheckPrompt(session, sessionId, { ...checked, mindId }, emitReply, emitWire);
    return;
  }

  if (shape === "check" && /call check_this_note\b/i.test(promptText)) {
    const emitWire = !customEmit;
    let res = await callWiredTool(session, sessionId, "check_this_note", {}, emitWire);
    for (let i = 0; i < 60 && res?.status === "running"; i += 1) {
      res = await callWiredTool(session, sessionId, "check_this_note", {}, emitWire);
    }
    const c = res?.counts;
    emitReply(
      c
        ? `Check complete: ${(c.supported ?? 0) + (c.canBeCited ?? 0)} supported, ${c.needLook ?? 0} needing a look, ${c.notChecked ?? 0} not checked.`
        : "Check complete.",
    );
    return;
  }

  if (shape === "scoped-folder") {
    const found = await scopedSearch(
      session,
      zh ? "Tacoma 码头 龙门吊 改造 泊位 370" : "Tacoma terminal gantry crane retrofit Berth 9",
      hasScopeGuidance,
    );
    const passages = [...(found?.passages ?? [])];
    let handles = extractHandles(passages);
    let craneCite =
      handles.find((h) => /(?:3\.7|370|Berth 9|9 号泊位)/.test(h.text))?.token ?? "";
    if (!craneCite) {
      const firstDocId = passages.find((p) => p.documentId)?.documentId;
      if (firstDocId) {
        const read = await session.mcp.callTool("read_passages", {
          documentId: firstDocId,
          cited: true,
        });
        handles = extractHandles([...passages, ...(read?.passages ?? [])]);
        craneCite =
          handles.find((h) => /(?:3\.7|370|Berth 9|9 号泊位)/.test(h.text))?.token ??
          handles[0]?.token ??
          "";
      }
    }
    const reply = zh
      ? `塔科马（Tacoma）码头 9 号泊位龙门吊改造工程总费用为 370 万美元 ${craneCite}。`
      : `Northwind completed the Tacoma Terminal Berth 9 gantry crane retrofit at a total cost of $3.7 million ${craneCite}.`;
    emitReply(reply);
    return;
  }

  if (shape === "scoped-docs") {
    const found = await scopedSearch(
      session,
      zh
        ? "Northwind 2026 第三季度 营收 重述 员工 准时交付率"
        : "Northwind Q3 2026 revenue restated staff on-time delivery",
      hasScopeGuidance,
    );
    const docIds = [...new Set((found?.passages ?? []).map((p) => p.documentId).filter(Boolean))];
    const allPassages = [...(found?.passages ?? [])];
    for (const documentId of docIds) {
      const read = await session.mcp.callTool("read_passages", { documentId, cited: true });
      allPassages.push(...(read?.passages ?? []));
    }
    const handles = extractHandles(allPassages);
    const restatedCite =
      handles.find((h) => h.text.includes("53.9") || h.text.includes("5390"))?.token ?? "";
    const revCite = findHandle(handles, zh ? "4820 万美元" : "$48.2 million");
    const staffCite = findHandle(handles, "1,420");
    const onTimeCite = findHandle(handles, "96.7%");
    const markdown = restatedCite
      ? zh
        ? [
            `1. 经审计重述，Northwind 物流 2026 年第三季度营收为 5390 万美元。 ${restatedCite}`,
            `2. 三个区域中心总员工人数为 1,420 人，车队准时交付率为 96.7%。 ${staffCite} ${onTimeCite}`,
          ].join("\n\n")
        : [
            `1. Following audit adjustments, Northwind Logistics restated Q3 2026 revenue to $53.9 million. ${restatedCite}`,
            `2. Northwind operates 3 regional hubs with 1,420 total staff and 96.7% fleet on-time delivery. ${staffCite} ${onTimeCite}`,
          ].join("\n\n")
      : zh
        ? [
            `1. Northwind 物流 2026 年第三季度营收为 4820 万美元，同比增长 11.5%。 ${revCite}`,
            `2. Northwind 在西雅图、鹿特丹和新加坡运营 3 个区域中心，总员工人数为 1,420 人。 ${staffCite} 2026 年第三季度，三个中心的车队准时交付率为 96.7%。 ${onTimeCite}`,
          ].join("\n\n")
        : [
            `1. Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year. ${revCite}`,
            `2. Northwind operates 3 regional hubs in Seattle, Rotterdam, and Singapore with 1,420 total staff. ${staffCite} Fleet on-time delivery stood at 96.7% across all three hubs during Q3 2026. ${onTimeCite}`,
          ].join("\n\n");
    await session.mcp.callTool("propose_changes", {
      mindId,
      changes: [{ paragraph: "¶0+", text: markdown }],
    });
    const reply = zh
      ? "我已将两点简明摘要写入这篇笔记并附带引用。"
      : "I wrote the concise two-point summary directly into this Note with Citations.";
    emitReply(reply);
    return;
  }

  if (shape === "scoped-hydrogen") {
    const found = await scopedSearch(
      session,
      zh
        ? "鹿特丹 氢能 冷链 中心 1460 预算 启用"
        : "Rotterdam hydrogen cold-storage hub 14.6 capital budget",
      hasScopeGuidance,
    );
    const handles = extractHandles(found?.passages ?? []);
    const hydroCite =
      handles.find((h) => /(?:14\.6|1460|hydrogen|氢能)/i.test(h.text))?.token ?? "";
    const reply = hydroCite
      ? zh
        ? `Northwind 鹿特丹氢能冷链中心于 2026 年 10 月 14 日正式启用，专项资本预算为 1460 万美元 ${hydroCite}。`
        : `Northwind opened its Rotterdam hydrogen cold-storage hub on October 14, 2026 with a dedicated capital budget of $14.6 million ${hydroCite}.`
      : zh
        ? "这两份范围文档未提及鹿特丹氢能冷链中心的资本预算或启用日期。"
        : "The scoped Documents do not state a capital budget or opening date for a Rotterdam hydrogen cold-storage hub.";
    emitReply(reply);
    return;
  }

  if (shape === "question") {
    if (!customEmit) {
      await requestPermission(sessionId, `call-perm-${nextReqId}`, "Run quick check command", "execute", {
        command: "echo dry-run-check",
      });
    }
    if (mindId) {
      await session.mcp.callTool("read_mind", { mindId });
    }
  }

  const found = await session.mcp.callTool("search", {
    query: zh ? "Northwind 营收 营业利润率 员工 鹿特丹" : "Northwind revenue operating margin staff Rotterdam",
    cited: true,
  });
  const docIds = [...new Set((found.passages ?? []).map((p) => p.documentId).filter(Boolean))];
  const allPassages = [...(found.passages ?? [])];
  for (const documentId of docIds) {
    const read = await session.mcp.callTool("read_passages", { documentId, cited: true });
    allPassages.push(...(read.passages ?? []));
  }
  const handles = extractHandles(allPassages);

  const revCite = findHandle(handles, zh ? "4820 万美元" : "$48.2 million");
  const marginCite = findHandle(handles, "18.4%");
  const staffCite = findHandle(handles, "1,420");
  const solarCite = findHandle(handles, "22%");
  const onTimeCite = findHandle(handles, "96.7%");

  if (shape === "question") {
    const reply = zh
      ? `Northwind 2026 年第三季度营收为 4820 万美元 ${revCite}，营业利润率为 18.4% ${marginCite}，三个区域中心总员工人数为 1,420 人 ${staffCite}。`
      : `Northwind reported Q3 2026 revenue of $48.2 million ${revCite}, an operating margin of 18.4% ${marginCite}, and 1,420 total staff across its three hubs ${staffCite}.`;
    emitReply(reply);
    return;
  }

  if (shape === "summary") {
    const markdown = zh
      ? [
          "1. Northwind 物流 2026 年第三季度营收为 4820 万美元，同比增长 11.5%。 " + revCite,
          "2. 2026 年第三季度营业利润率达到 18.4%，高于 2025 年第三季度的 16.0%。 " + marginCite,
          "3. Northwind 在西雅图、鹿特丹和新加坡运营 3 个区域中心，总员工人数为 1,420 人，鹿特丹屋顶光伏改造使用电量下降 22%。 " +
            `${staffCite} ${solarCite}`,
        ].join("\n\n")
      : [
          `1. Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year. ${revCite}`,
          `2. Operating margin in Q3 2026 reached 18.4%, compared with 16.0% in Q3 2025. ${marginCite}`,
          `3. Northwind operates 3 regional hubs in Seattle, Rotterdam, and Singapore with 1,420 total staff, and Rotterdam's solar roof upgrade cut electricity use by 22%. ${staffCite} ${solarCite}`,
        ].join("\n\n");
    await session.mcp.callTool("propose_changes", {
      mindId,
      changes: [{ paragraph: "¶0+", text: markdown }],
    });
    const reply = zh
      ? "我已将包含三项要点的 Northwind 摘要写入这篇笔记并附带引用。"
      : "I wrote the three-point Northwind summary directly into this Note with Citations.";
    emitReply(reply);
    return;
  }

  const checked = await session.mcp.callTool("check_mind_yourself", { mindId });
  if (Array.isArray(checked.passages) && checked.passages.length > 0) {
    await handlePreloadedCheckPrompt(session, sessionId, { ...checked, mindId }, emitReply);
    return;
  }
  let task = checked.task;
  let sentences = checked.sentences ?? [];
  let totalMarked = 0;
  let finalCounts = null;
  while (sentences.length > 0) {
    const results = sentences.map((s) => {
      const cites = [];
      if (s.text.includes("48.2") || s.text.includes("4820")) cites.push(revCite);
      if (s.text.includes("18.4")) cites.push(marginCite);
      if (s.text.includes("1,420") || s.text.includes("1420")) cites.push(staffCite);
      if (s.text.includes("96.7")) cites.push(onTimeCite);
      if (s.text.includes("22%")) cites.push(solarCite);
      const uniqueCites = [...new Set(cites.filter(Boolean))];
      return {
        n: s.n,
        verdict: "supported",
        cites: uniqueCites.length > 0 ? uniqueCites : staffCite ? [staffCite] : [],
      };
    });
    const reported = await session.mcp.callTool("report_check", { mindId, task, results });
    totalMarked += reported.marked ?? results.length;
    if (reported.counts) finalCounts = reported.counts;
    task = reported.task ?? "";
    sentences = reported.sentences ?? [];
  }
  const sup = finalCounts ? finalCounts.supported + (finalCounts.canBeCited ?? 0) : totalMarked;
  const need = finalCounts?.needLook ?? 0;
  const notChecked = finalCounts?.notChecked ?? 0;
  const reply = zh
    ? `核对完成：${sup} 条支持，${need} 条需查看，${notChecked} 条未核对。`
    : `Check complete: ${sup} supported, ${need} needing a look, ${notChecked} not checked.`;
  emitReply(reply);
}

async function handleStandalonePrompt(session, sessionId, promptText) {
  const zh = isChinese(promptText);
  const shape = detectShape(promptText);
  if (shape === "question") {
    await requestPermission(sessionId, `call-standalone-${nextReqId}`, "Read Northwind files", "read", {
      path: join(session.cwd, "Northwind-Q3-2026-Results.md"),
    });
  }
  // Confirm files exist in standalone cwd.
  const q3 = readFileSync(join(session.cwd, "Northwind-Q3-2026-Results.md"), "utf8");
  const hasRev = q3.includes("48.2");
  const reply =
    shape === "question"
      ? zh
        ? `（独立模式）营收 4820 万美元，营业利润率 18.4%，总员工 1,420 人（Northwind-Q3-2026-Results.md / Northwind-Facilities-Summary.md，已读取=${hasRev}）。`
        : `(Standalone) Q3 2026 revenue was $48.2M, operating margin 18.4%, and total staff 1,420 (Northwind-Q3-2026-Results.md, Northwind-Facilities-Summary.md; read=${hasRev}).`
      : shape === "summary"
        ? zh
          ? "1. 2026 年第三季度营收 4820 万美元，同比增长 11.5%。\n2. 营业利润率 18.4%，冷链货运贡献 1960 万美元。\n3. 3 个区域中心共 1,420 名员工，准时交付率 96.7%。"
          : "1. Q3 2026 revenue was $48.2M (+11.5% YoY).\n2. Operating margin reached 18.4% with $19.6M from cold-chain freight.\n3. Three regional hubs employ 1,420 staff with 96.7% on-time delivery."
        : zh
          ? "核对结果：3 条支持，0 条矛盾，0 条未支持。"
          : "Verification summary: 3 supported, 0 contradicted, 0 unsupported.";
  sendUpdate(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } });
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
  try {
    if (session.mcp) {
      await handleNotePrompt(session, "claude", promptText, (text) => {
        replyText = text;
      });
    } else {
      replyText = "ok";
    }
    sendAcp({ type: "assistant", message: { content: [{ type: "text", text: replyText }] } });
    sendAcp({ type: "result", subtype: "success", is_error: false, result: replyText });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendAcp({ type: "result", subtype: "error", is_error: true, result: message });
  }
}

async function onClaudeMessage(msg) {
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

let inBuf = "";
process.stdin.on("data", (chunk) => {
  inBuf += chunk.toString("utf8");
  let nl = inBuf.indexOf("\n");
  while (nl !== -1) {
    const line = inBuf.slice(0, nl).trim();
    inBuf = inBuf.slice(nl + 1);
    if (line) {
      const parsed = JSON.parse(line);
      void (claudeCliMode ? onClaudeMessage(parsed) : onMessage(parsed));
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
        serverName: typeof mcpServer?.name === "string" ? mcpServer.name : "incarnamind_note",
        lastMindId: "",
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
          serverName: typeof mcpServer?.name === "string" ? mcpServer.name : "incarnamind_note",
          lastMindId: "",
        });
      }
      sendAcp({ jsonrpc: "2.0", id: msg.id, result: { sessionId } });
      return;
    }

    if (msg.method === "_goose/unstable/session/extensions/list") {
      const state = sessions.get(msg.params?.sessionId);
      const serverName = state?.serverName ?? "incarnamind_note";
      sendAcp({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          extensions: [
            { extensionKey: serverName, extension: { type: "mcp", server: { name: serverName } } },
          ],
        },
      });
      return;
    }

    if (msg.method === "_goose/unstable/session/extensions/remove") {
      sendAcp({ jsonrpc: "2.0", id: msg.id, result: {} });
      return;
    }

    if (msg.method === "session/prompt") {
      const sessionId = msg.params?.sessionId;
      const session = sessions.get(sessionId);
      if (session) session.cancelled = false;
      const promptText = extractPromptText(msg.params?.prompt);
      if (session?.mcp) await handleNotePrompt(session, sessionId, promptText);
      else await handleStandalonePrompt(session ?? { cwd: process.cwd() }, sessionId, promptText);
      sendAcp({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: session?.cancelled ? "cancelled" : "end_turn" },
      });
      return;
    }

    if (msg.method === "session/cancel") {
      const target = sessions.get(msg.params?.sessionId);
      if (target) target.cancelled = true;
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
