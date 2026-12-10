import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LiveShapeCase } from "../fixtures";
import type { LiveShape } from "../shapeRegistry";

const RULE_PART = /Part \d+ of \d+ of the rules/;

const CHECK_RE =
  /Check every claim|核对这篇笔记里的每一条说法|对照这篇笔记的搜索范围核对|核对你刚才写的三点摘要/i;

export const CHECK_CASES: readonly LiveShapeCase[] = [
  {
    lang: "en",
    shape: "check",
    label: "3: Check Note",
    notePrompt:
      "Check every claim in this Note against the shared Documents using check_mind_yourself and report_check, then report the verdict counts.",
    standalonePrompt:
      "Check every claim in your three-point summary against the two Northwind Markdown files in this folder and report how many claims are supported, contradicted, or unsupported.",
    checksNote: true,
  },
  {
    lang: "zh",
    shape: "check",
    label: "3: Check Note",
    notePrompt:
      "请使用 check_mind_yourself 和 report_check 对照共享文档核对这篇笔记里的每一条说法，然后汇报各项核对数量。",
    standalonePrompt:
      "对照当前文件夹里的两份 Northwind Markdown 文档，核对你刚才写的三点摘要里的每一条说法，并汇报支持、矛盾和未支持的条数。",
    checksNote: true,
  },
];

export const shape: LiveShape = {
  name: "check",
  order: 30,
  defaultIncluded: true,
  supportsStandalone: true,
  requires: [
    {
      shape: "summary",
      message:
        "--shapes check requires summary so the Note and standalone session have a summary to check (e.g. --shapes summary,check).",
    },
  ],
  cases: CHECK_CASES,
  dryRun: {
    priority: 30,
    matchNote: (promptText) => CHECK_RE.test(promptText),
    async handleNote({ session, sessionId, mindId, zh, emitReply, helpers }) {
      if (!session.mcp) return;
      const found = await session.mcp.callTool("search", {
        query: zh
          ? "Northwind 营收 营业利润率 员工 鹿特丹"
          : "Northwind revenue operating margin staff Rotterdam",
        cited: true,
      });
      const passages = (found.passages as Record<string, unknown>[] | undefined) ?? [];
      const docIds = [...new Set(passages.map((p) => String(p.documentId ?? "")).filter(Boolean))];
      const allPassages = [...passages];
      for (const documentId of docIds) {
        const read = await session.mcp.callTool("read_passages", { documentId, cited: true });
        allPassages.push(...((read.passages as Record<string, unknown>[] | undefined) ?? []));
      }
      const handles = helpers.extractHandles(allPassages);
      const revCite = helpers.findHandle(handles, zh ? "4820 万美元" : "$48.2 million");
      const marginCite = helpers.findHandle(handles, "18.4%");
      const staffCite = helpers.findHandle(handles, "1,420");
      const solarCite = helpers.findHandle(handles, "22%");
      const onTimeCite = helpers.findHandle(handles, "96.7%");

      let checked = await session.mcp.callTool("check_mind_yourself", { mindId });
      // Under Antigravity's result bound the rules come first, in parts with no sentence (#4339).
      for (let parts = 0; parts < 8 && RULE_PART.test(String(checked.more ?? "")); parts++) {
        if (Array.isArray(checked.sentences) && checked.sentences.length > 0) break;
        checked = await session.mcp.callTool("check_mind_yourself", { mindId, task: checked.task });
      }
      if (Array.isArray(checked.passages) && checked.passages.length > 0) {
        await helpers.handlePreloadedCheck(session, sessionId, { ...checked, mindId }, emitReply);
        return;
      }
      let task = String(checked.task ?? "");
      let sentences = (checked.sentences as { n: number; text: string }[] | undefined) ?? [];
      let totalMarked = 0;
      type CountsShape = {
        supported: number;
        canBeCited?: number;
        needLook?: number;
        notChecked?: number;
      };
      let finalCounts: CountsShape | null = null;
      while (sentences.length > 0) {
        const results = sentences.map((s) => {
          const cites: string[] = [];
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
        totalMarked += Number(reported.marked ?? results.length);
        if (reported.counts && typeof reported.counts === "object") {
          finalCounts = reported.counts as CountsShape;
        }
        task = String(reported.task ?? "");
        sentences = (reported.sentences as { n: number; text: string }[] | undefined) ?? [];
      }
      const sup = finalCounts ? finalCounts.supported + (finalCounts.canBeCited ?? 0) : totalMarked;
      const need = finalCounts?.needLook ?? 0;
      const notChecked = finalCounts?.notChecked ?? 0;
      emitReply(
        zh
          ? `核对完成：${sup} 条支持，${need} 条需查看，${notChecked} 条未核对。`
          : `Check complete: ${sup} supported, ${need} needing a look, ${notChecked} not checked.`,
      );
    },
    matchStandalone: (promptText) => CHECK_RE.test(promptText),
    async handleStandalone({ session, sessionId, zh, helpers }) {
      readFileSync(join(session.cwd, "Northwind-Q3-2026-Results.md"), "utf8");
      const reply = zh
        ? "核对结果：3 条支持，0 条矛盾，0 条未支持。"
        : "Verification summary: 3 supported, 0 contradicted, 0 unsupported.";
      helpers.sendStandaloneReply(sessionId, reply);
    },
  },
};
