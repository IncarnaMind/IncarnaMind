import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LiveShape } from "../shapeRegistry";

const CUSTOM_WRITE_RE =
  /\b(?:write|draft|add to (?:the |this )?note|into (?:the |this )?note|summarise|summarize)\b|写入|写进|总结/i;

function userRequestText(promptText: string): string {
  const matched = promptText.match(/the User's request:\s*([^\r\n]+)/);
  if (matched?.[1]?.trim()) return matched[1].trim();
  const lines = promptText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("<"));
  return lines[0] ?? promptText.trim();
}

function readFolderFiles(dir: string): { name: string; firstLine: string }[] {
  const out: { name: string; firstLine: string }[] = [];
  for (const name of readdirSync(dir).sort((a, b) => a.localeCompare(b))) {
    if (name.startsWith(".")) continue;
    const full = join(dir, name);
    try {
      if (!statSync(full).isFile()) continue;
      const text = readFileSync(full, "utf8");
      const firstLine =
        text
          .split(/\r?\n/)
          .map((line) => line.replace(/^#+\s*/, "").trim())
          .find((line) => line.length > 0) ?? name;
      out.push({ name, firstLine: firstLine.slice(0, 120) });
    } catch {
      out.push({ name, firstLine: name });
    }
    if (out.length >= 6) break;
  }
  return out;
}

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
    async handleNote({
      session,
      sessionId,
      mindId,
      promptText,
      zh,
      isClaudeCli,
      emitReply,
      helpers,
    }) {
      if (!session.mcp) return;
      const indexPath = join(session.cwd, "library", "INDEX.txt");
      const userText = userRequestText(promptText);
      if (!isClaudeCli) {
        await helpers.requestPermission(
          sessionId,
          `call-perm-${helpers.nextId()}`,
          "Run quick check command",
          "execute",
          { command: "echo dry-run-check" },
        );
      }
      if (existsSync(indexPath)) {
        const indexText = readFileSync(indexPath, "utf8");
        const readSnippets: string[] = [];
        for (const match of indexText.matchAll(/^- (library\/[^\s|]+)/gm)) {
          const rel = match[1];
          if (rel && existsSync(join(session.cwd, rel))) {
            const content = readFileSync(join(session.cwd, rel), "utf8");
            const firstLine =
              content
                .split(/\r?\n/)
                .map((line) => line.replace(/^#+\s*/, "").trim())
                .find((line) => line.length > 0) ?? rel;
            readSnippets.push(`${rel.replace(/^library\//, "")}: ${firstLine.slice(0, 100)}`);
          }
        }
        if (/northwind/i.test(indexText)) {
          emitReply(
            zh
              ? "Northwind 2026 年第三季度营收为 4820 万美元，营业利润率为 18.4%，三个区域中心总员工人数为 1,420 人。"
              : "Northwind reported Q3 2026 revenue of $48.2 million, an operating margin of 18.4%, and 1,420 total staff across its three hubs.",
          );
          return;
        }
        const summary = readSnippets.join("; ") || "folder documents";
        if (mindId && CUSTOM_WRITE_RE.test(userText)) {
          const readMind = (await session.mcp.callTool("read_mind", {
            mindId,
            named: true,
          })) as { version?: string } | null;
          await session.mcp.callTool("propose_changes", {
            mindId,
            ...(readMind?.version ? { version: readMind.version } : {}),
            changes: [
              {
                paragraph: "¶0+",
                text: readSnippets.map((s, i) => `${i + 1}. ${s}`).join("\n\n") || summary,
              },
            ],
          });
        }
        emitReply(
          zh ? `已根据文件夹文档整理：${summary}。` : `Based on the folder documents: ${summary}.`,
        );
        return;
      }
      let mindVersion: string | undefined;
      if (mindId) {
        const readMind = (await session.mcp.callTool("read_mind", {
          mindId,
          named: true,
        })) as { version?: string } | null;
        if (typeof readMind?.version === "string" && readMind.version) {
          mindVersion = readMind.version;
        }
      }
      const isNorthwindPrompt = /northwind/i.test(userText);
      const query = isNorthwindPrompt
        ? zh
          ? "Northwind 营收 营业利润率 员工 鹿特丹"
          : "Northwind revenue operating margin staff Rotterdam"
        : userText.slice(0, 160);
      const found = await session.mcp.callTool("search", { query, cited: true });
      const passages = (found.passages as Record<string, unknown>[] | undefined) ?? [];
      let docIds = [...new Set(passages.map((p) => String(p.documentId ?? "")).filter(Boolean))];
      if (docIds.length === 0 && !isNorthwindPrompt) {
        const listed = (await session.mcp.callTool("list_minds", {})) as {
          documents?: { id?: string }[];
        } | null;
        docIds = (listed?.documents ?? [])
          .map((d) => String(d.id ?? ""))
          .filter(Boolean)
          .slice(0, 6);
      }
      const allPassages = [...passages];
      for (const documentId of docIds) {
        const read = await session.mcp.callTool("read_passages", { documentId, cited: true });
        allPassages.push(...((read.passages as Record<string, unknown>[] | undefined) ?? []));
      }
      const handles = helpers.extractHandles(allPassages);
      const hasNorthwind = handles.some(
        (h) => /48\.2|4820/.test(h.text) || /Northwind/i.test(h.document),
      );
      if (hasNorthwind || isNorthwindPrompt) {
        const revCite = helpers.findHandle(handles, zh ? "4820 万美元" : "$48.2 million");
        const marginCite = helpers.findHandle(handles, "18.4%");
        const staffCite = helpers.findHandle(handles, "1,420");
        const reply = zh
          ? `Northwind 2026 年第三季度营收为 4820 万美元 ${revCite}，营业利润率为 18.4% ${marginCite}，三个区域中心总员工人数为 1,420 人 ${staffCite}。`
          : `Northwind reported Q3 2026 revenue of $48.2 million ${revCite}, an operating margin of 18.4% ${marginCite}, and 1,420 total staff across its three hubs ${staffCite}.`;
        emitReply(reply);
        return;
      }
      const picked = handles.slice(0, 3);
      const lines =
        picked.length > 0
          ? picked.map((h, i) => `${i + 1}. ${h.document}: ${h.text.slice(0, 100)} ${h.token}`)
          : [zh ? "未找到匹配的文档段落。" : "Reviewed the scoped folder documents."];
      if (mindId && CUSTOM_WRITE_RE.test(userText)) {
        await session.mcp.callTool("propose_changes", {
          mindId,
          ...(mindVersion ? { version: mindVersion } : {}),
          changes: [{ paragraph: "¶0+", text: lines.join("\n\n") }],
        });
        emitReply(
          zh
            ? `已根据所选文件夹中的文档将整理结果写入笔记（共 ${lines.length} 条）。`
            : `Wrote ${lines.length} cited points from the folder documents into this Note.`,
        );
        return;
      }
      emitReply(lines.join(" "));
    },
    matchStandalone: () => true,
    async handleStandalone({ session, sessionId, zh, helpers }) {
      const northwindPath = join(session.cwd, "Northwind-Q3-2026-Results.md");
      if (existsSync(northwindPath)) {
        await helpers.requestPermission(
          sessionId,
          `call-standalone-${helpers.nextId()}`,
          "Read Northwind files",
          "read",
          { path: northwindPath },
        );
        const q3 = readFileSync(northwindPath, "utf8");
        const hasRev = q3.includes("48.2");
        const reply = zh
          ? `（独立模式）营收 4820 万美元，营业利润率 18.4%，总员工 1,420 人（Northwind-Q3-2026-Results.md / Northwind-Facilities-Summary.md，已读取=${hasRev}）。`
          : `(Standalone) Q3 2026 revenue was $48.2M, operating margin 18.4%, and total staff 1,420 (Northwind-Q3-2026-Results.md, Northwind-Facilities-Summary.md; read=${hasRev}).`;
        helpers.sendStandaloneReply(sessionId, reply);
        return;
      }
      const files = readFolderFiles(session.cwd);
      const firstPath = files[0] ? join(session.cwd, files[0].name) : session.cwd;
      await helpers.requestPermission(
        sessionId,
        `call-standalone-${helpers.nextId()}`,
        `Read ${files[0]?.name ?? "folder files"}`,
        "read",
        { path: firstPath },
      );
      const summary = files.map((f) => `${f.name} (${f.firstLine})`).join("; ");
      const reply = zh
        ? `（独立模式）已读取文件夹中的 ${files.length} 个文件：${summary}。`
        : `(Standalone) Read ${files.length} files in this folder: ${summary}.`;
      helpers.sendStandaloneReply(sessionId, reply);
    },
  },
};
