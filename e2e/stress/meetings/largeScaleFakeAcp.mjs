#!/usr/bin/env node
/**
 * Scripted ACP v1 program for Meetings stress test M6: reads the real Transcript Passages
 * via IncarnaMind's MCP server, cites up to 100 quotes across the Transcript, and writes
 * a multi-thousand-character structured meeting summary directly into the Note.
 */
import { spawn } from "node:child_process";

if (process.argv.includes("--version") || process.argv.includes("-V")) {
  process.stdout.write("2.0.0\n");
  process.exit(0);
}

const TARGET_CITATIONS = Number(process.env.STRESS_TARGET_CITATIONS ?? "100");
const sessions = new Map();

function sendAcp(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendUpdate(sessionId, update) {
  sendAcp({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
}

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
            // ignore non-json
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
      clientInfo: { name: "stress-large-acp", version: "1.0.0" },
    });
    this.child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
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

function extractPromptText(prompt) {
  if (typeof prompt === "string") return prompt;
  if (!Array.isArray(prompt)) return "";
  return prompt
    .map((block) => (block && typeof block.text === "string" ? block.text : ""))
    .join("\n");
}

function pickQuotesFromPassages(passages, targetCount) {
  const quotes = [];
  for (const p of passages) {
    const lines = String(p.text ?? "")
      .split("\n")
      .map((line) =>
        line
          .replace(/^\s*(?:\[\d+:\d+(?::\d+)?\]\s*)?(?:Me|Them|Speaker \d+|我|对方)?\s*:?\s*/u, "")
          .trim(),
      )
      .filter((line) => line.length >= 10);
    for (const line of lines) {
      quotes.push({ passageId: p.passageId, quote: line.slice(0, 120) });
    }
  }
  if (quotes.length === 0) return [];
  const chosen = [];
  for (let i = 0; i < targetCount; i++) {
    chosen.push(quotes[i % quotes.length]);
  }
  return chosen;
}

async function handlePrompt(id, params) {
  const sessionId = params.sessionId;
  const session = sessions.get(sessionId);
  const promptText = extractPromptText(params.prompt);
  const mindMatch = /mindId[:\s"']+([0-9a-f-]{36})/i.exec(promptText);
  const docMatch = /documentId[:\s"']+([0-9a-f-]{36})/i.exec(promptText);
  const zh = /[\u4e00-\u9fff]/.test(promptText);

  if (!session?.mcp) {
    sendUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "No IncarnaMind MCP server attached." },
    });
    sendAcp({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    return;
  }

  const mcp = session.mcp;
  let mindId = mindMatch?.[1] ?? "";
  let documentId = docMatch?.[1] ?? "";

  if (!documentId || !mindId) {
    const listed = await mcp.callTool("list_workspace", {});
    if (!mindId) mindId = listed?.minds?.[0]?.id ?? "";
    if (!documentId) {
      const transcripts = (listed?.documents ?? []).filter((d) => d.kind === "transcript");
      documentId = transcripts[0]?.id ?? listed?.documents?.[0]?.id ?? "";
    }
  }

  // Read all passages of the Transcript in pages
  const allPassages = [];
  let from;
  for (let page = 0; page < 50; page++) {
    const read = await mcp.callTool("read_passages", {
      documentId,
      ...(from !== undefined ? { from } : {}),
    });
    const batch = Array.isArray(read?.passages) ? read.passages : [];
    allPassages.push(...batch);
    if (!read?.next || batch.length === 0) break;
    from = read.next;
  }

  const picks = pickQuotesFromPassages(allPassages, TARGET_CITATIONS * 2);
  // Cite in batches of 20 until TARGET_CITATIONS verified citations are collected.
  const cited = [];
  for (let i = 0; i < picks.length && cited.length < TARGET_CITATIONS; i += 20) {
    const chunk = picks.slice(i, i + 20);
    const res = await mcp.callTool("cite", { citations: chunk });
    const list = Array.isArray(res?.citations) ? res.citations : [];
    for (let j = 0; j < list.length && cited.length < TARGET_CITATIONS; j++) {
      if (list[j]?.cite) {
        cited.push({ quote: chunk[j].quote, cite: list[j].cite });
      }
    }
  }

  const { version } = await mcp.callTool("read_mind", { mindId, named: true });
  const heading = zh ? "## 会议详尽纪要" : "## Detailed Meeting Summary";
  const changes = [{ paragraph: "¶0+", text: heading }];
  const sectionNames = zh
    ? ["核心进展", "财务与运营数据", "风险与待确认事项", "后续行动安排"]
    : [
        "Key Operational Updates",
        "Financial and Capacity Metrics",
        "Risks and Open Questions",
        "Action Items and Deadlines",
      ];
  const perSection = Math.max(1, Math.ceil(cited.length / sectionNames.length));
  for (let s = 0; s < sectionNames.length; s++) {
    changes.push({ paragraph: "¶0+", text: `### ${sectionNames[s]}` });
    const slice = cited.slice(s * perSection, (s + 1) * perSection);
    for (let k = 0; k < slice.length; k++) {
      const item = slice[k];
      const line = zh
        ? `- 第 ${s * perSection + k + 1} 条要点：会议明确记录了“${item.quote}”，相关团队需据此跟进并核对时间节点 ${item.cite}`
        : `- Point ${s * perSection + k + 1}: The call explicitly recorded "${item.quote}", and the responsible team will track execution against the milestone ${item.cite}`;
      changes.push({ paragraph: "¶0+", text: line });
    }
  }

  await mcp.callTool("propose_changes", { mindId, version, changes });

  const replyBody = zh
    ? `已根据完整转写稿将 ${cited.length} 条带引用的要点整理写入笔记，涵盖 ${allPassages.length} 个段落，共四个章节，方便逐条回溯核对。`
    : `Filled the Note with ${cited.length} cited points drawn across ${allPassages.length} Transcript Passages, organized into four sections with full time-anchored citations.`;

  // Stream reply in realistic chunks
  for (let offset = 0; offset < replyBody.length; offset += 24) {
    sendUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: replyBody.slice(offset, offset + 24) },
    });
  }

  sendAcp({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
}

let inBuf = "";
process.stdin.on("data", async (chunk) => {
  inBuf += chunk.toString("utf8");
  let nl = inBuf.indexOf("\n");
  while (nl !== -1) {
    const line = inBuf.slice(0, nl).trim();
    inBuf = inBuf.slice(nl + 1);
    if (line.startsWith("{")) {
      try {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          sendAcp({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true },
              agentInfo: { name: "stress-large-acp", version: "2.0.0" },
            },
          });
        } else if (msg.method === "session/new") {
          const sessionId = `stress-sess-${sessions.size + 1}`;
          let mcp = null;
          const servers = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers : [];
          if (servers[0]) {
            mcp = new StdioMcpClient(servers[0]);
            await mcp.start();
          }
          sessions.set(sessionId, { mcp });
          sendAcp({
            jsonrpc: "2.0",
            id: msg.id,
            result: { sessionId },
          });
        } else if (msg.method === "session/prompt") {
          await handlePrompt(msg.id, msg.params);
        } else if (msg.method === "session/cancel") {
          if (msg.id !== undefined) sendAcp({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.id !== undefined) {
          sendAcp({ jsonrpc: "2.0", id: msg.id, result: {} });
        }
      } catch (err) {
        process.stderr.write(`largeScaleFakeAcp error: ${String(err)}\n`);
      }
    }
    nl = inBuf.indexOf("\n");
  }
});

process.on("exit", () => {
  for (const s of sessions.values()) s.mcp?.close();
});
