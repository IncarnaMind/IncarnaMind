import { join } from "node:path";
import {
  type CheckRulesCadence,
  formatCheckRulesCadence,
} from "../../../src/core/agents/checkRulesPaging";
import { WORKBOOK_CELL_PAGE_CAP } from "../../../src/core/agents/workbookPageSize";
import type { LiveShape } from "../shapeRegistry";
import {
  renderWorkbookCheckMarkdown,
  runWorkbookCheckCase,
  type WorkbookCheckReport,
  type WorkbookCheckRunResult,
} from "../workbookCheck";
import type { WorkbookCellCount } from "../workbookCheckFixtures";
import { judgeWorkbookCell } from "../workbookDryRunJudge.mjs";

export const shape: LiveShape = {
  name: "workbook-check",
  order: 65,
  async dryRunSetup({ spec }) {
    const env: Record<string, string> = {
      INCARNAMIND_DRY_RUN_WORKBOOK_CHECK: "1",
    };
    if (!spec.sealedCheck) return { env };
    return {
      driver: "own-ai-check-driver",
      scenarioDirName: "workbook-check-scenario",
      env,
    };
  },
  async runDedicated(ctx) {
    const caps =
      ctx.workbookCaps && ctx.workbookCaps.length > 0
        ? [...ctx.workbookCaps]
        : [WORKBOOK_CELL_PAGE_CAP];
    const cellCounts: WorkbookCellCount[] =
      ctx.workbookCells && ctx.workbookCells.length > 0 ? [...ctx.workbookCells] : [100, 500];
    const cadences: CheckRulesCadence[] =
      ctx.checkRulesCadences && ctx.checkRulesCadences.length > 0
        ? [...ctx.checkRulesCadences]
        : ["every"];
    const runs: WorkbookCheckRunResult[] = [];

    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      for (const rulesCadence of cadences) {
        const rulesTag = formatCheckRulesCadence(rulesCadence);
        for (const cap of caps) {
          for (const cellCount of cellCounts) {
            for (const lang of ctx.langs) {
              const runDataDir = join(
                ctx.workspaceDir,
                `data-wb-${rulesTag}-cap${cap}-${cellCount}-${lang}-r${repeat}`,
              );
              const runAppHome = join(
                ctx.workspaceDir,
                `app-home-wb-${rulesTag}-cap${cap}-${cellCount}-${lang}-r${repeat}`,
              );
              const host = await ctx.openHost({
                dataDir: runDataDir,
                appHome: runAppHome,
                sourceOnly: true,
                sourceOnlyReason:
                  "workbook-check sets workbookCellPageCap/checkRulesCadence through CoreAdapters and requires source mode (omit --app).",
                workbookCellPageCap: cap,
                ...(rulesCadence !== "every" && { checkRulesCadence: rulesCadence }),
              });
              try {
                const result = await runWorkbookCheckCase({
                  repeat,
                  cap,
                  rulesCadence: rulesTag,
                  cellCount,
                  lang,
                  host,
                  programId: ctx.programId,
                  sealedCheck: Boolean(ctx.spec.sealedCheck),
                  docsDir: ctx.docsDir,
                  runDataDir,
                  ...(ctx.mode && { mode: ctx.mode }),
                  ...(ctx.model && { model: ctx.model }),
                  timeoutMs: ctx.timeoutMs,
                });
                runs.push(result);
              } finally {
                await host.close().catch(() => {});
              }
            }
          }
        }
      }
    }

    const report: WorkbookCheckReport = {
      program: ctx.programId,
      title: ctx.programTitle,
      host: ctx.hostKind,
      dryRun: ctx.dryRun,
      ...(ctx.mode && { mode: ctx.mode }),
      repeats: ctx.repeats,
      caps,
      rulesCadences: cadences.map(formatCheckRulesCadence),
      cellCounts,
      langs: [...ctx.langs],
      startedAt: ctx.startedAt,
      finishedAt: new Date().toISOString(),
      runs,
    };
    return {
      markdown: renderWorkbookCheckMarkdown(report),
      json: report,
      failed: runs.some(
        (r) => r.errors.length > 0 || (ctx.dryRun && (r.wrongTotal > 0 || r.endStatus !== "ended")),
      ),
    };
  },
  dryRun: {
    priority: 120,
    matchNote: (promptText) =>
      process.env.INCARNAMIND_DRY_RUN_WORKBOOK_CHECK === "1" &&
      /mindId:\s*file:[0-9a-f-]+/i.test(promptText),
    async handleNote({ session, promptText, emitReply }) {
      const targetMatch = promptText.match(/mindId:\s*(file:[0-9a-f-]+)/i);
      const targetId = targetMatch?.[1];
      if (!targetId || !session.mcp) {
        emitReply("No workbook target found.");
        return;
      }
      const rowCache = new Map();
      const searchFn = (query: string) =>
        session.mcp?.callTool("search", { query, cited: true }).catch(() => null) ??
        Promise.resolve(null);
      const readPassageFn = (passageId: string) =>
        session.mcp?.callTool("read_passages", { passageId, cited: true }).catch(() => null) ??
        Promise.resolve(null);

      let batch = (await session.mcp.callTool("check_mind_yourself", {
        mindId: targetId,
      })) as Record<string, unknown>;
      // Follow rules-alone pages if result bound required rules to be sent separately.
      for (let hops = 0; hops < 4; hops += 1) {
        const sents = Array.isArray(batch.sentences) ? batch.sentences : [];
        if (sents.length > 0 || typeof batch.task !== "string" || batch.checked) break;
        batch = (await session.mcp.callTool("check_mind_yourself", {
          mindId: targetId,
          task: batch.task,
        })) as Record<string, unknown>;
      }
      let nextSheet = batch.sheetsNext;
      while (typeof nextSheet === "number") {
        const part = (await session.mcp.callTool("check_mind_yourself", {
          mindId: targetId,
          sheetsFrom: nextSheet,
        })) as Record<string, unknown>;
        nextSheet = part.sheetsNext;
      }

      let totalMarked = 0;
      for (let round = 0; round < 200; round += 1) {
        const sentences = Array.isArray(batch.sentences)
          ? (batch.sentences as Record<string, unknown>[])
          : [];
        const task = typeof batch.task === "string" ? batch.task : "";
        if (sentences.length === 0 || !task) break;
        const passages = Array.isArray(batch.passages) ? batch.passages : [];
        const results = [];
        for (const s of sentences) {
          results.push(await judgeWorkbookCell(s, passages, rowCache, searchFn, readPassageFn));
        }
        batch = (await session.mcp.callTool("report_check", {
          mindId: targetId,
          task,
          results,
        })) as Record<string, unknown>;
        totalMarked += Number(batch.marked ?? results.length);
        // If report_check returned no next page because rules/facts took room, draw next page.
        const nextSents = Array.isArray(batch.sentences) ? batch.sentences : [];
        if (
          nextSents.length === 0 &&
          typeof batch.next === "string" &&
          /check_mind_yourself/i.test(batch.next)
        ) {
          batch = (await session.mcp.callTool("check_mind_yourself", {
            mindId: targetId,
          })) as Record<string, unknown>;
        }
      }
      emitReply(`Checked ${totalMarked} workbook cells.`);
    },
  },
};
