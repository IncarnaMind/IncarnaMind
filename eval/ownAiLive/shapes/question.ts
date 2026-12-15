import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LiveShape } from "../shapeRegistry";

export const shape: LiveShape = {
  name: "question",
  order: 10,
  defaultIncluded: true,
  supportsStandalone: true,
  cases: [
    {
      lang: "en",
      shape: "question",
      label: "1: Question + Citations",
      notePrompt:
        "What were Northwind's Q3 2026 revenue, operating margin, and total staff across its three hubs? Answer briefly with Citations.",
      standalonePrompt:
        "Using the two Northwind Markdown files in this folder, what were Northwind's Q3 2026 revenue, operating margin, and total staff across its three hubs? Answer briefly and cite the filenames.",
    },
    {
      lang: "zh",
      shape: "question",
      label: "1: Question + Citations",
      notePrompt:
        "Northwind 2026 年第三季度的营收、营业利润率以及三个中心的总员工人数分别是多少？请简明回答并附带引用。",
      standalonePrompt:
        "根据当前文件夹里的两份 Northwind Markdown 文档，Northwind 2026 年第三季度的营收、营业利润率以及三个中心的总员工人数分别是多少？请简明回答并注明文件名。",
    },
  ],
  dryRun: {
    priority: 0,
    matchNote: () => true,
    async handleNote({ session, sessionId, mindId, zh, isClaudeCli, emitReply, helpers }) {
      if (!session.mcp) return;
      const indexPath = join(session.cwd, "library", "INDEX.txt");
      if (existsSync(indexPath)) {
        const indexText = readFileSync(indexPath, "utf8");
        for (const match of indexText.matchAll(/^- (library\/[^\s|]+)/gm)) {
          const rel = match[1];
          if (rel && existsSync(join(session.cwd, rel))) {
            readFileSync(join(session.cwd, rel), "utf8");
          }
        }
        emitReply(
          zh
            ? "Northwind 2026 年第三季度营收为 4820 万美元，营业利润率为 18.4%，三个区域中心总员工人数为 1,420 人。"
            : "Northwind reported Q3 2026 revenue of $48.2 million, an operating margin of 18.4%, and 1,420 total staff across its three hubs.",
        );
        return;
      }
      if (!isClaudeCli) {
        await helpers.requestPermission(
          sessionId,
          `call-perm-${helpers.nextId()}`,
          "Run quick check command",
          "execute",
          { command: "echo dry-run-check" },
        );
      }
      if (mindId) {
        await session.mcp.callTool("read_mind", { mindId });
      }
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
      const reply = zh
        ? `Northwind 2026 年第三季度营收为 4820 万美元 ${revCite}，营业利润率为 18.4% ${marginCite}，三个区域中心总员工人数为 1,420 人 ${staffCite}。`
        : `Northwind reported Q3 2026 revenue of $48.2 million ${revCite}, an operating margin of 18.4% ${marginCite}, and 1,420 total staff across its three hubs ${staffCite}.`;
      emitReply(reply);
    },
    matchStandalone: () => true,
    async handleStandalone({ session, sessionId, zh, helpers }) {
      await helpers.requestPermission(
        sessionId,
        `call-standalone-${helpers.nextId()}`,
        "Read Northwind files",
        "read",
        { path: join(session.cwd, "Northwind-Q3-2026-Results.md") },
      );
      const q3 = readFileSync(join(session.cwd, "Northwind-Q3-2026-Results.md"), "utf8");
      const hasRev = q3.includes("48.2");
      const reply = zh
        ? `（独立模式）营收 4820 万美元，营业利润率 18.4%，总员工 1,420 人（Northwind-Q3-2026-Results.md / Northwind-Facilities-Summary.md，已读取=${hasRev}）。`
        : `(Standalone) Q3 2026 revenue was $48.2M, operating margin 18.4%, and total staff 1,420 (Northwind-Q3-2026-Results.md, Northwind-Facilities-Summary.md; read=${hasRev}).`;
      helpers.sendStandaloneReply(sessionId, reply);
    },
  },
};
