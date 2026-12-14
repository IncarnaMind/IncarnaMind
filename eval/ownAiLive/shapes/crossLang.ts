import { join } from "node:path";
import { findCrossLangQuestion } from "../crossLangFixtures";
import type { LiveShape } from "../shapeRegistry";

export const shape: LiveShape = {
  name: "cross-lang",
  order: 90,
  async runDedicated(ctx) {
    const { renderCrossLangMarkdown, runCrossLang } = await import("../crossLang");
    const docCounts =
      ctx.docCounts && ctx.docCounts.length > 0
        ? [...ctx.docCounts]
        : ctx.dryRun
          ? [200]
          : [2000, 10_000];
    const questionsPerDirection = ctx.questions ?? (ctx.dryRun ? 2 : 10);
    const report = await runCrossLang({
      async openHost(docCount) {
        const runDataDir = join(ctx.workspaceDir, `data-cross-lang-${docCount}`);
        const host = await ctx.openHost({
          dataDir: runDataDir,
          appHome: join(ctx.workspaceDir, `app-home-cross-lang-${docCount}`),
        });
        return { host, runDataDir };
      },
      workspaceDir: ctx.workspaceDir,
      programId: ctx.programId,
      programTitle: ctx.programTitle,
      hostKind: ctx.hostKind,
      dryRun: ctx.dryRun,
      wireOut: ctx.wireOut,
      docCounts,
      questionsPerDirection,
      langs: ctx.langs,
      ...(ctx.programId === "custom-acp" ? { customAcpCommand: ctx.tapShim } : {}),
      ...(ctx.mode ? { mode: ctx.mode } : {}),
      ...(ctx.model ? { model: ctx.model } : {}),
      timeoutMs: ctx.timeoutMs,
    });
    return {
      markdown: renderCrossLangMarkdown(report),
      json: report,
      failed: report.results.some((each) => each.errors.length > 0),
    };
  },
  dryRun: {
    priority: 95,
    matchNote: (promptText) => findCrossLangQuestion(promptText) !== null,
    async handleNote({ session, promptText, emitReply, helpers }) {
      if (!session.mcp) return;
      const question = findCrossLangQuestion(promptText);
      if (!question) return;

      await session.mcp.callTool("search", {
        query: question.questionLangSearch,
        cited: true,
      });

      // Question 1 per direction is a scripted miss (no second-language search); questions 2+ are
      // scripted hits that search in the needle Document's language and cite the matching Passage.
      if (question.index === 1) {
        emitReply(
          question.lang === "zh"
            ? "在共享文档中未找到相关信息。"
            : "I could not find that information in the shared Documents.",
        );
        return;
      }

      const second = await session.mcp.callTool("search", {
        query: question.needleLangSearch,
        cited: true,
      });
      const passages = (second?.passages as Record<string, unknown>[] | undefined) ?? [];
      const handles = helpers.extractHandles(passages);
      const needleBase = question.needleFilename.replace(/\.md$/i, "");
      const needleHandle =
        handles.find(
          (h) => h.document.includes(needleBase) || h.document === question.needleFilename,
        )?.token ??
        handles[0]?.token ??
        "";
      emitReply(
        needleHandle ? `${question.dryRunAnswerFact} ${needleHandle}` : question.dryRunAnswerFact,
      );
    },
  },
};
