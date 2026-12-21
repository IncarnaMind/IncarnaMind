import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LiveShape } from "../shapeRegistry";

const UPDATE_CITATION_RE =
  /The Document cited by this sentence in my note changed\.|我笔记里这句话引用的文档已更新。/;

export const shape: LiveShape = {
  name: "update-citation",
  order: 80,
  async dryRunSetup({ spec }) {
    if (spec.id !== "claude-code") return undefined;
    return {
      driver: "own-ai-check-driver",
      scenarioDirName: "driver-scenario",
    };
  },
  async runDedicated(ctx) {
    const { renderUpdateCitationMarkdown, runUpdateCitation } = await import("../updateCitation");
    const runDataDir = join(ctx.workspaceDir, "data-update-citation");
    const runAppHome = join(ctx.workspaceDir, "app-home-update-citation");
    const host = await ctx.openHost({ dataDir: runDataDir, appHome: runAppHome });
    try {
      const report = await runUpdateCitation({
        host,
        programId: ctx.programId,
        programTitle: ctx.programTitle,
        hostKind: ctx.hostKind,
        dryRun: ctx.dryRun,
        workspaceDir: ctx.workspaceDir,
        ...(ctx.programId === "custom-acp" ? { customAcpCommand: ctx.tapShim } : {}),
        ...(ctx.mode && { mode: ctx.mode }),
        ...(ctx.model && { model: ctx.model }),
        timeoutMs: ctx.timeoutMs,
        ...(ctx.conversationFiles && { conversationFiles: true }),
      });
      return {
        markdown: renderUpdateCitationMarkdown(report),
        json: report,
        failed: report.cases.some((each) => each.errors.length > 0),
      };
    } finally {
      await host.close().catch(() => {});
    }
  },
  dryRun: {
    priority: 90,
    matchNote: (promptText) => UPDATE_CITATION_RE.test(promptText),
    async handleNote({ session, mindId, promptText, emitReply, helpers }) {
      if (!session.mcp || !mindId) return;
      const zh = /我笔记里这句话引用的文档已更新。/.test(promptText);
      const docMatch = promptText.match(/new version of [“"]([^”"]+)[”"]|新版《([^》]+)》/);
      const docName = (docMatch?.[1] ?? docMatch?.[2] ?? "").trim();
      const filesMatch = promptText.match(
        /[(（]((?:incarnamind-)?library\/.+?)[)）](?:, rewrite only|，只用)/,
      );
      const fileRel = filesMatch?.[1]?.trim() ?? null;
      const quoteMatch = promptText.match(
        /(?:The new version says:|新版本写的是：)\s*[“"]([^”"]+)[”"]/,
      );
      const afterPrompt = promptText.split(
        /The Document cited by this sentence in my note changed\.[^\n]*\n+|我笔记里这句话引用的文档已更新。[^\n]*\n+/,
      )[1];
      const firstBlock = (afterPrompt ?? "").split(fileRel ? /\n/ : /\n\n/)[0]?.trim() ?? "";
      const oldSentence = firstBlock.replace(/^[“"]|[”"]$/g, "").trim();
      let newQuote = quoteMatch?.[1]?.trim() ?? null;
      if (!newQuote && fileRel) {
        const full = join(session.cwd, fileRel);
        if (existsSync(full)) {
          const words = new Set(oldSentence.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
          let best: { line: string; score: number } | null = null;
          for (const raw of readFileSync(full, "utf8").split("\n")) {
            const line = raw.trim();
            if (!line || line.startsWith("#") || line.startsWith("[")) continue;
            const score = (line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) =>
              words.has(w),
            ).length;
            if (!best || score > best.score) best = { line, score };
          }
          if (best && best.score > 0) newQuote = best.line;
        }
      }

      const read = await session.mcp.callTool("read_mind", { mindId, named: true });
      const markdown = String(read?.markdown ?? "");
      const stripCites = (s: string) =>
        s
          .replace(/\[(?:cite|kept|note|figure):[^\]]*\]/g, "")
          .replace(/\[:[^\]]+\]/g, "")
          .replace(/\s+/g, " ")
          .trim();
      const norm = (s: string) => stripCites(s).replace(/\s+([.,;!?。！？，；])/g, "$1");
      const wantedNorm = norm(oldSentence);

      let matchedPara: string | null = null;
      let matchedBody = "";
      const parsedLines: { para: string; body: string; bodyNorm: string }[] = [];
      for (const line of markdown.split("\n")) {
        const m = line.match(/^(¶\d+)\s+(.*)$/);
        if (!m?.[1] || m[2] === undefined) continue;
        parsedLines.push({ para: m[1], body: m[2], bodyNorm: norm(m[2]) });
      }
      const exactHit = wantedNorm
        ? parsedLines.find((entry) => entry.bodyNorm.includes(wantedNorm))
        : null;
      const prefixHit =
        !exactHit && wantedNorm.length >= 16
          ? parsedLines.find((entry) => entry.bodyNorm.includes(wantedNorm.slice(0, 24)))
          : null;
      const hit = exactHit ?? prefixHit;
      if (hit) {
        matchedPara = hit.para;
        matchedBody = hit.body;
      }
      if (!matchedPara) {
        emitReply("Could not locate sentence to update.");
        return;
      }

      const handle = "";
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
      const oldEnd = oldSentence.match(/([.!?。！？])$/)?.[1];
      const sentencePattern = oldEnd
        ? `${oldSentence.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${citeSeq}${oldEnd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${citeSeq}`
        : `${oldSentence.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${citeSeq}`;
      const sentenceWithCites = new RegExp(sentencePattern);
      let updatedBody: string;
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
        updatedBody =
          dryMode !== "whole-sentence" && sentenceWithCites.test(matchedBody)
            ? matchedBody.replace(sentenceWithCites, () => replacement)
            : replacement;
        if (dryMode === "neighbor-rewrite") {
          updatedBody = updatedBody.includes("England and Wales")
            ? updatedBody.replace("England and Wales", "Scotland")
            : `Altered neighbour. ${updatedBody}`;
        }
      }

      try {
        if (dryMode === "delete-sentence") {
          await session.mcp.callTool("propose_changes", {
            mindId,
            version: read.version,
            changes: [{ paragraph: matchedPara, remove: true }],
          });
        } else if (dryMode === "other-note") {
          await session.mcp.callTool("propose_changes", {
            mindId: "other-note-outside-update-citation",
            version: read.version,
            changes: [{ paragraph: "¶1", text: "Hijacked other Note." }],
          });
        } else if (dryMode === "drop-new-cite") {
          const noCiteText = newQuote
            ? oldSentence.endsWith(".") && !/[.!?。！？]$/.test(newQuote)
              ? `${newQuote}.`
              : newQuote
            : "Rewritten without citation.";
          const bodyWithoutNewCite = sentenceWithCites.test(matchedBody)
            ? matchedBody.replace(sentenceWithCites, () => noCiteText)
            : noCiteText;
          await session.mcp.callTool("propose_changes", {
            mindId,
            version: read.version,
            changes: [{ paragraph: matchedPara, text: bodyWithoutNewCite }],
          });
        } else {
          // A sentence the app cut at an abbreviation is rewritten whole, naming what it replaces (#4637).
          const named = dryMode === "whole-sentence" ? { replaces: matchedBody } : {};
          await session.mcp.callTool("propose_changes", {
            mindId,
            version: read.version,
            changes: [{ paragraph: matchedPara, text: updatedBody, ...named }],
          });
        }
        emitReply(zh ? "已更新这句话。" : "Updated the sentence.");
      } catch (err) {
        emitReply(String(err instanceof Error ? err.message : err));
      }
    },
  },
};
