import { existsSync, readFileSync } from "node:fs";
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
    async handleNote({ session, sessionId, mindId, zh, isClaudeCli, emitReply, helpers }) {
      if (!session.mcp) return;
      const indexPath = join(session.cwd, "library", "INDEX.txt");
      const files: { file: string; lines: string[] }[] = [];
      if (existsSync(indexPath)) {
        const index = readFileSync(indexPath, "utf8");
        for (const [, raw] of index.matchAll(/^- ([^|\n]+?) \|/gm)) {
          const trimmed = (raw ?? "").trim();
          if (!trimmed) continue;
          const file = trimmed.startsWith("library/") ? trimmed : `library/${trimmed}`;
          const full = join(session.cwd, file);
          if (existsSync(full)) {
            files.push({
              file,
              lines: readFileSync(full, "utf8")
                .split("\n")
                .map((l) => l.trim())
                .filter((l) => l !== "" && !l.startsWith("#") && !l.startsWith("[")),
            });
          }
        }
      }
      const fileCite = (needle: string): { file: string; quote: string } | null => {
        for (const entry of files) {
          const hit = entry.lines.find((line) => line.includes(needle));
          if (hit) return { file: entry.file, quote: hit };
        }
        return null;
      };
      const revCite = fileCite(zh ? "4820 万美元" : "$48.2 million");
      const marginCite = fileCite("18.4%");
      const staffCite = fileCite("1,420");
      const solarCite = fileCite("22%");
      const onTimeCite = fileCite("96.7%");

      let checked = await session.mcp.callTool("check_mind_yourself", { mindId });
      // Under Antigravity's result bound the rules come first, in parts with no sentence (#4339).
      for (let parts = 0; parts < 8 && RULE_PART.test(String(checked.more ?? "")); parts++) {
        if (Array.isArray(checked.sentences) && checked.sentences.length > 0) break;
        checked = await session.mcp.callTool("check_mind_yourself", { mindId, task: checked.task });
      }
      if (String(checked.how ?? "").includes("check-rules.txt")) {
        helpers.reportFileAction(
          sessionId,
          "read",
          join(session.cwd, "check-rules.txt"),
          isClaudeCli,
        );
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
          const cites: { file: string; quote: string }[] = [];
          if ((s.text.includes("48.2") || s.text.includes("4820")) && revCite) cites.push(revCite);
          if (s.text.includes("18.4") && marginCite) cites.push(marginCite);
          if ((s.text.includes("1,420") || s.text.includes("1420")) && staffCite) {
            cites.push(staffCite);
          }
          if (s.text.includes("96.7") && onTimeCite) cites.push(onTimeCite);
          if (s.text.includes("22%") && solarCite) cites.push(solarCite);
          if (cites.length === 0 && staffCite) cites.push(staffCite);
          return {
            n: s.n,
            verdict: "supported",
            cites,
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
