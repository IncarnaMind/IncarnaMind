#!/usr/bin/env node
/**
 * High-fidelity stand-in for Claude Code CLI used by the Check stress suite (#4226).
 * Speaks real Claude Code stream-json and drives IncarnaMind's real MCP server
 * (`check_mind_yourself`, `search`, `cite`, `report_check`) using a ground-truth plan file.
 *
 * Environment variables:
 *   INCARNAMIND_STRESS_CONFIG: JSON file with:
 *     - mode: "normal" | "slow-batch" | "fail-halfway" | "signed-out"
 *     - batchDelayMs?: number (delay before each report_check)
 *     - holdFile?: string (wait while this file exists after batch 1)
 *     - logFile?: string (JSONL log of every MCP call & sentence judged)
 *     - referenceLines?: string[] (the reference entries in the test paper)
 *     - truth?: Array<{ match: string, verdict: string, sourceQuote?: string, wrongFragment?: string, rightFragment?: string }>
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = process.argv.slice(2);
const configPath = process.env.INCARNAMIND_STRESS_CONFIG ?? "";

function readConfig() {
  try {
    return JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    return { mode: "normal", truth: [] };
  }
}

function logEvent(cfg, entry) {
  if (!cfg.logFile) return;
  try {
    appendFileSync(cfg.logFile, `${JSON.stringify({ at: Date.now(), pid: process.pid, ...entry })}\n`);
  } catch {
    // ignore
  }
}

const cfg0 = readConfig();
if (args[0] === "--version") {
  console.log("2.1.330 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth") {
  process.exit(cfg0.mode === "signed-out" ? 1 : 0);
}
if (args[0] === "purge") {
  process.exit(0);
}

const say = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const serverOf = () => {
  const at = args.indexOf("--mcp-config");
  return JSON.parse(readFileSync(args[at + 1] ?? "", "utf8")).mcpServers.incarnamind;
};

/** Finds the first [:x.yzz] handle in a passage text whose sentence contains `needle` (or the first handle). */
function findHandleInPassages(passages, refIds, needle) {
  const map = new Map((passages ?? []).map((p) => [p.ref, p.text ?? ""]));
  const ordered =
    Array.isArray(refIds) && refIds.length > 0
      ? refIds.map((r) => map.get(r)).filter(Boolean)
      : [...map.values()];
  if (needle) {
    for (const text of ordered) {
      const matches = [...text.matchAll(/(\[:\d+\.\d+[a-z]{2}\])\s*([^\n\[]+)/g)];
      const hit = matches.find((m) => m[2].includes(needle) || needle.includes(m[2].trim()));
      if (hit) return hit[1];
    }
    return null;
  }
  for (const text of ordered) {
    const matches = [...text.matchAll(/(\[:\d+\.\d+[a-z]{2}\])\s*([^\n\[]+)/g)];
    if (matches[0]) return matches[0][1];
  }
  return null;
}

function isChinese(text) {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return han > 0 && han >= (text.match(/\p{Script=Latin}+/gu)?.length ?? 0);
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.type === "control_request") {
    say({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: { effective: { disableAllHooks: true }, sources: [] },
      },
    });
    return;
  }
  if (message.type !== "user") return;

  const cfg = readConfig();
  const promptText =
    typeof message.message?.content === "string"
      ? message.message.content
      : Array.isArray(message.message?.content)
        ? message.message.content.map((c) => c.text ?? "").join("\n")
        : "";
  const mindMatch = promptText.match(/mindId[:\s"`]+([^\s"`.,;)]+)/i);
  const mindId = mindMatch?.[1] ?? "";
  logEvent(cfg, { event: "start", mindId, mode: cfg.mode });

  say({
    type: "system",
    subtype: "init",
    session_id: `stress-${process.pid}`,
    model: "claude-sonnet-5-5",
    tools: [
      "mcp__incarnamind__check_mind_yourself",
      "mcp__incarnamind__search",
      "mcp__incarnamind__read_passages",
      "mcp__incarnamind__cite",
      "mcp__incarnamind__run_analysis",
      "mcp__incarnamind__report_check",
    ],
    mcp_servers: [{ name: "incarnamind", status: "connected" }],
  });

  if (cfg.mode === "signed-out") {
    say({
      type: "assistant",
      error: "authentication_failed",
      message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] },
    });
    say({
      type: "result",
      subtype: "success",
      is_error: true,
      result: "Not logged in · Please run /login",
    });
    process.exit(0);
  }

  const server = serverOf();
  const agent = new Client({ name: "stress-own-ai", version: "1.0.0" });
  try {
    await agent.connect(
      new StdioClientTransport({
        command: server.command,
        args: server.args ?? [],
        env: { ...process.env, ...(server.env ?? {}) },
        stderr: "pipe",
      }),
    );

    const callTool = async (name, toolArgs) => {
      const res = await agent.callTool({ name, arguments: toolArgs });
      if (res.isError) {
        logEvent(cfg, { event: "tool_error", name, content: res.content });
      }
      return res.structuredContent ?? {};
    };

    const first = await callTool("check_mind_yourself", { mindId });
    logEvent(cfg, {
      event: "check_mind_yourself",
      mindId,
      task: first.task ?? null,
      waits: first.waits ?? false,
      keys: Object.keys(first),
      sentenceCount: (first.sentences ?? []).length,
      sentences: (first.sentences ?? []).map((s) => ({ n: s.n, text: s.text })),
    });

    // For multi-sheet workbooks, drain all paginated sheet context before reporting (#3974).
    let nextSheet = first.sheetsNext;
    while (typeof nextSheet === "number") {
      const sheetPage = await callTool("check_mind_yourself", { mindId, sheetsFrom: nextSheet });
      nextSheet = sheetPage.sheetsNext;
    }

    let batch = first;
    let batchNumber = 0;
    const truthRules = Array.isArray(cfg.truth) ? cfg.truth : [];

    const drawIfWaiting = async (current) => {
      let cur = current;
      let hops = 0;
      while (
        cur?.task &&
        (!Array.isArray(cur.sentences) || cur.sentences.length === 0) &&
        cur.waits &&
        hops < 4
      ) {
        hops += 1;
        cur = await callTool("check_mind_yourself", { mindId, task: cur.task });
        logEvent(cfg, {
          event: "check_mind_yourself_next",
          mindId,
          task: cur.task ?? null,
          sentenceCount: (cur.sentences ?? []).length,
          sentences: (cur.sentences ?? []).map((s) => ({ n: s.n, text: s.text })),
        });
      }
      return cur;
    };

    batch = await drawIfWaiting(batch);

    while (batch?.task && Array.isArray(batch.sentences) && batch.sentences.length > 0) {
      batchNumber += 1;
      const latestCfg = readConfig();
      if (latestCfg.holdBeforeReport && batchNumber === 1 && latestCfg.holdFile) {
        logEvent(cfg, { event: "holding-before-report", batchNumber });
        while (existsSync(latestCfg.holdFile)) {
          await sleep(100);
        }
        logEvent(cfg, { event: "released-before-report", batchNumber });
      }
      if (latestCfg.batchDelayMs > 0) {
        await sleep(latestCfg.batchDelayMs);
      }

      const passages = batch.passages ?? [];
      const results = [];

      for (const sentence of batch.sentences) {
        const zh = isChinese(sentence.text);
        const rule = truthRules.find(
          (r) => sentence.text.includes(r.match) || r.match.includes(sentence.text),
        );
        const verdict = rule?.verdict ?? "not found";
        let cite = null;
        if (verdict === "supported" || verdict === "contradicted") {
          // 1. Try existing cited handles or passage handles given by IncarnaMind
          if (Array.isArray(sentence.cited) && sentence.cited.length > 0) {
            cite = sentence.cited[0];
          }
          if (!cite) {
            cite = findHandleInPassages(passages, sentence.passages, rule?.sourceQuote);
          }
          // 2. Fallback: search + cite through the real MCP server
          if (!cite && rule?.sourceQuote) {
            const searched = await callTool("search", { query: rule.sourceQuote.slice(0, 80) });
            const hit = (searched.passages ?? [])[0];
            if (hit) {
              const minted = await callTool("cite", {
                passageId: hit.passageId ?? hit.id,
                quote: rule.sourceQuote,
              });
              if (minted.handle) cite = minted.handle;
            }
          }
        }

        const tag = sentence.text.trim().slice(0, 28);
        if (verdict === "supported" && cite) {
          results.push({
            n: sentence.n,
            verdict: "supported",
            cites: [cite],
            explanation: zh
              ? `参考文档印证了「${tag}」的船次与营收数字。`
              : `The cited passage confirms the figures for "${tag}".`,
          });
        } else if (verdict === "contradicted" && cite) {
          results.push({
            n: sentence.n,
            verdict: "contradicted",
            cites: [cite],
            otherwise: [cite],
            explanation: zh
              ? `「${tag}」与文档不符，文档记录为 ${rule?.rightFragment ?? "另一数值"}。`
              : `For "${tag}", the reference document states ${rule?.rightFragment ?? "a different figure"}.`,
            ...(rule?.wrongFragment &&
              rule?.rightFragment && {
                change: { replace: rule.wrongFragment, with: rule.rightFragment },
              }),
          });
        } else if (verdict === "own view") {
          results.push({
            n: sentence.n,
            verdict: "own view",
            cites: [],
            explanation: zh
              ? `「${tag}」表达作者自身规划建议，属于作者的判断。`
              : `"${tag}" states the writer's own recommendation rather than a document fact.`,
          });
        } else {
          results.push({
            n: sentence.n,
            verdict: "not found",
            cites: [],
            explanation: zh
              ? `在所选文档中未找到支持「${tag}」的记录。`
              : `No passage in the searched documents covers "${tag}".`,
          });
        }
      }

      const references =
        latestCfg.referenceLines &&
        batch.references
          ?.filter(({ text }) => latestCfg.referenceLines.includes(text))
          .map(({ b }) => b);
      const next = await callTool("report_check", {
        mindId,
        task: batch.task,
        results,
        ...(references && { references }),
      });

      logEvent(cfg, {
        event: "report_check",
        mindId,
        batchNumber,
        task: batch.task,
        reported: results.length,
        reportedTexts: batch.sentences.map((s) => s.text),
        confirmed: next.confirmed ?? null,
        unconfirmed: next.unconfirmed ?? null,
        nextCount: (next.sentences ?? []).length,
      });

      // Emit streaming progress tick so ownAi.ts knows we are alive
      say({
        type: "assistant",
        message: { content: [{ type: "text", text: `Checked batch ${batchNumber}.` }] },
      });

      if (latestCfg.mode === "fail-halfway" && batchNumber >= 1) {
        logEvent(cfg, { event: "fail-halfway", batchNumber });
        await agent.close();
        say({
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          result: "API Error: 529 Overloaded (simulated halfway failure)",
        });
        process.exit(1);
      }

      if (latestCfg.mode === "slow-batch" && batchNumber >= 1 && latestCfg.holdFile) {
        logEvent(cfg, { event: "holding", batchNumber });
        while (existsSync(latestCfg.holdFile)) {
          await sleep(100);
        }
        logEvent(cfg, { event: "released", batchNumber });
      }

      batch = await drawIfWaiting(next);
    }

    await agent.close();
    logEvent(cfg, { event: "done", mindId, batches: batchNumber });
    say({ type: "result", subtype: "success", is_error: false, result: "Check complete." });
  } catch (error) {
    logEvent(cfg, {
      event: "error",
      mindId,
      message: error instanceof Error ? error.message : String(error),
    });
    await agent.close().catch(() => {});
    say({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      result: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }
});
