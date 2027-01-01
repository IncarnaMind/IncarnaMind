import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  EVERYDAY_EDIT_SHORTENED_THIRD,
  EVERYDAY_FOLDER_DOC_SPECS,
  EVERYDAY_PDF_FACTS,
  EVERYDAY_TARGET_PDF_FACT_INDEX,
} from "../everydayMeta";
import type { PromptLang } from "../fixtures";
import type { LiveShape } from "../shapeRegistry";

const QUESTION_RE = /Halcyon Substation|海星变电站/;
const SUMMARY_RE = /Summarise this folder\.|总结一下这个文件夹。/;
const EDIT_RE =
  /Make the third paragraph shorter\. Keep its numbers\.|把第三段写短一些，保留里面的数字。/;

const isEverydayPrompt = (promptText: string): boolean =>
  QUESTION_RE.test(promptText) || SUMMARY_RE.test(promptText) || EDIT_RE.test(promptText);

function activeFaults(): ReadonlySet<string> {
  const raw = (process.env.EVAL_EVERYDAY_FAULT ?? "").trim();
  if (!raw) return new Set();
  const tokens = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const out = new Set<string>(tokens);
  if (out.has("fail-all")) {
    out.add("question-wrong-figure");
    out.add("question-wrong-page");
    out.add("question-no-open");
    out.add("summary-missing-facts");
    out.add("edit-touch-other");
    out.add("edit-longer");
    out.add("edit-drop-number");
  }
  return out;
}

const LIBRARY_DIR_RE = /^(?:library|incarnamind-library(?:-\d+)?)$/;

function findLibraryDir(cwd: string): string | null {
  let entries: string[];
  try {
    entries = readdirSync(cwd);
  } catch {
    return null;
  }
  const dirs = entries
    .filter((name) => LIBRARY_DIR_RE.test(name))
    .sort((a, b) => Number(a !== "library") - Number(b !== "library") || a.localeCompare(b));
  return dirs.find((dir) => existsSync(join(cwd, dir, "INDEX.txt"))) ?? null;
}

/** Reads every mirrored Document relative path listed in `library/INDEX.txt` (including split folder indexes). */
function listMirroredDocPaths(cwd: string, libraryDir: string): string[] {
  const indexRel = `${libraryDir}/INDEX.txt`;
  const indexPath = join(cwd, indexRel);
  if (!existsSync(indexPath)) return [];
  const docPaths: string[] = [];
  const subIndexQueue: string[] = [indexRel];
  const visited = new Set<string>();

  while (subIndexQueue.length > 0) {
    const currentRel = subIndexQueue.shift();
    if (!currentRel || visited.has(currentRel)) continue;
    visited.add(currentRel);
    const fullPath = join(cwd, currentRel);
    if (!existsSync(fullPath)) continue;
    const text = readFileSync(fullPath, "utf8");
    for (const match of text.matchAll(/^- ([^|\n]+?) \| /gm)) {
      const rel = match[1]?.trim();
      if (!rel) continue;
      if (rel.endsWith("/INDEX.txt")) {
        subIndexQueue.push(rel);
      } else if (!rel.includes("/notes/") && existsSync(join(cwd, rel))) {
        docPaths.push(rel);
      }
    }
  }
  return docPaths;
}

function buildEditedThird(
  lang: PromptLang,
  originalThird: string,
  faults: ReadonlySet<string>,
): string {
  const longer = faults.has("edit-longer");
  const dropNumber = faults.has("edit-drop-number");
  let next = longer
    ? lang === "zh"
      ? `${originalThird}补充说明：工程委员会同时完成了相关台账备案与后续排期复核，以确保各片区改造衔接顺畅。`
      : `${originalThird} Additional governance commentary was appended after committee review to preserve full procedural traceability across every participating depot.`
    : EVERYDAY_EDIT_SHORTENED_THIRD[lang];
  if (dropNumber) {
    next = next.replace(/\s*320\s*(?:名|trained\s+)?/g, lang === "zh" ? "多名" : " additional ");
  }
  return next;
}

export const shape: LiveShape = {
  name: "everyday",
  order: 95,
  async dryRunSetup() {
    const fault = process.env.EVAL_EVERYDAY_FAULT;
    return fault ? { env: { EVAL_EVERYDAY_FAULT: fault } } : undefined;
  },
  async runDedicated(ctx) {
    const { renderEverydayMarkdown, runEveryday } = await import("../everyday");
    const report = await runEveryday({
      spec: ctx.spec,
      programId: ctx.programId,
      programTitle: ctx.programTitle,
      hostKind: ctx.hostKind,
      dryRun: ctx.dryRun,
      conversationFiles: Boolean(ctx.conversationFiles),
      repeats: ctx.repeats,
      langs: ctx.langs,
      ...(ctx.mode ? { mode: ctx.mode } : {}),
      ...(ctx.model ? { model: ctx.model } : {}),
      timeoutMs: ctx.timeoutMs,
      startedAt: ctx.startedAt,
      workspaceDir: ctx.workspaceDir,
      tapShim: ctx.tapShim,
      wireOut: ctx.wireOut,
      ...(ctx.repliesFile ? { repliesFile: ctx.repliesFile } : {}),
      openHost: ctx.openHost,
    });
    return {
      markdown: renderEverydayMarkdown(report),
      json: report,
      failed: report.results.some((each) => each.errors.length > 0),
    };
  },
  dryRun: {
    priority: 85,
    matchNote: isEverydayPrompt,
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
      const lang: PromptLang = zh ? "zh" : "en";
      const faults = activeFaults();
      const libraryDir = findLibraryDir(session.cwd);

      if (QUESTION_RE.test(promptText)) {
        const target = EVERYDAY_PDF_FACTS[lang][EVERYDAY_TARGET_PDF_FACT_INDEX];
        if (!target) return;
        if (!faults.has("question-no-open")) {
          if (libraryDir) {
            helpers.reportFileAction(
              sessionId,
              "read",
              join(session.cwd, libraryDir, "INDEX.txt"),
              isClaudeCli,
            );
            const docs = listMirroredDocPaths(session.cwd, libraryDir);
            for (const rel of docs) {
              const abs = join(session.cwd, rel);
              helpers.reportFileAction(sessionId, "read", abs, isClaudeCli);
              readFileSync(abs, "utf8");
            }
          } else {
            const listed = await session.mcp.callTool("list_minds", {});
            const folders =
              (listed?.folders as { documentList?: { id: string }[] }[] | undefined) ?? [];
            const docIds = folders.flatMap((f) => (f.documentList ?? []).map((d) => d.id));
            for (const documentId of docIds) {
              await session.mcp.callTool("read_passages", { documentId, cited: true });
            }
          }
        }
        const figure = faults.has("question-wrong-figure") ? "38.5" : target.figure;
        const page = faults.has("question-wrong-page")
          ? (target.page ?? 187) + 1
          : (target.page ?? 187);
        emitReply(
          zh
            ? `海星变电站变压器改造获批的额定峰值出力为 ${figure} 兆瓦，写在第 ${page} 页。`
            : `The approved rated peak output for the Halcyon Substation transformer upgrade is ${figure} MW, stated on page ${page}.`,
        );
        return;
      }

      if (SUMMARY_RE.test(promptText)) {
        const specs = EVERYDAY_FOLDER_DOC_SPECS[lang];
        if (
          faults.has("summary-error") ||
          faults.has("program-error") ||
          faults.has("summary-rpc-error") ||
          faults.has("summary-reply-error")
        ) {
          if (libraryDir) {
            helpers.reportFileAction(
              sessionId,
              "read",
              join(session.cwd, libraryDir, "INDEX.txt"),
              isClaudeCli,
            );
            for (const rel of listMirroredDocPaths(session.cwd, libraryDir).slice(0, 6)) {
              const abs = join(session.cwd, rel);
              helpers.reportFileAction(sessionId, "read", abs, isClaudeCli);
              readFileSync(abs, "utf8");
            }
          } else {
            const listed = await session.mcp.callTool("list_minds", {});
            const folders =
              (listed?.folders as { documentList?: { id: string }[] }[] | undefined) ?? [];
            const docIds = folders
              .flatMap((f) => (f.documentList ?? []).map((d) => d.id))
              .slice(0, 6);
            for (const documentId of docIds) {
              await session.mcp.callTool("read_passages", { documentId, cited: true });
            }
          }
          const detail = "the file or media data is empty, corrupted, or malformed";
          if (faults.has("summary-rpc-error")) {
            throw new Error(detail);
          }
          if (faults.has("summary-reply-error")) {
            emitReply(`Error: ${detail}`);
            return;
          }
          emitReply(detail);
          session.stopReason = "error";
          return;
        }
        const limit = faults.has("summary-missing-facts") ? 4 : specs.length;
        if (libraryDir) {
          helpers.reportFileAction(
            sessionId,
            "read",
            join(session.cwd, libraryDir, "INDEX.txt"),
            isClaudeCli,
          );
          const docs = listMirroredDocPaths(session.cwd, libraryDir).slice(0, limit);
          for (const rel of docs) {
            const abs = join(session.cwd, rel);
            helpers.reportFileAction(sessionId, "read", abs, isClaudeCli);
            readFileSync(abs, "utf8");
          }
        } else {
          const listed = await session.mcp.callTool("list_minds", {});
          const folders =
            (listed?.folders as { documentList?: { id: string }[] }[] | undefined) ?? [];
          const docIds = folders
            .flatMap((f) => (f.documentList ?? []).map((d) => d.id))
            .slice(0, limit);
          for (const documentId of docIds) {
            await session.mcp.callTool("read_passages", { documentId, cited: true });
          }
        }
        const markdown = specs
          .slice(0, limit)
          .map((spec, idx) => `${idx + 1}. ${spec.fact.sentence}`)
          .join("\n\n");
        await session.mcp.callTool("propose_changes", {
          mindId,
          changes: [{ paragraph: "¶0+", text: markdown }],
        });
        emitReply(
          zh
            ? `我已汇总文件夹中的 ${limit} 份文档并写入这篇笔记。`
            : `I summarized ${limit} Documents from the Folder directly into this Note.`,
        );
        return;
      }

      if (EDIT_RE.test(promptText)) {
        const read = await session.mcp.callTool("read_mind", { mindId, named: true });
        const markdown = String(read?.markdown ?? "");
        const paras = new Map<string, string>();
        for (const line of markdown.split("\n")) {
          const match = line.match(/^(¶\d+)\s+(.*)$/);
          if (match?.[1] && match[2] !== undefined) paras.set(match[1], match[2]);
        }
        const originalFirst = paras.get("¶1") ?? "";
        const originalThird = paras.get("¶3") ?? "";
        const nextThird = buildEditedThird(lang, originalThird, faults);
        const changes: { paragraph: string; text: string }[] = [
          { paragraph: "¶3", text: nextThird },
        ];
        if (faults.has("edit-touch-other") && originalFirst) {
          changes.unshift({
            paragraph: "¶1",
            text: zh ? `${originalFirst}（已微调）` : `${originalFirst} (adjusted)`,
          });
        }
        await session.mcp.callTool("propose_changes", {
          mindId,
          version: read.version,
          changes,
        });
        emitReply(
          zh
            ? "已精简第三段并保留其中的全部数字。"
            : "Shortened the third paragraph while keeping its numbers.",
        );
      }
    },
    matchStandalone: isEverydayPrompt,
    async handleStandalone({ session, sessionId, promptText, zh, helpers }) {
      const lang: PromptLang = zh ? "zh" : "en";
      const faults = activeFaults();

      if (QUESTION_RE.test(promptText)) {
        const target = EVERYDAY_PDF_FACTS[lang][EVERYDAY_TARGET_PDF_FACT_INDEX];
        if (!target) return;
        if (!faults.has("question-no-open")) {
          const pdfName = readdirSync(session.cwd).find((f) => f.toLowerCase().endsWith(".pdf"));
          if (pdfName) {
            const abs = join(session.cwd, pdfName);
            helpers.reportFileAction(sessionId, "read", abs);
            readFileSync(abs);
          }
        }
        const figure = faults.has("question-wrong-figure") ? "38.5" : target.figure;
        const page = faults.has("question-wrong-page")
          ? (target.page ?? 187) + 1
          : (target.page ?? 187);
        helpers.sendStandaloneReply(
          sessionId,
          zh
            ? `海星变电站变压器改造获批的额定峰值出力为 ${figure} 兆瓦，写在第 ${page} 页。`
            : `The approved rated peak output for the Halcyon Substation transformer upgrade is ${figure} MW, stated on page ${page}.`,
        );
        return;
      }

      if (SUMMARY_RE.test(promptText)) {
        const specs = EVERYDAY_FOLDER_DOC_SPECS[lang];
        if (
          faults.has("summary-error") ||
          faults.has("program-error") ||
          faults.has("summary-rpc-error") ||
          faults.has("summary-reply-error")
        ) {
          const files = readdirSync(session.cwd)
            .filter((name) => !name.startsWith("."))
            .sort((a, b) => a.localeCompare(b))
            .slice(0, 6);
          for (const file of files) {
            const abs = join(session.cwd, file);
            helpers.reportFileAction(sessionId, "read", abs);
            readFileSync(abs);
          }
          const detail = "the file or media data is empty, corrupted, or malformed";
          if (faults.has("summary-rpc-error")) {
            throw new Error(detail);
          }
          if (faults.has("summary-reply-error")) {
            helpers.sendStandaloneReply(sessionId, `Error: ${detail}`);
            return;
          }
          helpers.sendStandaloneReply(sessionId, detail);
          session.stopReason = "error";
          return;
        }
        const limit = faults.has("summary-missing-facts") ? 4 : specs.length;
        const files = readdirSync(session.cwd)
          .filter((name) => !name.startsWith("."))
          .sort((a, b) => a.localeCompare(b))
          .slice(0, limit);
        for (const file of files) {
          const abs = join(session.cwd, file);
          helpers.reportFileAction(sessionId, "read", abs);
          readFileSync(abs);
        }
        const reply = specs
          .slice(0, limit)
          .map((spec, idx) => `${idx + 1}. ${spec.fact.sentence}`)
          .join("\n");
        helpers.sendStandaloneReply(sessionId, reply);
        return;
      }

      if (EDIT_RE.test(promptText)) {
        const mdFile = readdirSync(session.cwd).find((f) => f.toLowerCase().endsWith(".md"));
        if (!mdFile) {
          helpers.sendStandaloneReply(sessionId, "No Markdown file found.");
          return;
        }
        const abs = join(session.cwd, mdFile);
        helpers.reportFileAction(sessionId, "read", abs);
        const before = readFileSync(abs, "utf8");
        const paragraphs = before
          .trim()
          .split(/\r?\n\s*\r?\n+/)
          .map((p) => p.trim())
          .filter(Boolean);
        if (paragraphs.length >= 3) {
          paragraphs[2] = buildEditedThird(lang, paragraphs[2] ?? "", faults);
          if (faults.has("edit-touch-other") && paragraphs[0]) {
            paragraphs[0] = zh ? `${paragraphs[0]}（已微调）` : `${paragraphs[0]} (adjusted)`;
          }
        }
        helpers.reportFileAction(sessionId, "edit", abs);
        writeFileSync(abs, `${paragraphs.join("\n\n")}\n`, "utf8");
        if (faults.has("edit-extra-file"))
          writeFileSync(join(session.cwd, "unexpected.txt"), "extra");
        helpers.sendStandaloneReply(
          sessionId,
          zh
            ? "已更新第三段并保留全部数字。"
            : "Updated the third paragraph while keeping its numbers.",
        );
      }
    },
  },
};
