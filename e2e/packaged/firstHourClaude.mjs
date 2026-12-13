// Scripted stand-in for `claude` on PATH during the packaged first-hour journey spec.
// Speaks Claude Code's stream protocol and reaches IncarnaMind only through its MCP config.
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = process.argv.slice(2);
const modeFile = process.env.INCARNAMIND_TEST_OWN_AI_MODE_FILE ?? "";
const configuredLang = process.env.INCARNAMIND_TEST_OWN_AI_LANG ?? "";
const readOr = (path, fallback) => {
  try {
    return readFileSync(path, "utf8").trim() || fallback;
  } catch {
    return fallback;
  }
};

if (args[0] === "--version") {
  console.log("2.1.330 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth" || args[0] === "purge") process.exit(0);

const MODELS = [
  {
    value: "default",
    resolvedModel: "claude-sonnet-5-5",
    displayName: "Default (recommended)",
    description: "Sonnet 5.5 · Best for everyday tasks",
  },
];

const own = args[args.indexOf("--permission-prompt-tool") + 1] === "stdio";
const serverOf = () => {
  const at = args.indexOf("--mcp-config");
  return JSON.parse(readFileSync(args[at + 1] ?? "", "utf8")).mcpServers.incarnamind;
};
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const hasHan = (text) => /\p{Script=Han}/u.test(text);
const firstSentence = (text) =>
  String(text ?? "")
    .split(/(?<=[.!?。！？])\s*/)[0]
    ?.trim() ?? "";

const normalizeCite = (raw) => {
  if (!raw) return "";
  return raw.startsWith("[cite:") ? raw : `[cite:${raw}]`;
};

function twoPageSummaryMarkdown(chinese, citeFact, citeCapital) {
  const c1 = citeFact ? ` ${citeFact}` : "";
  const c2 = citeCapital ? ` ${citeCapital}` : "";
  if (chinese) {
    return [
      "## 执行摘要",
      `隼湾07:40早班渡轮在2026年第三季度日均载客412人，因单坡道货车装船排队，有68%的工作日早班延误发船。${c1}`,
      "南泊位改造工程总造价为240万英镑，于2026年10月完工。",
      "阿德莫尔角第三座客运航站楼已获得全部规划许可。",
      "## 运营瓶颈分析",
      `根据2026海港运营手册第148页记录，工作日货运厢车在07:05至07:25集中进港，与步行乘客共用唯一液压坡道，导致早高峰延误持续累积。${c1}`,
      "北码头独立审计报告核验了日常系泊设备、岸电控制柜与登船通道维护台账，显示常规安全巡检执行到位，但单坡道装卸组织仍是准点率的最大短板。",
      "在客流高峰窗口内，07:40班次的延误会直接传导至岸上接驳班车与早班通勤列车，而09:15班次的准点表现明显更稳健，说明瓶颈主要集中在首班货客混装时段。",
      "## 资本支出与预算对照",
      `预算汇总表与海港运营手册第238页均记录了南泊位改造工程的资金安排，其中航道疏浚与护舷加固占全年海港资本支出的42%。${c2}`,
      "2026年港口预算总额为410万英镑，除南泊位改造外，坡道维护预算为34万英镑，引航运行预算为66万英镑，较2025年实际支出保持合理增幅。",
      "从资金结构看，基础设施大修占比显著高于日常运维，管理层需要在年度复盘中持续跟踪工程验收后的运营回报与坡道分流效益。",
      "## 下一步行动建议",
      "建议在下一季度运行图中优先将货运厢车装船窗口提前十五分钟，或在步行乘客登船通道设置独立缓冲队列，以压缩07:40早班渡轮发船前的坡道占用时长。",
      "同时应将北码头审计报告中的资本支出口径与2026海港运营手册及预算表逐项对账，确保董事会汇报材料中的各项关键数字完全一致。",
      "针对冬季精简时刻表与极端天气引航预案，运营团队需在11月切换前完成演练并同步更新值班手册，保持全年安全运行记录。",
    ].join("\n\n");
  }
  return [
    "## Executive Summary",
    `The 07:40 crossing from Kestrel Bay carried 412 passengers on average in Q3 2026 and departed late on 68% of weekday mornings due to single-ramp freight van loading.${c1}`,
    "The south berth upgrade cost £2.4 million and was completed in October 2026.",
    "A third passenger terminal at Ardmore Point has already received full planning permission.",
    "## Operational Bottleneck Analysis",
    `Page 148 of the Harbour Operations Manual confirms that weekday freight vans arrive between 07:05 and 07:25 and share the sole hydraulic ramp with foot passengers, creating recurring departure delays.${c1}`,
    "The North Pier Independent Audit Report reviewed berth masonry, mooring bollards, electrical shore power cabinets, and gangway safety rails across forty-five inspection appendices, finding routine maintenance compliant while single-ramp marshalling remains the primary punctuality constraint.",
    "During peak weekday sailings, delays on the 07:40 departure cascade directly into connecting rail transfers, whereas the 09:15 sailing shows far lower delay rates, isolating the bottleneck to early mixed freight-and-passenger boarding.",
    "## Capital Expenditure and Budget Review",
    `Both the operations manual (page 238) and the 2026 budget workbook track the south berth capital programme, where dredging and fender reinforcement represent 42% of annual harbour capital expenditure.${c2}`,
    "Total 2026 harbour spend is budgeted at £4.1 million, comprising the south berth capital upgrade alongside £340,000 for ramp maintenance and £660,000 for pilotage operations across the estate.",
    "Because capital refurbishment dominates the current annual budget, harbour leadership should tie post-completion performance reviews directly to berth turnaround times and weekday ramp throughput.",
    "## Recommended Next Steps",
    "Harbour operations should pilot an earlier freight-van loading window fifteen minutes ahead of foot-passenger boarding on weekday mornings to relieve congestion before the 07:40 departure.",
    "Finance and audit teams should reconcile every capital cost figure across the North Pier audit report, the Harbour Operations Manual, and the 2026 budget workbook ahead of the next board briefing.",
    "Before the November winter timetable takes effect, watch teams should complete hydraulic ramp load drills and verify emergency pilotage handovers so service reliability holds through winter weather.",
  ].join("\n\n");
}

async function handleUserMessage(message) {
  const mode = readOr(modeFile, "check");
  const prompt = String(message.message?.content ?? "");
  const mindId = prompt.match(/mindId: ([^)]+)\)/)?.[1];
  const inNote = /^In their (?:untitled )?note\b/.test(prompt);
  const chinese = configuredLang
    ? configuredLang === "zh-CN"
    : hasHan(prompt) || mode.endsWith("-zh");

  const agent = new Client({ name: "first-hour-claude", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...serverOf(), stderr: "pipe" }));
  const { tools } = await agent.listTools();
  say({
    type: "system",
    subtype: "init",
    model: MODELS[0].resolvedModel,
    session_id: "first-hour-session",
    ...(own && { permissionMode: "default" }),
    tools: tools.map((tool) => `mcp__incarnamind__${tool.name}`),
    mcp_servers: [{ name: "incarnamind", status: "connected" }],
  });

  let callIndex = 0;
  const use = async (name, input) => {
    const id = `fh-${++callIndex}`;
    say({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id, name: `mcp__incarnamind__${name}`, input }],
      },
    });
    const result = await agent.callTool({ name, arguments: input });
    say({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            is_error: result.isError === true,
            content: result.content,
          },
        ],
      },
    });
    return result.structuredContent;
  };

  const citePassage = async (passage, needle) => {
    if (!passage) return "";
    const lines = String(passage.text ?? "")
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    const matched =
      (needle ? lines.find((line) => line.includes(needle)) : undefined) ??
      firstSentence(passage.text) ??
      lines[0] ??
      "";
    if (!matched) return "";
    const cited = await use("cite", {
      citations: [{ passageId: passage.passageId, quote: matched }],
    });
    return normalizeCite(cited?.citations?.[0]?.cite ?? "");
  };

  const findFactPassages = async (isZh) => {
    const factSearch = await use("search", {
      query: isZh ? "第14.8节 隼湾 412" : "Section 14.8 Kestrel Bay 412",
    });
    const capSearch = await use("search", {
      query: isZh ? "第23.8节 南泊位 310万英镑" : "Section 23.8 south berth 3.1 million",
    });
    const factPassages = factSearch?.passages ?? [];
    const capPassages = capSearch?.passages ?? [];
    const factNeedle = isZh ? "第14.8节" : "Section 14.8";
    const capNeedle = isZh ? "第23.8节" : "Section 23.8";
    const factPassage =
      factPassages.find((p) => String(p.text ?? "").includes(factNeedle)) ??
      factPassages.find((p) => String(p.text ?? "").includes("412")) ??
      factPassages[0];
    const capPassage =
      capPassages.find((p) => String(p.text ?? "").includes(capNeedle)) ??
      capPassages.find(
        (p) =>
          String(p.text ?? "").includes("3.1 million") ||
          String(p.text ?? "").includes("310万英镑"),
      ) ??
      capPassages[0];
    return { factPassage, capPassage };
  };

  const finish = async (result) => {
    await agent.close();
    say({ type: "result", subtype: "success", is_error: false, result });
  };

  if (inNote && mode.startsWith("ask-cited")) {
    const { factPassage } = await findFactPassages(chinese);
    const cite = await citePassage(factPassage, "412");
    await finish(
      chinese
        ? `隼湾 07:40 早班渡轮在 2026 年第三季度日均载客 412 人，因单坡道货车装船排队，有 68% 的工作日早班延误发船。${cite ? ` ${cite}` : ""}`
        : `The 07:40 crossing from Kestrel Bay averaged 412 passengers in Q3 2026 and departed late on 68% of weekday mornings due to single-ramp freight van loading.${cite ? ` ${cite}` : ""}`,
    );
    return;
  }

  if (inNote && mode.startsWith("write-summary")) {
    const read = await use("read_mind", { mindId, named: true });
    const { factPassage, capPassage } = await findFactPassages(chinese);
    const citeFact = await citePassage(factPassage, "412");
    const citeCapital = await citePassage(capPassage, chinese ? "310万英镑" : "3.1 million");
    const paragraphs = twoPageSummaryMarkdown(chinese, citeFact, citeCapital).split("\n\n");
    const existing = [...(read?.markdown ?? "").matchAll(/^¶(\d+)\b/gm)].map((m) => Number(m[1]));
    const changes =
      existing.length >= 3
        ? [
            { paragraph: "¶2", text: paragraphs[0] ?? "" },
            { paragraph: "¶3", text: paragraphs[1] ?? "" },
            { paragraph: "¶3+", text: paragraphs.slice(2).join("\n\n") },
          ]
        : existing.length === 2
          ? [
              { paragraph: "¶1", text: paragraphs[0] ?? "" },
              { paragraph: "¶2", text: paragraphs[1] ?? "" },
              { paragraph: "¶2+", text: paragraphs.slice(2).join("\n\n") },
            ]
          : [{ paragraph: existing.length === 1 ? "¶1" : "¶0+", text: paragraphs.join("\n\n") }];
    await use("propose_changes", {
      mindId,
      version: read?.version,
      changes,
    });
    await finish(
      chinese
        ? "我已将两页汇总报告写入你的笔记，修改正等待你确认。"
        : "I drafted a two-page summary into your note; the changes are ready for you to accept.",
    );
    return;
  }

  if (inNote && mode.startsWith("meeting-fill")) {
    const read = await use("read_mind", { mindId, named: true });
    const transcriptDocId = readOr(`${modeFile}.transcript`, "");
    const transcriptPassages = transcriptDocId
      ? ((await use("read_passages", { documentId: transcriptDocId }))?.passages ?? [])
      : [];
    const first = transcriptPassages[0];
    const second = transcriptPassages[1] ?? first;
    const c1 = await citePassage(first, "");
    const c2 = await citePassage(second, "");
    const names = [...(read?.markdown ?? "").matchAll(/^¶(\d+)/gm)].map((m) => Number(m[1]));
    const target = names.length === 0 ? "¶0+" : `¶${Math.max(...names)}+`;
    const notesText = chinese
      ? [
          "## 会议纪要",
          `与会人员在本次两分钟通话中确认了总价与周五交付节点，并核对了合同条款。${c1 ? ` ${c1}` : ""}`,
          `团队已记录全部发言内容，待会后整理发送给相关成员。${c2 ? ` ${c2}` : ""}`,
        ].join("\n\n")
      : [
          "## Meeting Summary",
          `Speakers in this two-minute call reviewed the opening address and confirmed the Thursday morning follow-up schedule.${c1 ? ` ${c1}` : ""}`,
          `All captured remarks from both speakers were recorded in the saved transcript for review.${c2 ? ` ${c2}` : ""}`,
        ].join("\n\n");
    await use("propose_changes", {
      mindId,
      version: read?.version,
      changes: [{ paragraph: target, text: notesText }],
    });
    await finish(
      chinese
        ? "已根据会议转写稿补全你的笔记。"
        : "I filled in your meeting note from the transcript.",
    );
    return;
  }

  if (inNote && mode.startsWith("meeting-polish")) {
    const read = await use("read_mind", { mindId, named: true });
    const names = [...(read?.markdown ?? "").matchAll(/^¶(\d+)/gm)].map((m) => Number(m[1]));
    const target = names.length === 0 ? "¶0+" : `¶${Math.max(...names)}+`;
    const closing = chinese
      ? "各项行动负责人将在周五下午前确认跟进日期。"
      : "Action owners will confirm follow-up dates by Friday afternoon.";
    await use("propose_changes", {
      mindId,
      version: read?.version,
      changes: [{ paragraph: target, text: closing }],
    });
    await finish(
      chinese ? "已补充行动跟进结语。" : "I added the follow-up closing line to your meeting note.",
    );
    return;
  }

  // Default: sealed Check (for Note check, re-check, Word report file check, and Meeting note check).
  const given = await use("check_mind_yourself", { mindId });
  const firstBatchText = (given?.sentences ?? []).map((s) => s.text).join(" ");
  const noteZh = configuredLang ? configuredLang === "zh-CN" : hasHan(firstBatchText);
  const transcriptDocId = readOr(`${modeFile}.transcript`, "");
  const isMeetingCheck =
    mode.startsWith("check-meeting") || /two-minute call|两分钟通话|会议纪要/.test(firstBatchText);

  let citeFact = "";
  let citeCapital = "";
  let citeTranscript = "";
  if (isMeetingCheck && transcriptDocId) {
    const passages = (await use("read_passages", { documentId: transcriptDocId }))?.passages ?? [];
    citeTranscript = await citePassage(passages[0], "");
  } else {
    const { factPassage, capPassage } = await findFactPassages(noteZh);
    citeFact = await citePassage(factPassage, "412");
    citeCapital = await citePassage(capPassage, noteZh ? "310万英镑" : "3.1 million");
  }

  let batch = given;
  do {
    const sentences = batch?.sentences ?? [];
    const results = sentences.map((sentence) => {
      const text = String(sentence.text ?? "");
      if (isMeetingCheck) {
        return {
          n: sentence.n,
          verdict: "supported",
          ...(citeTranscript && { cites: [citeTranscript] }),
          explanation: noteZh
            ? "会议转写稿记录了该段通话内容。"
            : "Confirmed by the recorded meeting transcript.",
        };
      }
      if (text.includes("£2.4 million") || text.includes("240万英镑")) {
        return {
          n: sentence.n,
          verdict: "contradicted",
          ...(citeCapital && { cites: [citeCapital] }),
          explanation: noteZh
            ? "2026海港运营手册第238页写明南泊位改造工程总造价为310万英镑，而非240万英镑。"
            : "The Harbour Operations Manual (p. 238) states the south berth upgrade cost £3.1 million, not £2.4 million.",
        };
      }
      if (text.includes("Ardmore Point") || text.includes("阿德莫尔角")) {
        return {
          n: sentence.n,
          verdict: "not found",
          explanation: noteZh
            ? "已添加的文档中均未提及阿德莫尔角第三座客运航站楼。"
            : "None of the added documents mention a third passenger terminal at Ardmore Point.",
        };
      }
      if (text.includes("£3.1 million") || text.includes("310万英镑") || text.includes("42%")) {
        return {
          n: sentence.n,
          verdict: "supported",
          ...(citeCapital && { cites: [citeCapital] }),
          explanation: noteZh
            ? "2026海港运营手册第238页确认了该数字。"
            : "Confirmed by Section 23.8 (p. 238) of the Harbour Operations Manual.",
        };
      }
      if (text.includes("412") || text.includes("68%") || text.includes("07:40")) {
        return {
          n: sentence.n,
          verdict: "supported",
          ...(citeFact && { cites: [citeFact] }),
          explanation: noteZh
            ? "2026海港运营手册第148页确认了早班客流与延误比例。"
            : "Confirmed by Section 14.8 (p. 148) of the Harbour Operations Manual.",
        };
      }
      return {
        n: sentence.n,
        verdict: "supported",
        ...(citeFact && { cites: [citeFact] }),
        explanation: noteZh
          ? "已添加的海港文档支持该陈述。"
          : "Supported by the added harbour documents.",
      };
    });
    batch = await use("report_check", { mindId, task: batch.task, results });
  } while (batch?.task && (batch.sentences ?? []).length > 0);

  if (isMeetingCheck && modeFile) {
    writeFileSync(`${modeFile}.meeting-checked`, "checked\n");
  }
  await finish("Checked.");
}

let queue = Promise.resolve();
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "control_request") {
    say({
      type: "control_response",
      response:
        message.request?.subtype === "initialize" && own
          ? {
              subtype: "success",
              request_id: message.request_id,
              response: {
                models: MODELS,
                current_permission_mode: "default",
                hooks_applied: true,
                hook_on_failure_supported: true,
              },
            }
          : {
              subtype: "success",
              request_id: message.request_id,
              response: {
                effective: { disableAllHooks: true },
                sources: [{ source: "flagSettings", settings: {} }],
              },
            },
    });
    return;
  }
  if (message.type !== "user") return;
  queue = queue.then(() => handleUserMessage(message));
});
