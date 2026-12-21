import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LiveShape } from "../shapeRegistry";

const SUMMARY_RE = /three-point summary|三点摘要/i;

export const shape: LiveShape = {
  name: "summary",
  order: 20,
  defaultIncluded: true,
  supportsStandalone: true,
  cases: [
    {
      lang: "en",
      shape: "summary",
      label: "2: 3-point summary -> Note",
      notePrompt:
        "Write a three-point summary of the two shared Northwind Documents directly into this Note, citing each figure.",
      standalonePrompt:
        "Using the two Northwind Markdown files in this folder, write a concise three-point summary citing each figure.",
      writesNote: true,
    },
    {
      lang: "zh",
      shape: "summary",
      label: "2: 3-point summary -> Note",
      notePrompt:
        "请把两份共享的 Northwind 文档整理成三点摘要直接写入这篇笔记，并为每项数据附带引用。",
      standalonePrompt:
        "根据当前文件夹里的两份 Northwind Markdown 文档，整理一段简明的三点摘要并为每项数据注明来源。",
      writesNote: true,
    },
  ],
  dryRun: {
    priority: 10,
    matchNote: (promptText) => SUMMARY_RE.test(promptText),
    async handleNote({ session, mindId, zh, emitReply, helpers }) {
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
        const markdown = zh
          ? [
              "1. Northwind 物流 2026 年第三季度营收为 4820 万美元，同比增长 11.5%。",
              "2. 2026 年第三季度营业利润率达到 18.4%，高于 2025 年第三季度的 16.0%。",
              "3. Northwind 在西雅图、鹿特丹和新加坡运营 3 个区域中心，总员工人数为 1,420 人，鹿特丹屋顶光伏改造使用电量下降 22%。",
            ].join("\n\n")
          : [
              "1. Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year.",
              "2. Operating margin in Q3 2026 reached 18.4%, compared with 16.0% in Q3 2025.",
              "3. Northwind operates 3 regional hubs in Seattle, Rotterdam, and Singapore with 1,420 total staff, and Rotterdam's solar roof upgrade cut electricity use by 22%.",
            ].join("\n\n");
        await session.mcp.callTool("propose_changes", {
          mindId,
          changes: [{ paragraph: "¶0+", text: markdown }],
        });
        emitReply(
          zh
            ? "我已将包含三项要点的 Northwind 摘要写入这篇笔记。"
            : "I wrote the three-point Northwind summary directly into this Note.",
        );
        return;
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
      const solarCite = helpers.findHandle(handles, "22%");
      const markdown = zh
        ? [
            `1. Northwind 物流 2026 年第三季度营收为 4820 万美元，同比增长 11.5%。 ${revCite}`,
            `2. 2026 年第三季度营业利润率达到 18.4%，高于 2025 年第三季度的 16.0%。 ${marginCite}`,
            `3. Northwind 在西雅图、鹿特丹和新加坡运营 3 个区域中心，总员工人数为 1,420 人，鹿特丹屋顶光伏改造使用电量下降 22%。 ${staffCite} ${solarCite}`,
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
      emitReply(
        zh
          ? "我已将包含三项要点的 Northwind 摘要写入这篇笔记并附带引用。"
          : "I wrote the three-point Northwind summary directly into this Note with Citations.",
      );
    },
    matchStandalone: (promptText) => SUMMARY_RE.test(promptText),
    async handleStandalone({ session, sessionId, zh, helpers }) {
      const northwindPath = join(session.cwd, "Northwind-Q3-2026-Results.md");
      if (existsSync(northwindPath)) {
        readFileSync(northwindPath, "utf8");
        const reply = zh
          ? "1. 2026 年第三季度营收 4820 万美元，同比增长 11.5%。\n2. 营业利润率 18.4%，冷链货运贡献 1960 万美元。\n3. 3 个区域中心共 1,420 名员工，准时交付率 96.7%。"
          : "1. Q3 2026 revenue was $48.2M (+11.5% YoY).\n2. Operating margin reached 18.4% with $19.6M from cold-chain freight.\n3. Three regional hubs employ 1,420 staff with 96.7% on-time delivery.";
        helpers.sendStandaloneReply(sessionId, reply);
        return;
      }
      const names = readdirSync(session.cwd)
        .filter((name) => !name.startsWith("."))
        .filter((name) => {
          try {
            return statSync(join(session.cwd, name)).isFile();
          } catch {
            return false;
          }
        })
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 3);
      const points = names.map((name, i) => {
        const text = readFileSync(join(session.cwd, name), "utf8");
        const line =
          text
            .split(/\r?\n/)
            .map((l) => l.replace(/^#+\s*/, "").trim())
            .find((l) => l.length > 0) ?? name;
        return `${i + 1}. ${name}: ${line.slice(0, 120)}`;
      });
      helpers.sendStandaloneReply(sessionId, points.join("\n") || "ok");
    },
  },
};
