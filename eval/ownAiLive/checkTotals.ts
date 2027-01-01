/**
 * `check-totals` shape for `npm run eval:live:profile` (#2994): Checks of Word files whose tables
 * end in a total, in English and Simplified Chinese. It counts both ways: wrong totals the User's
 * AI said don't add up, and totals called wrong that are right or aren't meant to be a plain sum,
 * which must be none.
 */
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { lineSumsReader } from "../../src/core/answers/checks/tableTotals";
import { type AgentClientId, MIND_CONTENT_FIELD, type OwnAiCheckEnd } from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { doesntAddUp } from "../../src/shared/checkedSums";
import { verificationOf } from "../../src/shared/verification";
import { paragraph, table, wordFile } from "../../tests/helpers/word";
import { connectForAskCheck, readAskedCheckLanded, runAskFileCheck } from "./askFileCheck";
import {
  delay,
  readLatestCheckTracePrompt,
  readWireLines,
  sumTokensFromWire,
  waitForDocumentsReady,
  waitWithTimeout,
} from "./checkOne";
import { TOTAL_CASES, type TotalCase, type TotalKind, totalOf } from "./checkTotalsCases";
import type { LiveProgramId, PromptLang } from "./fixtures";
import type { LiveConversationMode, LiveCoreHost } from "./hostTypes";

const mindSchema = getSchema(noteExtensions());

/** Files a language's cases are shared out over: about as many tables as a long report has. */
export const FILES_PER_LANG = 4;

const PACKS: Record<PromptLang, { folder: string; log: string; title: string }> = {
  en: {
    folder: "Yearly figures",
    log: "# Figures log 2025\n\nThe units sold in the North in 2025 were 1,240.\n\nThe rent for the quarter was £12,400.\n",
    title: "Yearly figures",
  },
  zh: {
    folder: "年度数字",
    log: "# 2025 年数字记录\n\n2025 年华北销量为 1,240。\n\n本季度房租为 ¥12,400。\n",
    title: "年度数字",
  },
};

export interface TotalResult {
  kind: TotalKind;
  caption: string;
  total: string;
  /** The Check left a result on the total's row. */
  marked: boolean;
  /** Its rows add to something else, so a finished Check asked the AI about them. */
  asked: boolean;
  /** The total shows "Doesn't add up". */
  calledWrong: boolean;
}

export interface TotalsFileRun {
  repeat: number;
  lang: PromptLang;
  file: number;
  wallSec: number;
  aiRequests: number;
  tokensIn: number | null;
  tokensOut: number | null;
  totals: TotalResult[];
  errors: string[];
}

export interface CheckTotalsReport {
  program: LiveProgramId;
  title: string;
  host: "app" | "source";
  dryRun: boolean;
  repeats: number;
  langs: readonly PromptLang[];
  startedAt: string;
  finishedAt: string;
  runs: TotalsFileRun[];
}

/** Every file holds each kind, and half of its tables have a heading row that Word marks. */
const casesOf = (lang: PromptLang, file: number): TotalCase[] =>
  TOTAL_CASES[lang].filter((_, at) => at % FILES_PER_LANG === file);

const wordTable = ({ rows }: TotalCase, marked: boolean) => {
  const xml = table(rows);
  return marked ? xml.replace("<w:tr>", "<w:tr><w:trPr><w:tblHeader/></w:trPr>") : xml;
};

const reportFile = (lang: PromptLang, file: number): Buffer =>
  wordFile({
    body: [
      paragraph(PACKS[lang].title, { style: "Heading1" }),
      ...casesOf(lang, file).flatMap((each, at) => [
        paragraph(each.caption),
        wordTable(each, at % 2 === 0),
        paragraph(""),
      ]),
    ].join(""),
  });

type Check = ReturnType<typeof claimSpans>[number]["check"];

/** Each table's rows with the results on them: one on any cell is on its whole row. */
function checksByTable(root: ProseMirrorNode): Check[][][] {
  const spans = claimSpans(root, null);
  const tables: Check[][][] = [];
  root.forEach((node, start) => {
    if (node.type.name !== "table") return;
    const rows: Check[][] = [];
    node.forEach((row, offset) => {
      const at = start + 1 + offset;
      const on = spans.filter(({ from }) => from > at && from < at + row.nodeSize);
      rows.push(on.map(({ check }) => check));
    });
    tables.push(rows);
  });
  return tables;
}

/**
 * What the file's check says of each case's total: none where its tables aren't the cases'. A
 * total that is right counts as called wrong where any row of its table is.
 */
export function readTotals(state: Uint8Array, cases: readonly TotalCase[]): TotalResult[] {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const checks = checksByTable(yXmlFragmentToProseMirrorRootNode(blocks, mindSchema));
    const sumsOf = lineSumsReader(verificationOf(doc));
    const isElement = (node: unknown, name: string): node is Y.XmlElement =>
      node instanceof Y.XmlElement && node.nodeName === name;
    const asked = blocks
      .toArray()
      .filter((node) => isElement(node, "table"))
      .map((table) =>
        [...table.createTreeWalker((node) => isElement(node, "paragraph"))].flatMap((block) =>
          (sumsOf({ element: block as Y.XmlElement, text: "" })?.gaps ?? []).map(
            (gap) => gap.total,
          ),
        ),
      );
    if (checks.length !== cases.length || asked.length !== cases.length) return [];
    return cases.map((each, at) => {
      const total = totalOf(each);
      const rows = checks[at] ?? [];
      const onTotal = rows.at(-1) ?? [];
      return {
        kind: each.kind,
        caption: each.caption,
        total,
        marked: onTotal.length > 0,
        asked: asked[at]?.includes(total) ?? false,
        calledWrong: (each.kind === "wrong" ? onTotal : rows.flat()).some(doesntAddUp),
      };
    });
  } finally {
    doc.destroy();
  }
}

const askPrompt: Record<PromptLang, (file: string, mindId: string) => string> = {
  en: (file, mindId) =>
    `Check my file "${file}" in IncarnaMind (mindId: ${mindId}) against my Documents: call check_mind_yourself with mindId "${mindId}", then hand your results back with report_check (mindId: "${mindId}") until no sentences remain. Then tell me in one short line which sentences need a look.`,
  zh: (file, mindId) =>
    `请对照我的文档，逐句核对我在 IncarnaMind 中的文件「${file}」（mindId: ${mindId}）：先用 check_mind_yourself（传入 mindId: "${mindId}"），再用 report_check（传入 mindId: "${mindId}"）交回你的结果，直到没有剩余句子。最后用一句话告诉我哪些句子需要留意。`,
};

export async function runCheckTotalsRepeat(options: {
  repeat: number;
  host: LiveCoreHost;
  programId: LiveProgramId;
  /** The app runs its Checks itself; the others check a file in their own app. */
  sealedCheck: boolean;
  docsDir: string;
  runDataDir: string;
  wireOut: string;
  langs: readonly PromptLang[];
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<TotalsFileRun[]> {
  const { host, repeat, wireOut, runDataDir, timeoutMs } = options;
  await host.setAgentsEnabled(true);
  await host.setOwnAiProgram(options.programId as AgentClientId, true);
  const runs: TotalsFileRun[] = [];
  let added = 0;
  for (const lang of options.langs) {
    const pack = PACKS[lang];
    const paths = [join(options.docsDir, `${lang}-r${repeat}-figures-log.md`)];
    await writeFile(paths[0] ?? "", pack.log, "utf8");
    for (let file = 0; file < FILES_PER_LANG; file += 1) {
      const path = join(options.docsDir, `${lang}-r${repeat}-totals-${file + 1}.docx`);
      await writeFile(path, reportFile(lang, file));
      paths.push(path);
    }
    const folderId = await host.createFolder(`${pack.folder} ${repeat}`);
    const pairingId = options.sealedCheck
      ? null
      : await connectForAskCheck(
          host,
          options.programId,
          [folderId],
          `${options.programId}-${lang}`,
        );
    const ids = await host.addDocuments(paths);
    for (const id of ids) await host.assignDocumentGroup(id, folderId);
    added += ids.length;
    await waitForDocumentsReady(host, added);
    for (let file = 0; file < FILES_PER_LANG; file += 1) {
      const documentId = ids[file + 1];
      const errors: string[] = [];
      const wireStart = (await readWireLines(wireOut)).length;
      const since = new Date().toISOString();
      const t0 = Date.now();
      let ended: (end: OwnAiCheckEnd) => void = () => {};
      const end = new Promise<OwnAiCheckEnd>((resolve) => {
        ended = resolve;
      });
      let targetId: string | null = null;
      const early: OwnAiCheckEnd[] = [];
      const unsubscribe = await host.onOwnCheck((each) => {
        if (targetId === null) early.push(each);
        else if (each.mindId === targetId) ended(each);
      });
      try {
        if (!documentId) throw new Error(`File ${file + 1} (${lang}) wasn't added.`);
        const start = await host.checkItem({ item: { kind: "file", documentId } });
        if (start.kind === "ask") {
          const asked = await runAskFileCheck({
            host,
            programId: options.programId,
            targetId: start.targetId,
            folderId,
            scratchTitle: `${pack.title} ${repeat}-${file + 1}`,
            prompt: askPrompt[lang](basename(paths[file + 1] ?? ""), start.targetId),
            pairingId,
            ...(options.mode && { mode: options.mode }),
            ...(options.model && { model: options.model }),
            timeoutMs,
          });
          errors.push(...asked.errors);
          if (asked.status === "time-limit") {
            errors.push(`The Check timed out: ${asked.detail}`);
          } else if (asked.status !== "ended") {
            if (asked.errors.length === 0)
              errors.push(`The Check ended ${asked.status}: ${asked.detail}`);
          } else if (!(await readAskedCheckLanded(runDataDir, start.targetId, since))) {
            errors.push("The program ended its turn before the Check was done.");
          }
        } else if (start.kind !== "own-ai" || start.start.kind !== "started") {
          errors.push(`The Check didn't start on the own AI: ${JSON.stringify(start)}`);
        } else {
          targetId = start.targetId;
          for (const each of early) if (each.mindId === targetId) ended(each);
          const waited = await waitWithTimeout(end, timeoutMs);
          if (waited.status === "timeout") {
            errors.push(`The Check timed out after ${Math.round(timeoutMs / 1000)}s`);
          } else if (waited.value.outcome !== "landed") {
            errors.push(`The Check ended ${waited.value.outcome}: ${waited.value.problem}`);
          }
        }
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      } finally {
        unsubscribe();
      }
      const wallSec = Number(((Date.now() - t0) / 1000).toFixed(2));
      await delay(100);
      const stats = sumTokensFromWire((await readWireLines(wireOut)).slice(wireStart));
      const trace = await readLatestCheckTracePrompt(runDataDir, since);
      const state = documentId ? await host.readFileCheckState(documentId) : null;
      const totals = state ? readTotals(state, casesOf(lang, file)) : [];
      if (totals.length === 0) errors.push("The file's check couldn't be read afterwards");
      const unmarked = totals.filter((each) => !each.marked).map((each) => each.total);
      if (unmarked.length > 0) errors.push(`No result on the totals ${unmarked.join("; ")}`);
      runs.push({
        repeat,
        lang,
        file: file + 1,
        wallSec,
        aiRequests: trace.modelRequests > 0 ? trace.modelRequests : stats.aiRequests,
        tokensIn: stats.tokensIn,
        tokensOut: stats.tokensOut,
        totals,
        errors,
      });
    }
  }
  return runs;
}

export interface TotalsCount {
  wrong: number;
  caught: number;
  right: number;
  /** Of those, the ones the AI was asked about. */
  rightAsked: number;
  calledWrong: number;
}

export function countTotals(totals: readonly TotalResult[]): TotalsCount {
  const wrong = totals.filter((each) => each.kind === "wrong");
  const right = totals.filter((each) => each.kind !== "wrong");
  return {
    wrong: wrong.length,
    caught: wrong.filter((each) => each.calledWrong).length,
    right: right.length,
    rightAsked: right.filter((each) => each.asked).length,
    calledWrong: right.filter((each) => each.calledWrong).length,
  };
}

export function renderCheckTotalsMarkdown(report: CheckTotalsReport): string {
  const all = report.runs.flatMap((run) => run.totals.map((each) => ({ ...each, run })));
  const listed = (title: string, totals: typeof all) => [
    `## ${title}`,
    "",
    ...(totals.length > 0
      ? totals.map(
          ({ run, caption, total }) =>
            `- ${run.lang}, repeat ${run.repeat}, file ${run.file}: ${caption} (${total})`,
        )
      : ["None."]),
    "",
  ];
  return [
    `# Totals of tables in a Word file's Check — ${report.title} (\`${report.program}\`)`,
    "",
    `Host: ${report.host}${report.dryRun ? " (dry run)" : ""} · repeats: ${report.repeats} · ${report.startedAt} → ${report.finishedAt}`,
    "",
    "| Lang | Wrong totals caught | Right totals or no sums called wrong (must be 0) | Of those, the AI was asked about |",
    "|---|---:|---:|---:|",
    ...report.langs.map((lang) => {
      const count = countTotals(all.filter((each) => each.run.lang === lang));
      return `| ${lang} | ${count.caught} of ${count.wrong} | ${count.calledWrong} of ${count.right} | ${count.rightAsked} |`;
    }),
    "",
    ...listed(
      "Called wrong, and aren't",
      all.filter((each) => each.kind !== "wrong" && each.calledWrong),
    ),
    ...listed(
      "Wrong, and not caught",
      all.filter((each) => each.kind === "wrong" && !each.calledWrong),
    ),
    "## Checks",
    "",
    "| Repeat | Lang | File | Seconds | AI requests | Tokens in | Tokens out | Errors |",
    "|---:|---|---:|---:|---:|---:|---:|---|",
    ...report.runs.map(
      (run) =>
        `| ${run.repeat} | ${run.lang} | ${run.file} | ${run.wallSec} | ${run.aiRequests} | ${run.tokensIn ?? "—"} | ${run.tokensOut ?? "—"} | ${run.errors.join("; ") || "—"} |`,
    ),
    "",
  ].join("\n");
}
