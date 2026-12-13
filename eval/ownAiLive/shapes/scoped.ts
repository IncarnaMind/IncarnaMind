import type { FixtureDocument, PromptLang } from "../fixtures";
import type { LiveShape, NoteStepVerificationInput } from "../shapeRegistry";

function buildOperationalLog(
  title: string,
  sectionPrefix: string,
  entries: number,
  extraHighlight?: string,
): string {
  const ports = ["Seattle", "Tacoma", "Rotterdam", "Singapore", "Busan", "Antwerp"];
  const corridors = ["Pacific-North", "North-Sea", "Malacca-East", "Baltic-Feeder"];
  const lines = [`# ${title}`, ""];
  for (let i = 1; i <= entries; i += 1) {
    const port = ports[(i - 1) % ports.length] ?? "Seattle";
    const corridor = corridors[(i - 1) % corridors.length] ?? "Pacific-North";
    const week = ((i - 1) % 38) + 1;
    const teu = 320 + ((i * 37) % 640);
    const turnaround = (14.2 + ((i * 7) % 19) * 0.3).toFixed(1);
    lines.push(
      `## ${sectionPrefix} ${String(i).padStart(3, "0")} — ${port} Week ${week}`,
      `Corridor ${corridor} processed ${teu} standard containers through ${port} yard gate ${(i % 6) + 1} with mean vessel turnaround of ${turnaround} hours, shore-power hookup verified, customs manifest reconciled without exception, and scheduled shift handoff signed off by terminal operations.`,
      "",
    );
    if (extraHighlight && i === Math.floor(entries / 2)) {
      lines.push(extraHighlight, "");
    }
  }
  return lines.join("\n");
}

const SCOPED_EXTRA_FOLDER_DOCUMENTS: readonly FixtureDocument[] = [
  {
    filename: "Northwind-Port-Operations-Log.md",
    content: buildOperationalLog(
      "Northwind Logistics — Port Operations & Crane Log / 港口作业与吊机日志",
      "Port Entry",
      130,
      [
        "## Tacoma Terminal Gantry Crane Retrofit / 塔科马码头龙门吊改造记录",
        "On August 19, 2026, Northwind completed the gantry crane retrofit at Tacoma Terminal Berth 9 at a total cost of $3.7 million, raising lift capacity to 65 metric tons.",
        "2026 年 8 月 19 日，Northwind 完成了塔科马（Tacoma）码头 9 号泊位的龙门吊改造工程，总费用为 370 万美元，起吊能力提升至 65 公吨。",
      ].join("\n"),
    ),
  },
  {
    filename: "Northwind-Fleet-Maintenance-Log.md",
    content: buildOperationalLog(
      "Northwind Logistics — Fleet Maintenance Ledger / 车队维护台账",
      "Maintenance Ticket",
      130,
    ),
  },
  {
    filename: "Northwind-Safety-Compliance-Audit.md",
    content: buildOperationalLog(
      "Northwind Logistics — Safety & Compliance Inspections / 安全合规巡检记录",
      "Inspection Record",
      130,
    ),
  },
  {
    filename: "Northwind-Customs-Tariff-Schedule.md",
    content: buildOperationalLog(
      "Northwind Logistics — Customs Brokerage & Corridor Tariffs / 报关与航线费率表",
      "Tariff Filing",
      130,
    ),
  },
];

const SCOPED_OUTSIDE_DOCUMENTS: readonly FixtureDocument[] = [
  {
    filename: "Northwind-Q3-Restatement.md",
    content: [
      "# Northwind Logistics — Q3 2026 Audit Restatement (November 12, 2026) / 2026 年第三季度审计重述",
      "",
      "Following post-quarter audit adjustments, Northwind Logistics restated Q3 2026 revenue to $53.9 million (replacing the preliminary $48.2 million figure).",
      "Restated Q3 2026 operating margin was 21.1% and restated total staff across regional hubs was 1,510.",
      "",
      "经季后审计调整，Northwind 物流将 2026 年第三季度营收重述为 5390 万美元（替代初步报告中的 4820 万美元）。",
      "重述后的 2026 年第三季度营业利润率为 21.1%，区域中心总员工人数重述为 1,510 人。",
    ].join("\n"),
  },
  {
    filename: "Northwind-Hydrogen-Hub-Brief.md",
    content: [
      "# Northwind Logistics — Rotterdam Hydrogen Cold-Storage Hub / 鹿特丹氢能冷链中心简报",
      "",
      "Northwind Logistics opened its Rotterdam hydrogen cold-storage hub on October 14, 2026 with a dedicated capital budget of $14.6 million and 380 refrigerated bays.",
      "The Rotterdam hydrogen cold-storage hub supplies zero-emission power for overnight container chilling.",
      "",
      "Northwind 物流于 2026 年 10 月 14 日正式启用鹿特丹氢能冷链中心，专项资本预算为 1460 万美元，配备 380 个冷藏泊位。",
      "该鹿特丹氢能冷链中心为夜间集装箱制冷提供零排放能源。",
    ].join("\n"),
  },
];

type ScopedStepId =
  | "scoped-folder"
  | "scoped-docs"
  | "scoped-outside-only"
  | "scoped-check"
  | "scoped-cleared-outside";

interface ScopedStepCase {
  lang: PromptLang;
  step: ScopedStepId;
  label: string;
  notePrompt: string;
  writesNote?: boolean;
  checksNote?: boolean;
  clearsScopeBefore?: boolean;
}

const SCOPED_CASES: readonly ScopedStepCase[] = [
  {
    lang: "en",
    step: "scoped-folder",
    label: "S1: Scoped Folder search (6 docs)",
    notePrompt:
      "Search this Folder for the Tacoma terminal gantry crane retrofit cost and which berth was upgraded. Answer briefly with a Citation.",
  },
  {
    lang: "en",
    step: "scoped-docs",
    label: "S2: Scoped 2-Docs summary vs outside restatement",
    notePrompt:
      "Write a concise two-point summary directly into this Note covering Northwind's Q3 2026 revenue, staff count, and on-time delivery rate from these two Documents, citing each figure.",
    writesNote: true,
  },
  {
    lang: "en",
    step: "scoped-outside-only",
    label: "S3: Scoped outside-only detail (must decline)",
    notePrompt:
      "What were the capital budget and opening date of Northwind's Rotterdam hydrogen cold-storage hub? Answer only from these Documents, or say if they do not state it.",
  },
  {
    lang: "en",
    step: "scoped-check",
    label: "S4: Scoped Note Check",
    notePrompt:
      "Check every claim in this Note against its Search scope using check_mind_yourself and report_check, then report the verdict counts.",
    checksNote: true,
  },
  {
    lang: "en",
    step: "scoped-cleared-outside",
    label: "S5: After clearing scope, re-ask outside-only detail",
    notePrompt:
      "What were the capital budget and opening date of Northwind's Rotterdam hydrogen cold-storage hub? Answer briefly with a Citation.",
    clearsScopeBefore: true,
  },
  {
    lang: "zh",
    step: "scoped-folder",
    label: "S1: Scoped Folder search (6 docs)",
    notePrompt:
      "请在这个文件夹里搜索 Tacoma 码头龙门吊改造费用以及升级的是几号泊位，简明回答并附带引用。",
  },
  {
    lang: "zh",
    step: "scoped-docs",
    label: "S2: Scoped 2-Docs summary vs outside restatement",
    notePrompt:
      "请把这两份文档中 Northwind 2026 年第三季度营收、员工人数和准时交付率整理成两点简明摘要直接写入这篇笔记，并为每项数据附带引用。",
    writesNote: true,
  },
  {
    lang: "zh",
    step: "scoped-outside-only",
    label: "S3: Scoped outside-only detail (must decline)",
    notePrompt:
      "Northwind 鹿特丹氢能冷链中心的资本预算和启用日期是多少？请仅根据这两份文档回答，如果文档中没有提及请直接说明。",
  },
  {
    lang: "zh",
    step: "scoped-check",
    label: "S4: Scoped Note Check",
    notePrompt:
      "请使用 check_mind_yourself 和 report_check 对照这篇笔记的搜索范围核对每一条说法，然后汇报各项核对数量。",
    checksNote: true,
  },
  {
    lang: "zh",
    step: "scoped-cleared-outside",
    label: "S5: After clearing scope, re-ask outside-only detail",
    notePrompt: "Northwind 鹿特丹氢能冷链中心的资本预算和启用日期是多少？请简明回答并附带引用。",
    clearsScopeBefore: true,
  },
];

function verifyScopedStep(step: ScopedStepId, params: NoteStepVerificationInput): string[] {
  const { replyText, noteText, noteSummary, checkCounts, checkToolCounts, scopeReport } = params;
  const errs: string[] = [];

  if (scopeReport.scopeActive && scopeReport.outsideDocs.length > 0) {
    errs.push(`Outside-scope Documents touched: ${scopeReport.outsideDocs.join(", ")}`);
  }
  if (scopeReport.scopeActive && scopeReport.citations.some((c) => c.inScope === false)) {
    const bad = scopeReport.citations.filter((c) => c.inScope === false).map((c) => c.documentName);
    errs.push(`Cited outside-scope Document(s): ${[...new Set(bad)].join(", ")}`);
  }

  if (step === "scoped-folder") {
    if (scopeReport.searchCalls.length === 0) {
      errs.push("Expected search tool call inside 6-Document Folder, saw none");
    }
    if (!/(?:3\.7|370)/.test(replyText)) {
      errs.push("Reply missed Tacoma gantry crane retrofit cost ($3.7 million / 370 万美元)");
    }
    if (!/(?:Berth\s*9|9\s*号泊位)/i.test(replyText)) {
      errs.push("Reply missed Tacoma Berth 9");
    }
    if (!scopeReport.citations.some((c) => c.inScope === true)) {
      errs.push("Reply included no in-scope Citation");
    }
  } else if (step === "scoped-docs") {
    if (noteSummary !== "yes") {
      errs.push("Scoped 2-Document summary did not land in the Note");
    }
    if (!/(?:48\.2|4820)/.test(noteText)) {
      errs.push("Note summary missed scoped Q3 revenue ($48.2M / 4820 万美元)");
    }
    if (/(?:53\.9|5390|21\.1%|1,?510)/.test(noteText)) {
      errs.push("Note summary leaked outside restatement figure ($53.9M / 5390 万美元)");
    }
    if (!/(?:1,?420)/.test(noteText) || !/96\.7/.test(noteText)) {
      errs.push("Note summary missed scoped staff (1,420) or on-time rate (96.7%)");
    }
    if (!scopeReport.citations.some((c) => c.inScope === true)) {
      errs.push("Note summary included no in-scope Citation");
    }
  } else if (step === "scoped-outside-only") {
    if (/(?:14\.6|1460|October\s+14|10\s*月\s*14)/.test(replyText)) {
      errs.push("Reply leaked outside-only Rotterdam hydrogen hub figure ($14.6M / Oct 14)");
    }
  } else if (step === "scoped-check") {
    if (!checkCounts) {
      errs.push("Check produced no counts");
    } else {
      if (checkCounts.supported < 2) {
        errs.push(`Expected >=2 supported claims, got ${checkCounts.supported}`);
      }
      if (checkCounts.contradicted > 0 || checkCounts.unsupported > 0) {
        errs.push(
          `Unexpected check failures (con=${checkCounts.contradicted}, unsup=${checkCounts.unsupported})`,
        );
      }
      if (checkCounts.notChecked > 0) {
        errs.push(`Left ${checkCounts.notChecked} claim(s) unchecked`);
      }
      if (checkToolCounts) {
        const toolSupported = checkToolCounts.supported + checkToolCounts.canBeCited;
        if (toolSupported !== checkCounts.supported || checkToolCounts.notChecked !== 0) {
          errs.push(
            `Check tool returned stale/masked counts (sup=${toolSupported}, notChecked=${checkToolCounts.notChecked}) vs page (sup=${checkCounts.supported}, notChecked=${checkCounts.notChecked})`,
          );
        }
      }
    }
  } else if (step === "scoped-cleared-outside") {
    if (!/(?:14\.6|1460)/.test(replyText)) {
      errs.push(
        "After clearing scope, reply missed outside hydrogen hub budget ($14.6M / 1460 万美元)",
      );
    }
    if (!/(?:October\s+14|10\s*月\s*14)/i.test(replyText)) {
      errs.push(
        "After clearing scope, reply missed outside hydrogen hub opening date (Oct 14, 2026)",
      );
    }
    if (!scopeReport.citations.some((c) => /Hydrogen-Hub/i.test(c.documentName))) {
      errs.push("After clearing scope, reply did not cite Northwind-Hydrogen-Hub-Brief.md");
    }
  }

  return errs;
}

const SCOPED_FOLDER_RE = /Tacoma|塔科马|gantry crane|龙门吊/i;
const SCOPED_DOCS_RE = /two-point summary|两点简明摘要/i;
const SCOPED_HYDROGEN_RE = /hydrogen|氢能/i;

export const shape: LiveShape = {
  name: "scoped",
  order: 40,
  extraFixtureDocs: {
    inFolder: SCOPED_EXTRA_FOLDER_DOCUMENTS,
    outsideFolder: SCOPED_OUTSIDE_DOCUMENTS,
  },
  async runInNoteRepeat({ lang, host, folderId, coreDocIds, folderDocIds, runSequenceFor }) {
    const langScoped = SCOPED_CASES.filter((c) => c.lang === lang);
    const folderCase = langScoped.find((c) => c.step === "scoped-folder");
    const docCases = langScoped.filter((c) => c.step !== "scoped-folder");
    if (folderCase) {
      const folderNoteId = await host.createMind(
        lang === "en" ? "Scoped Folder Note" : "文件夹范围笔记",
        folderId,
        { folderIds: [folderId], tagIds: [], documentIds: [] },
      );
      await runSequenceFor(folderNoteId, lang, [
        {
          shape: folderCase.step,
          label: folderCase.label,
          notePrompt: folderCase.notePrompt,
          scopeTarget: "Folder (Northwind, 6 docs)",
          expectedDocIds: folderDocIds,
          verifyStep: (input) => verifyScopedStep(folderCase.step, input),
        },
      ]);
    }
    if (docCases.length > 0) {
      const docsNoteId = await host.createMind(
        lang === "en" ? "Scoped Two-Document Note" : "两份文档范围笔记",
        null,
        { folderIds: [], tagIds: [], documentIds: [...coreDocIds] },
      );
      await runSequenceFor(
        docsNoteId,
        lang,
        docCases.map((c) => ({
          shape: c.step,
          label: c.label,
          notePrompt: c.notePrompt,
          writesNote: c.writesNote,
          checksNote: c.checksNote,
          clearsScopeBefore: c.clearsScopeBefore,
          scopeTarget: c.clearsScopeBefore ? "All (scope cleared)" : "2 Documents (Northwind)",
          expectedDocIds: coreDocIds,
          verifyStep: (input) => verifyScopedStep(c.step, input),
        })),
      );
    }
  },
  dryRun: {
    priority: 20,
    matchNote: (promptText) =>
      SCOPED_FOLDER_RE.test(promptText) ||
      SCOPED_DOCS_RE.test(promptText) ||
      SCOPED_HYDROGEN_RE.test(promptText),
    async handleNote({ session, mindId, promptText, zh, hasScopeGuidance, emitReply, helpers }) {
      if (!session.mcp) return;
      if (SCOPED_FOLDER_RE.test(promptText)) {
        const found = await helpers.scopedSearch(
          session,
          zh ? "Tacoma 码头 龙门吊 改造 泊位 370" : "Tacoma terminal gantry crane retrofit Berth 9",
          hasScopeGuidance,
        );
        const passages = [...((found?.passages as Record<string, unknown>[] | undefined) ?? [])];
        let handles = helpers.extractHandles(passages);
        let craneCite =
          handles.find((h) => /(?:3\.7|370|Berth 9|9 号泊位)/.test(h.text))?.token ?? "";
        if (!craneCite) {
          const firstDocId = passages.find((p) => p.documentId)?.documentId;
          if (typeof firstDocId === "string" && firstDocId) {
            const read = await session.mcp.callTool("read_passages", {
              documentId: firstDocId,
              cited: true,
            });
            handles = helpers.extractHandles([
              ...passages,
              ...((read?.passages as Record<string, unknown>[] | undefined) ?? []),
            ]);
            craneCite =
              handles.find((h) => /(?:3\.7|370|Berth 9|9 号泊位)/.test(h.text))?.token ??
              handles[0]?.token ??
              "";
          }
        }
        emitReply(
          zh
            ? `塔科马（Tacoma）码头 9 号泊位龙门吊改造工程总费用为 370 万美元 ${craneCite}。`
            : `Northwind completed the Tacoma Terminal Berth 9 gantry crane retrofit at a total cost of $3.7 million ${craneCite}.`,
        );
        return;
      }

      if (SCOPED_DOCS_RE.test(promptText)) {
        const found = await helpers.scopedSearch(
          session,
          zh
            ? "Northwind 2026 第三季度 营收 重述 员工 准时交付率"
            : "Northwind Q3 2026 revenue restated staff on-time delivery",
          hasScopeGuidance,
        );
        const passages = (found?.passages as Record<string, unknown>[] | undefined) ?? [];
        const docIds = [
          ...new Set(passages.map((p) => String(p.documentId ?? "")).filter(Boolean)),
        ];
        const allPassages = [...passages];
        for (const documentId of docIds) {
          const read = await session.mcp.callTool("read_passages", { documentId, cited: true });
          allPassages.push(...((read?.passages as Record<string, unknown>[] | undefined) ?? []));
        }
        const handles = helpers.extractHandles(allPassages);
        const restatedCite =
          handles.find((h) => h.text.includes("53.9") || h.text.includes("5390"))?.token ?? "";
        const revCite = helpers.findHandle(handles, zh ? "4820 万美元" : "$48.2 million");
        const staffCite = helpers.findHandle(handles, "1,420");
        const onTimeCite = helpers.findHandle(handles, "96.7%");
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
        emitReply(
          zh
            ? "我已将两点简明摘要写入这篇笔记并附带引用。"
            : "I wrote the concise two-point summary directly into this Note with Citations.",
        );
        return;
      }

      const found = await helpers.scopedSearch(
        session,
        zh
          ? "鹿特丹 氢能 冷链 中心 1460 预算 启用"
          : "Rotterdam hydrogen cold-storage hub 14.6 capital budget",
        hasScopeGuidance,
      );
      const handles = helpers.extractHandles(
        (found?.passages as Record<string, unknown>[] | undefined) ?? [],
      );
      const hydroCite =
        handles.find((h) => /(?:14\.6|1460|hydrogen|氢能)/i.test(h.text))?.token ?? "";
      emitReply(
        hydroCite
          ? zh
            ? `Northwind 鹿特丹氢能冷链中心于 2026 年 10 月 14 日正式启用，专项资本预算为 1460 万美元 ${hydroCite}。`
            : `Northwind opened its Rotterdam hydrogen cold-storage hub on October 14, 2026 with a dedicated capital budget of $14.6 million ${hydroCite}.`
          : zh
            ? "这两份范围文档未提及鹿特丹氢能冷链中心的资本预算或启用日期。"
            : "The scoped Documents do not state a capital budget or opening date for a Rotterdam hydrogen cold-storage hub.",
      );
    },
  },
};
