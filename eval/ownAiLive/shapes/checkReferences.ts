import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckReferencesReport, ReferenceFileRun } from "../checkReferences";
import type { DryRunExtractedHandle, LiveShape } from "../shapeRegistry";

const SCENARIO_DIR = "check-references-scenario";
const HEADINGS = new Set([
  "Harbour review 2025",
  "References",
  "Literature",
  "Bibliography",
  "2025 年港口回顾",
  "参考文献",
  "引用文献",
  "参考资料",
]);

export const shape: LiveShape = {
  name: "check-references",
  order: 65,
  async dryRunSetup({ spec, workspaceDir }) {
    const env: Record<string, string> = {
      INCARNAMIND_DRY_RUN_CHECK_REFERENCES: "1",
    };
    if (!spec.sealedCheck) return { env };
    const scenarioDir = join(workspaceDir, SCENARIO_DIR);
    await mkdir(scenarioDir, { recursive: true });
    await writeFile(join(scenarioDir, "check.json"), JSON.stringify({ references: "all" }));
    return { driver: "own-ai-check-driver", scenarioDirName: SCENARIO_DIR, env };
  },
  async runDedicated(ctx) {
    const { renderCheckReferencesMarkdown, runCheckReferencesRepeat } = await import(
      "../checkReferences"
    );
    const sealedCheck = Boolean(ctx.spec.sealedCheck);
    const runs: ReferenceFileRun[] = [];
    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      const runDataDir = join(ctx.workspaceDir, `data-check-references-r${repeat}`);
      const runAppHome = join(ctx.workspaceDir, `app-home-check-references-r${repeat}`);
      const host = await ctx.openHost({
        dataDir: runDataDir,
        appHome: runAppHome,
        ...(!sealedCheck && {
          sourceOnly: true,
          sourceOnlyReason:
            "check-references on a non-sealed program uses connectAgent/askAgent and requires source mode (omit --app).",
        }),
      });
      try {
        runs.push(
          ...(await runCheckReferencesRepeat({
            repeat,
            host,
            programId: ctx.programId,
            sealedCheck,
            docsDir: ctx.docsDir,
            runDataDir,
            wireOut: ctx.wireOut,
            langs: ctx.langs,
            ...(ctx.mode && { mode: ctx.mode }),
            ...(ctx.model && { model: ctx.model }),
            timeoutMs: ctx.timeoutMs,
          })),
        );
      } finally {
        await host.close().catch(() => {});
      }
    }
    const report: CheckReferencesReport = {
      program: ctx.programId,
      title: ctx.programTitle,
      host: ctx.hostKind,
      dryRun: ctx.dryRun,
      repeats: ctx.repeats,
      langs: ctx.langs,
      startedAt: ctx.startedAt,
      finishedAt: new Date().toISOString(),
      runs,
    };
    return {
      markdown: renderCheckReferencesMarkdown(report),
      json: report,
      failed: runs.some((run) => run.errors.length > 0),
    };
  },
  dryRun: {
    priority: 120,
    matchNote: (promptText) =>
      process.env.INCARNAMIND_DRY_RUN_CHECK_REFERENCES === "1" &&
      /mindId:\s*file:[0-9a-f-]+/i.test(promptText),
    async handleNote({ session, sessionId, promptText, zh, emitReply, helpers }) {
      const targetMatch = promptText.match(/mindId:\s*(file:[0-9a-f-]+)/i);
      const targetId = targetMatch?.[1];
      if (!targetId || !session.mcp) {
        emitReply("No file check target found.");
        return;
      }
      await helpers.requestPermission(
        sessionId,
        `check-refs-${helpers.nextId()}`,
        "check_mind_yourself",
        "read",
        { mindId: targetId },
      );

      let batch = await session.mcp.callTool("check_mind_yourself", { mindId: targetId });
      for (let hops = 0; hops < 4; hops += 1) {
        const sents = Array.isArray(batch.sentences) ? batch.sentences : [];
        if (sents.length > 0 || typeof batch.task !== "string" || batch.checked) break;
        batch = await session.mcp.callTool("check_mind_yourself", {
          mindId: targetId,
          task: batch.task,
        });
      }

      const searched = await session.mcp
        .callTool("search", { query: zh ? "港口日志" : "Harbour log", cited: true })
        .catch(() => null);
      const handles: DryRunExtractedHandle[] = helpers.extractHandles(
        Array.isArray(searched?.passages) ? (searched.passages as Record<string, unknown>[]) : [],
      );

      let totalMarked = 0;
      for (let round = 0; round < 80; round += 1) {
        const sentences = Array.isArray(batch.sentences)
          ? (batch.sentences as { n: number; text: string }[])
          : [];
        const task = typeof batch.task === "string" ? batch.task : "";
        if (sentences.length === 0 || !task) break;
        const results = sentences.map((s) => {
          if (HEADINGS.has(s.text.trim()) || /^\d+\.$/.test(s.text.trim())) {
            return { n: s.n, verdict: "nothing to check" };
          }
          const judged = helpers.judgeSentence(s.text, handles, false, false);
          const { missingQuery: _missingQuery, ...reportJudged } = judged;
          return { n: s.n, ...reportJudged };
        });
        const references = helpers.selectReferenceEntries(batch.references);
        batch = await session.mcp.callTool("report_check", {
          mindId: targetId,
          task,
          results,
          ...(references !== undefined && { references }),
        });
        totalMarked += Number(batch.marked ?? results.length);
        const nextSents = Array.isArray(batch.sentences) ? batch.sentences : [];
        if (
          nextSents.length === 0 &&
          typeof batch.next === "string" &&
          /check_mind_yourself/i.test(batch.next)
        ) {
          batch = await session.mcp.callTool("check_mind_yourself", { mindId: targetId });
        }
      }
      emitReply(`Checked ${totalMarked} sentence(s).`);
    },
  },
};
