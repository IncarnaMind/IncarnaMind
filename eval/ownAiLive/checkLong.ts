/**
 * `check-long` shape for `npm run eval:live:profile` (#4036): what the background Check of a
 * report costs at one length and at another, as a Note and as a Word file, with what it caught.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  type AgentClientId,
  type CheckItem,
  type Document,
  MIND_CONTENT_FIELD,
  type OwnAiCheckEnd,
  type OwnAiCheckProgress,
} from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { readOpinionSentences } from "../../src/shared/opinions";
import {
  buildLongReport,
  buildLongReportSources,
  type LongReport,
  type LongReportItem,
  noteBlocksOf,
  wordFileOf,
} from "./checkLongReport";
import { longestGapOf } from "./checkMarkMetrics";
import {
  CANCEL_GRACE_MS,
  delay,
  readWireLines,
  waitForDocumentsReady,
  waitWithTimeout,
} from "./checkOne";
import { type CheckUse, readCheckUse, totalTokens, weighedUse } from "./checkUse";
import type { LiveProgramId, PromptLang } from "./fixtures";
import type { LiveCoreHost } from "./hostTypes";
import { writeNoteContent } from "./noteContent";
import type { CheckTargetKind } from "./shapeRegistry";

const mindSchema = getSchema(noteExtensions());

export type LongReportSays =
  | "supported"
  | "contradicted"
  | "not-found"
  | "own-view"
  | "unmarked"
  | "other";

export interface JudgedItem extends LongReportItem {
  says: LongReportSays;
}

export interface CheckLongRun {
  repeat: number;
  lang: PromptLang;
  of: CheckTargetKind;
  sentences: number;
  /** What the app gave out to judge: in a Note, each cell of a row is one. */
  given: number;
  use: CheckUse;
  firstMarkMs: number | null;
  longestSilence: { ms: number; fromMs: number };
  endMs: number;
  items: JudgedItem[];
  errors: string[];
}

export interface CheckLongReport {
  program: LiveProgramId;
  title: string;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  runs: CheckLongRun[];
}

const saysOf = (state: string): LongReportSays => {
  if (state === "supported" || state === "contradicted" || state === "own-view") return state;
  return state === "unsupported" ? "not-found" : "other";
};

/** A row's cells can each have a result: the one that needs the most attention is the row's. */
const GRAVEST: readonly LongReportSays[] = [
  "contradicted",
  "not-found",
  "other",
  "supported",
  "own-view",
];

/** What the check left on each sentence and each row of the report, found by its own words. */
export function judgeLongReport(
  state: Uint8Array,
  report: LongReport,
  documents: readonly Document[],
  folderId: string,
): JudgedItem[] {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const versions = new Map(documents.map((each) => [each.id, each.contentHash]));
    const marks = claimSpans(root, null).map((span) => ({
      from: span.from,
      says: saysOf(
        claimCheckShown(span.check, {
          footing: "not-yet-known",
          text: span.kind === "chart" ? "" : span.sentence.text,
          versions,
          folderId,
          scope: null,
        }).state,
      ),
    }));
    const opinions = new Set(readOpinionSentences(doc).map((each) => each.text.trim()));
    const within = (at: number, node: ProseMirrorNode): LongReportSays => {
      const says = marks.filter(({ from }) => from >= at && from < at + node.nodeSize);
      return GRAVEST.find((each) => says.some((mark) => mark.says === each)) ?? "unmarked";
    };
    const sentences = new Map<string, LongReportSays>();
    const rows: LongReportSays[] = [];
    root.forEach((node, at) => {
      if (node.type.name === "table") {
        node.forEach((row, offset, index) => {
          if (index > 0) rows.push(within(at + 1 + offset, row));
        });
      } else if (node.isTextblock) {
        const text = node.textContent.trim();
        const says = within(at, node);
        sentences.set(text, says === "unmarked" && opinions.has(text) ? "own-view" : says);
      }
    });
    let row = 0;
    return report.items.map((item) => ({
      ...item,
      says: (item.kind === "row" ? rows[row++] : sentences.get(item.text)) ?? "unmarked",
    }));
  } finally {
    doc.destroy();
  }
}

const needsALook = (says: LongReportSays) => says === "contradicted" || says === "not-found";
const isPlanted = ({ expected }: LongReportItem) =>
  expected === "contradicted" || expected === "not-found";

export const missedErrors = (items: readonly JudgedItem[]): JudgedItem[] =>
  items.filter((each) => isPlanted(each) && !needsALook(each.says));
export const rightCalledWrong = (items: readonly JudgedItem[]): JudgedItem[] =>
  items.filter((each) => each.expected === "supported" && needsALook(each.says));

const THIRDS = ["start", "middle", "end"] as const;

/** The planted errors of each third of the report, and how many of them the check found. */
export function caughtByThird(items: readonly JudgedItem[]) {
  return THIRDS.map((third, at) => {
    const planted = items.filter(
      (each) => isPlanted(each) && Math.floor((each.index * 3) / items.length) === at,
    );
    return {
      third,
      planted: planted.length,
      caught: planted.length - missedErrors(planted).length,
    };
  });
}

async function followCheck(host: LiveCoreHost, item: CheckItem, timeoutMs: number) {
  const errors: string[] = [];
  const landed: number[] = [];
  const ends: OwnAiCheckEnd[] = [];
  const progress: { at: number; event: OwnAiCheckProgress }[] = [];
  let targetId: string | null = null;
  let settle: (end: OwnAiCheckEnd) => void = () => {};
  const ended = new Promise<OwnAiCheckEnd>((resolve) => {
    settle = resolve;
  });
  const offEnd = await host.onOwnCheck((end) => {
    ends.push(end);
    if (end.mindId === targetId) settle(end);
  });
  const offProgress = await host.onOwnCheckProgress?.((event) => {
    progress.push({ at: Date.now(), event });
  });
  const startedAt = Date.now();
  try {
    const start = await host.checkItem({ item });
    if (start.kind !== "own-ai" || start.start.kind !== "started") {
      errors.push(`The Check didn't start on the own AI: ${JSON.stringify(start)}`);
    } else {
      targetId = item.kind === "note" ? item.mindId : start.targetId;
      for (const end of ends) if (end.mindId === targetId) settle(end);
      const waited = await waitWithTimeout(ended, timeoutMs);
      if (waited.status === "timeout") {
        errors.push(`The Check took longer than ${Math.round(timeoutMs / 1000)}s`);
        await host.stopItemCheck?.(item);
        await waitWithTimeout(ended, CANCEL_GRACE_MS);
      } else if (waited.value.outcome !== "landed") {
        errors.push(`The Check ended ${waited.value.outcome}: ${waited.value.problem}`);
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    offEnd();
    offProgress?.();
  }
  const endMs = Date.now() - startedAt;
  let most = 0;
  let given = 0;
  for (const { at, event } of progress) {
    if (event.mindId !== targetId) continue;
    given = Math.max(given, event.total);
    if (event.done <= most) continue;
    most = event.done;
    landed.push(at - startedAt);
  }
  return { errors, landed, given, endMs };
}

export async function runCheckLong(options: {
  repeat: number;
  lang: PromptLang;
  of: CheckTargetKind;
  sentences: number;
  host: LiveCoreHost;
  programId: LiveProgramId;
  docsDir: string;
  wireOut: string;
  timeoutMs: number;
}): Promise<CheckLongRun> {
  const { repeat, lang, of, sentences, host, docsDir, wireOut } = options;
  await mkdir(docsDir, { recursive: true });
  const report = buildLongReport(lang, sentences);
  await host.setLanguage(lang === "zh" ? "zh-CN" : "en");
  await host.setAgentsEnabled(true);
  await host.setOwnAiProgram(options.programId as AgentClientId, true);
  const folderId = await host.createFolder(report.title);
  const files = buildLongReportSources(lang).map(({ filename, content }) => ({
    path: join(docsDir, filename),
    content,
  }));
  if (of === "file")
    files.push({ path: join(docsDir, `${report.title}.docx`), content: wordFileOf(report) });
  await Promise.all(files.map(({ path, content }) => writeFile(path, content)));
  const ids = await host.addDocuments(files.map(({ path }) => path));
  for (const id of ids) await host.assignDocumentGroup(id, folderId);
  const documents = await waitForDocumentsReady(host, ids.length);

  let item: CheckItem;
  if (of === "note") {
    const mindId = await host.createMind(report.title, folderId);
    await writeNoteContent(host, mindId, noteBlocksOf(report));
    item = { kind: "note", mindId };
  } else {
    const documentId = ids.at(-1);
    if (!documentId) throw new Error("The report wasn't added.");
    item = { kind: "file", documentId };
  }

  const wireStart = (await readWireLines(wireOut)).length;
  const { errors, landed, given, endMs } = await followCheck(host, item, options.timeoutMs);
  await delay(200);
  const use = readCheckUse((await readWireLines(wireOut)).slice(wireStart));
  const state =
    item.kind === "note"
      ? (await host.readMindSnapshot(item.mindId))?.state
      : item.kind === "file"
        ? await host.readFileCheckState(item.documentId)
        : null;
  if (!state) errors.push("The report's check couldn't be read afterwards");
  return {
    repeat,
    lang,
    of,
    sentences,
    given,
    use,
    firstMarkMs: landed[0] ?? null,
    longestSilence: longestGapOf(landed, endMs),
    endMs,
    items: judgeLongReport(
      state ? Uint8Array.from(state) : new Uint8Array([0, 0]),
      report,
      documents,
      folderId,
    ),
    errors,
  };
}

const count = (value: number) => value.toLocaleString("en-US");
const seconds = (ms: number | null) => (ms === null ? "—" : (ms / 1000).toFixed(1));
const nameOf = (run: CheckLongRun) => `${run.sentences} · ${run.lang} · ${run.of} · r${run.repeat}`;

function costRows(runs: readonly CheckLongRun[]): string[] {
  return runs.map((run) => {
    const { tokens, sessions, requests } = run.use;
    if (requests === 0)
      return `| ${nameOf(run)} | ${run.given} | ${sessions.length + run.use.idlePrograms} | — | — | — | — | — | — | — |`;
    return `| ${nameOf(run)} | ${run.given} | ${sessions.length} | ${requests} | ${count(tokens.fresh)} | ${count(tokens.written)} | ${count(tokens.cached)} | ${count(tokens.output)}${run.use.outputUnknown > 0 ? " or more" : ""} | ${count(totalTokens(tokens))} | ${count(weighedUse(tokens))} |`;
  });
}

function growthRows(runs: readonly CheckLongRun[]): string[] {
  const rows: string[] = [];
  for (const run of runs) {
    const least = runs
      .filter((each) => each.lang === run.lang && each.of === run.of && each.repeat === run.repeat)
      .reduce((a, b) => (b.sentences < a.sentences ? b : a));
    if (least.sentences === run.sentences) continue;
    const times = (of: (each: CheckLongRun) => number) =>
      of(least) > 0 ? (of(run) / of(least)).toFixed(2) : "—";
    rows.push(
      `| ${run.lang} · ${run.of} · r${run.repeat} | ${run.sentences} to ${least.sentences} | ${times((each) => totalTokens(each.use.tokens))} | ${times((each) => weighedUse(each.use.tokens))} | ${times((each) => each.endMs)} |`,
    );
  }
  return rows;
}

const itemLine = (run: CheckLongRun, item: JudgedItem) =>
  `- ${nameOf(run)}, ${item.kind} ${item.index + 1} (${item.expected}, says ${item.says}): ${item.text}`;

export function renderCheckLongMarkdown(report: CheckLongReport): string {
  const { runs } = report;
  const models = [...new Set(runs.flatMap((run) => run.use.models))];
  const listed = (title: string, pick: (items: readonly JudgedItem[]) => JudgedItem[]) => {
    const lines = runs.flatMap((run) => pick(run.items).map((item) => itemLine(run, item)));
    return [`## ${title}`, "", ...(lines.length > 0 ? lines : ["None."]), ""];
  };
  const growth = growthRows(runs);
  return [
    `# Check of a long report: ${report.title} (\`${report.program}\`)`,
    "",
    `Model: ${models.join(", ") || "not said"}${report.dryRun ? " (dry run)" : ""} · ${report.startedAt} → ${report.finishedAt}`,
    "",
    "Total = fresh + written + cached + output. Use = fresh and written at 1.25, cached at 0.1, output at 5.",
    "",
    "## Cost",
    "",
    "| Sentences · language · as · repeat | To judge | Sessions | Requests | Fresh | Written | Cached | Output | Total | Use |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...costRows(runs),
    "",
    ...(growth.length > 0
      ? [
          "| Growth | Sentences | Total, times (at most 4.5 for 400 to 100) | Use, times (same) | Time, times |",
          "|---|---|---:|---:|---:|",
          ...growth,
          "",
        ]
      : []),
    "## Time and result",
    "",
    "| Sentences · language · as · repeat | First mark (s) | Longest silence (s) | End (s) | Errors caught: start | Middle | End | Right sentences called wrong | Right rows called wrong | Not marked |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...runs.map((run) => {
      const wrong = rightCalledWrong(run.items);
      const thirds = caughtByThird(run.items).map((each) => `${each.caught} of ${each.planted}`);
      return `| ${nameOf(run)} | ${seconds(run.firstMarkMs)} | ${seconds(run.longestSilence.ms)}, from ${seconds(run.longestSilence.fromMs)} | ${seconds(run.endMs)} | ${thirds.join(" | ")} | ${wrong.filter((each) => each.kind === "sentence").length} | ${wrong.filter((each) => each.kind === "row").length} | ${run.items.filter((each) => each.says === "unmarked").length} |`;
    }),
    "",
    "## First request of each session",
    "",
    "| Sentences · language · as · repeat | Session | Requests | Fresh | Written | Cached |",
    "|---|---:|---:|---:|---:|---:|",
    ...runs.flatMap((run) =>
      run.use.sessions.map(
        ({ requests, first }, at) =>
          `| ${nameOf(run)} | ${at + 1} | ${requests} | ${count(first.fresh)} | ${count(first.written)} | ${count(first.cached)} |`,
      ),
    ),
    "",
    ...listed("Errors not caught", missedErrors),
    ...listed("Right, and called wrong", rightCalledWrong),
    ...runs
      .filter((run) => run.errors.length > 0)
      .flatMap((run) => [`**${nameOf(run)}** failed: ${run.errors.join("; ")}`, ""]),
  ].join("\n");
}
