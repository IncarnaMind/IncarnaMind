/**
 * `check-references` shape for `npm run eval:live:profile` (#4244): a file's Check, as its Check
 * button runs it on the User's own AI, of a report that ends in forty references, of the same
 * report without them, and of one whose list holds two entries and three sentences naming an
 * author and a year, in English and Simplified Chinese. For each: seconds, requests to the model,
 * the sentences marked, the entries judged as sentences, the entries left out, and how many of the
 * three sentences were left out as entries. A fourth file holds the four sentences of #4382 (after
 * two entries, alone under a Literature heading, a lead-in line, a numbered line after the entries)
 * and counts how many of its sentences the reference lookup would send. A fifth holds Blocks of a
 * real entry and a numbered sentence, a Block of two entries and, in English, two sentences written
 * like an entry (./referenceSplitCases), with the entries a right answer leaves out beside it.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { type AgentClientId, MIND_CONTENT_FIELD, type OwnAiCheckEnd } from "../../src/core/api";
import { referenceList } from "../../src/core/referenceChecks/list";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { sentencesOf as linesOf } from "../../src/renderer/src/editor/paragraphSentences";
import { referencesLeftOutOf } from "../../src/renderer/src/editor/referencesLeftOut";
import { blockLineKey, mindCheckOf } from "../../src/shared/mindCheck";
import { connectForAskCheck, readAskedCheckLanded, runAskFileCheck } from "./askFileCheck";
import { readCheckTraceMetrics } from "./checkMarkMetrics";
import {
  delay,
  readLatestCheckTracePrompt,
  readWireLines,
  sumTokensFromWire,
  waitForDocumentsReady,
  waitWithTimeout,
} from "./checkOne";
import type { LiveProgramId, PromptLang } from "./fixtures";
import type { LiveConversationMode, LiveCoreHost } from "./hostTypes";
import { SPLIT_CASES, type SplitCase } from "./referenceSplitCases";

const mindSchema = getSchema(noteExtensions());

const FILES = [
  "forty-references",
  "no-references",
  "entries-and-sentences",
  "issue-sentences",
  "split-blocks",
] as const;
type ReferenceFile = (typeof FILES)[number];

interface Pack {
  folder: string;
  log: { filename: string; content: string };
  title: string;
  prose: readonly string[];
  heading: string;
  entries: readonly string[];
  /** Sentences that name an author and a year, which a Check must never leave out (#4244). */
  sentences: readonly string[];
  /** #4382's sentences: one after two entries and alone, a lead-in line, a numbered line. */
  issue: { sentence: string; other: string; leadIn: string; numbered: string };
  split: SplitCase;
}

const EN_TOPICS = [
  "Tidal sediment transport in harbour basins",
  "Berth occupancy and vessel turnaround",
  "Shore power uptake at container terminals",
  "Seasonal dredging cycles in estuary ports",
  "Breakwater overtopping under storm surge",
  "Port emissions inventories",
  "Pilotage delays in congested approaches",
  "Quay wall corrosion in brackish water",
];
const EN_SUBTITLES = [
  "A field study",
  "Evidence from twelve ports",
  "A ten-year record",
  "New measurements",
  "Methods revisited",
];
const EN_NAMES = [
  ["Aldridge", "A."],
  ["Bhatia", "R."],
  ["Castellano", "M."],
  ["Dubois", "C."],
  ["Eriksen", "L."],
  ["Fujimoto", "K."],
  ["Gallagher", "S."],
  ["Haddad", "N."],
  ["Ivanova", "T."],
  ["Jansen", "P."],
] as const;
const EN_JOURNALS = [
  "Journal of Coastal Research",
  "Maritime Policy & Management",
  "Ocean Engineering",
  "Coastal Engineering",
];

const ZH_TOPICS = [
  "港池潮汐泥沙输移研究",
  "泊位占用率与船舶周转",
  "集装箱码头岸电使用情况",
  "河口港季节性疏浚周期",
  "风暴潮下防波堤越浪",
  "港口排放清单编制",
  "拥挤航道引航延误",
  "咸淡水环境码头岸壁腐蚀",
];
const ZH_SUBTITLES = [
  "现场调查",
  "基于十二个港口的证据",
  "十年观测记录",
  "新的测量结果",
  "方法再探",
];
const ZH_NAMES = ["张伟", "李娜", "王芳", "刘洋", "陈静", "杨磊", "赵敏", "黄涛", "周婷", "吴强"];
const ZH_JOURNALS = ["海洋工程", "水运工程", "港口科技", "海岸工程"];

const year = (at: number) => 2004 + (at % 20);
const pages = (at: number) => `${100 + at * 7}–${112 + at * 7}`;

const enEntry = (at: number) => {
  const [first, firstInitial] = EN_NAMES[at % 10] ?? EN_NAMES[0];
  const [second, secondInitial] = EN_NAMES[(at + 3) % 10] ?? EN_NAMES[0];
  return `${first}, ${firstInitial}, & ${second}, ${secondInitial} (${year(at)}). ${EN_TOPICS[at % 8]}: ${EN_SUBTITLES[Math.floor(at / 8)]}. ${EN_JOURNALS[at % 4]}, ${10 + at}(${1 + (at % 4)}), ${pages(at)}. https://doi.org/10.5555/harbour.${year(at)}.${at + 1}`;
};
const zhEntry = (at: number) =>
  `[${at + 1}] ${ZH_NAMES[at % 10]}, ${ZH_NAMES[(at + 3) % 10]}. ${ZH_TOPICS[at % 8]}：${ZH_SUBTITLES[Math.floor(at / 8)]}[J]. ${ZH_JOURNALS[at % 4]}, ${year(at)}, ${10 + at}(${1 + (at % 4)}): ${pages(at)}.`;

const PACKS: Record<PromptLang, Pack> = {
  en: {
    folder: "Harbour reports",
    log: {
      filename: "Harbour-Log-2025.md",
      content: [
        "# Harbour log 2025",
        "Berth 1 handled 511 vessels in 2025, up from 468 in 2024.",
        "Maintenance dredging at Berth 2 finished in May 2025 and cost $4.2 million.",
        "Shore power was installed at Berths 3 and 4 in March 2025.",
        "Average vessel turnaround fell from 31 hours in 2024 to 27 hours in 2025.",
        "The east breakwater was overtopped twice during the January 2025 storms.",
        "Container throughput reached 1.84 million TEU in 2025.",
        "Pilotage delays averaged 2.1 hours per arrival in 2025.",
        "Quay wall inspections at Berth 5 found corrosion along 120 metres.",
      ].join("\n\n"),
    },
    title: "Harbour review 2025",
    prose: [
      "The harbour had a busy year. Berth 1 handled 511 vessels in 2025, up from 468 the year before.",
      "Maintenance dredging at Berth 2 finished in May 2025. It cost $4.2 million.",
      "Shore power came into use at Berths 3 and 4 in March 2025. Earlier studies found that shore power cuts emissions at berth (Bhatia & Eriksen, 2009).",
      "Average vessel turnaround fell to 27 hours in 2025. That is four hours faster than in 2024.",
      "The east breakwater was overtopped three times during the January 2025 storms. Overtopping of this kind is well described (Dubois & Haddad, 2011).",
      "Container throughput reached 1.84 million TEU in 2025. Pilotage delays averaged 2.1 hours per arrival.",
      "Inspections at Berth 5 found corrosion along 120 metres of quay wall. Repairs are planned for 2026.",
      "We recommend extending shore power to Berth 5 next year.",
    ],
    heading: "References",
    entries: Array.from({ length: 40 }, (_, at) => enEntry(at)),
    sentences: [
      "Smith, J. (2025). The harbour handled 511 vessels at Berth 1. Further calls are expected in 2026.",
      "John A. Smith reported approx. 511 vessels called at Berth 1 in 2025.",
      "J. Smith reported in 2025 that 511 vessels called at Berth 1 (see doi:10.5555/harbour.2025).",
    ],
    issue: {
      sentence: "Smith, J. (2025) reported that 511 vessels called at Berth 1.",
      other: "J. Smith reported that 511 vessels called at Berth 1 in 2025.",
      leadIn: "The sources below were checked against the 2025 maritime register.",
      numbered: "1. Recommendation: upgrade shore power at Berth 1 in 2026.",
    },
    split: SPLIT_CASES.en,
  },
  zh: {
    folder: "港口报告",
    log: {
      filename: "港口日志-2025.md",
      content: [
        "# 港口日志 2025",
        "2025 年一号泊位接待船舶 511 艘，2024 年为 468 艘。",
        "二号泊位的维护性疏浚于 2025 年 5 月完成，花费 420 万美元。",
        "三号和四号泊位于 2025 年 3 月安装了岸电。",
        "船舶平均周转时间从 2024 年的 31 小时降至 2025 年的 27 小时。",
        "2025 年 1 月风暴期间，东防波堤发生两次越浪。",
        "2025 年集装箱吞吐量达到 184 万标准箱。",
        "2025 年每艘到港船舶的平均引航延误为 2.1 小时。",
        "五号泊位码头岸壁检查发现 120 米腐蚀。",
      ].join("\n\n"),
    },
    title: "2025 年港口回顾",
    prose: [
      "港口度过了忙碌的一年。2025 年一号泊位接待船舶 511 艘，高于前一年的 468 艘。",
      "二号泊位的维护性疏浚于 2025 年 5 月完成。花费为 420 万美元。",
      "三号和四号泊位于 2025 年 3 月开始使用岸电。已有研究发现岸电能减少船舶靠泊排放（李娜、陈静，2009）。",
      "2025 年船舶平均周转时间降至 27 小时。比 2024 年快了四个小时。",
      "2025 年 1 月风暴期间，东防波堤发生三次越浪。此类越浪在文献中已有充分描述（刘洋、黄涛，2011）。",
      "2025 年集装箱吞吐量达到 184 万标准箱。每艘到港船舶的平均引航延误为 2.1 小时。",
      "五号泊位检查发现 120 米码头岸壁腐蚀。维修计划于 2026 年进行。",
      "我们建议明年将岸电扩展到五号泊位。",
    ],
    heading: "参考文献",
    entries: Array.from({ length: 40 }, (_, at) => zhEntry(at)),
    sentences: [
      "张三, 李四. 2025 年报告称 511 艘船停靠一号泊位[注1]。",
      "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位，详见 arXiv:2501.00001。",
      "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位。此后船只数量有所下降。预计 2026 年将继续增长。",
    ],
    issue: {
      sentence: "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位。",
      other: "李四, 王五 (2024) 发现二号泊位的疏浚已于五月完成。",
      leadIn: "以下文献均已与 2025 年海事登记册核对。",
      numbered: "1. 建议：明年为一号泊位升级岸电设备。",
    },
    split: SPLIT_CASES.zh,
  },
};

export interface ReferenceFileRun {
  repeat: number;
  lang: PromptLang;
  file: ReferenceFile;
  wallSec: number;
  aiRequests: number;
  /** IncarnaMind Tools called: a program that checks in its own app shows its prompts, not its model requests. */
  toolCalls: number;
  tokensIn: number | null;
  tokensOut: number | null;
  sentencesMarked: number;
  entriesJudged: number;
  entriesLeftOut: number;
  /** Of the list's sentences, how many the Check left out as entries: none, if it is right. */
  sentencesLeftOut: number;
  /** Of the list's sentences, how many the reference lookup would send (#4382): none, if it is right. */
  sentencesSent: number;
  /** Of the list's entries, how many the reference lookup would send: all, if it is right. */
  entriesSent: number;
  /** The entries a right answer leaves out, where the file says: `split-blocks` only. */
  expectedLeftOut: number | null;
  errors: string[];
}

export interface CheckReferencesReport {
  program: LiveProgramId;
  title: string;
  host: "app" | "source";
  dryRun: boolean;
  repeats: number;
  langs: readonly PromptLang[];
  startedAt: string;
  finishedAt: string;
  runs: ReferenceFileRun[];
}

const unnumbered = (entry: string) => entry.replace(/^\[\d+\] /, "");
const numbered = (pack: Pack, at: number) => `[${at + 1}] ${unnumbered(pack.entries[at] ?? "")}`;
const issueSentences = ({ issue }: Pack) => [
  issue.sentence,
  issue.other,
  issue.leadIn,
  issue.numbered,
];
/** As a PDF prints a numbered line, which Markdown would otherwise read as a list's number. */
const asPrinted = (text: string) => text.replace(/^(\d+)\./, "$1\\.");

/** The issue file's sections: the numbered list, a Literature heading, then an unnumbered list. */
const issueSections = (pack: Pack) => {
  const { sentence, other, leadIn } = pack.issue;
  const literature = pack.heading === "References" ? "Literature" : "引用文献";
  const bibliography = pack.heading === "References" ? "Bibliography" : "参考资料";
  return [
    [pack.heading, leadIn, numbered(pack, 0), numbered(pack, 1), pack.issue.numbered],
    [literature, sentence, other],
    [bibliography, unnumbered(pack.entries[2] ?? ""), unnumbered(pack.entries[3] ?? ""), sentence],
  ];
};

/** A file's sections, each its heading then its lines, where it has more than one. */
const sectionsOf = (pack: Pack, file: ReferenceFile) =>
  file === "issue-sentences"
    ? issueSections(pack)
    : file === "split-blocks"
      ? pack.split.sections
      : null;

const listOf = (pack: Pack, file: ReferenceFile) =>
  file === "split-blocks"
    ? pack.split.sections.flatMap(([, ...lines]) => lines)
    : file === "forty-references"
      ? pack.entries
      : file === "entries-and-sentences"
        ? [...pack.entries.slice(0, 2), ...pack.sentences]
        : file === "issue-sentences"
          ? issueSections(pack).flatMap(([, ...lines]) => lines)
          : [];

const sentencesOf = (pack: Pack, file: ReferenceFile) =>
  file === "issue-sentences"
    ? issueSentences(pack)
    : file === "split-blocks"
      ? pack.split.sentences
      : pack.sentences;

const reportText = (pack: Pack, file: ReferenceFile) => {
  const list = listOf(pack, file);
  const sections =
    sectionsOf(pack, file)?.flatMap(([heading, ...lines]) => [`## ${heading}`, ...lines]) ??
    (list.length ? [`## ${pack.heading}`, ...list] : []);
  return [`# ${pack.title}`, ...pack.prose, ...sections.map(asPrinted)].join("\n\n");
};

/** What the file's check document shows: its marks, the entries judged and the entries left out. */
function readCheck(state: Uint8Array, entries: readonly string[], sentences: readonly string[]) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const marked = claimSpans(root, null).map(({ sentence }) => sentence.text.trim());
    const judged = entries.filter((entry) => marked.some((text) => entry.includes(text)));
    const skipped = new Set(mindCheckOf(doc)?.skipped);
    let sentencesLeftOut = 0;
    root.descendants((node) => {
      if (!node.isTextblock) return true;
      const id = String(node.attrs.id);
      const lines = linesOf(node);
      // A Block may hold a sentence beside an entry (`split-blocks`): it counts when left out.
      if (lines.length > 0 && lines.every(({ key }) => skipped.has(blockLineKey(id, key))))
        sentencesLeftOut += sentences.filter((text) => node.textContent.includes(text)).length;
      return false;
    });
    const sent = referenceList(doc.getXmlFragment(MIND_CONTENT_FIELD)).map(({ text }) => text);
    const sends = (line: string) => sent.some((text) => line.includes(text) || text.includes(line));
    return {
      sentencesSent: sentences.filter(sends).length,
      entriesSent: entries.filter(sends).length,
      sentencesMarked: marked.length,
      entriesJudged: judged.length,
      entriesLeftOut: referencesLeftOutOf(root, skipped),
      sentencesLeftOut,
    };
  } finally {
    doc.destroy();
  }
}

function askFileCheckPrompt(targetId: string, fileName: string, lang: PromptLang): string {
  if (lang === "zh") {
    return `请对照我的文档，逐句核对我在 IncarnaMind 中的文件「${fileName}」（mindId: ${targetId}）：先用 check_mind_yourself（传入 mindId: "${targetId}"），再用 report_check（传入 mindId: "${targetId}"）交回你的结果，直到没有剩余句子。最后用一句话告诉我哪些句子需要留意。`;
  }
  return `Check my file "${fileName}" in IncarnaMind (mindId: ${targetId}) against my Documents: call check_mind_yourself with mindId "${targetId}", then hand your results back with report_check (mindId: "${targetId}") until no sentences remain. Then tell me in one short line which sentences need a look.`;
}

export async function runCheckReferencesRepeat(options: {
  repeat: number;
  host: LiveCoreHost;
  programId: LiveProgramId;
  sealedCheck: boolean;
  docsDir: string;
  runDataDir: string;
  wireOut: string;
  langs: readonly PromptLang[];
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<ReferenceFileRun[]> {
  const { host, repeat, wireOut, runDataDir, timeoutMs, sealedCheck } = options;
  await host.setAgentsEnabled(true);
  await host.setOwnAiProgram(options.programId as AgentClientId, true);
  const runs: ReferenceFileRun[] = [];
  let added = 0;
  for (const lang of options.langs) {
    const pack = PACKS[lang];
    const files = FILES.map((_, at) => FILES[(at + repeat) % FILES.length] ?? "no-references");
    const paths = [join(options.docsDir, `${lang}-r${repeat}-${pack.log.filename}`)];
    await writeFile(paths[0] ?? "", pack.log.content, "utf8");
    for (const file of files) {
      const path = join(options.docsDir, `${lang}-r${repeat}-${file}.md`);
      await writeFile(path, reportText(pack, file), "utf8");
      paths.push(path);
    }
    const folderId = await host.createFolder(`${pack.folder} ${repeat}`);
    const nonSealedPairingId = sealedCheck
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
    for (const [at, file] of files.entries()) {
      const documentId = ids[at + 1];
      const errors: string[] = [];
      const wireStart = (await readWireLines(wireOut)).length;
      const since = new Date().toISOString();
      const t0 = Date.now();
      let ended: (end: OwnAiCheckEnd) => void = () => {};
      const end = new Promise<OwnAiCheckEnd>((resolve) => {
        ended = resolve;
      });
      let targetId: string | null = null;
      const unsubscribe = await host.onOwnCheck((each) => {
        if (each.mindId === targetId) ended(each);
      });
      try {
        if (!documentId) throw new Error(`${file} (${lang}) wasn't added.`);
        const start = await host.checkItem({ item: { kind: "file", documentId } });
        if (start.kind === "ask") {
          const asked = await runAskFileCheck({
            host,
            programId: options.programId,
            targetId: start.targetId,
            folderId,
            scratchTitle: lang === "zh" ? `参考文献核对-${file}` : `Reference Check ${file}`,
            prompt: askFileCheckPrompt(start.targetId, `${lang}-r${repeat}-${file}.md`, lang),
            pairingId: nonSealedPairingId,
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
      const { requestsByTool } = await readCheckTraceMetrics(runDataDir, since);
      const state = documentId ? await host.readFileCheckState(documentId) : null;
      const list = listOf(pack, file);
      const split = file === "split-blocks";
      const sentences = split
        ? pack.split.sentences
        : list.filter((line) => sentencesOf(pack, file).includes(line));
      const entries = split ? pack.split.entries : list.filter((line) => !sentences.includes(line));
      runs.push({
        repeat,
        lang,
        file,
        wallSec,
        aiRequests: trace.modelRequests > 0 ? trace.modelRequests : stats.aiRequests,
        toolCalls: Object.values(requestsByTool).reduce((sum, calls) => sum + calls, 0),
        tokensIn: stats.tokensIn,
        tokensOut: stats.tokensOut,
        expectedLeftOut: split ? pack.split.leftOut : null,
        ...(state
          ? readCheck(state, entries, sentences)
          : {
              sentencesMarked: 0,
              entriesJudged: 0,
              entriesLeftOut: 0,
              sentencesLeftOut: 0,
              sentencesSent: 0,
              entriesSent: 0,
            }),
        errors,
      });
    }
  }
  return runs;
}

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

export function renderCheckReferencesMarkdown(report: CheckReferencesReport): string {
  const cells = report.langs.flatMap((lang) =>
    FILES.map((file) => ({
      lang,
      file,
      runs: report.runs.filter((run) => run.lang === lang && run.file === file),
    })),
  );
  return [
    `# File Check with a reference list — ${report.title} (\`${report.program}\`)`,
    "",
    `Host: ${report.host}${report.dryRun ? " (dry run)" : ""} · repeats: ${report.repeats} · ${report.startedAt} → ${report.finishedAt}`,
    "",
    "## Medians",
    "",
    "| Lang | File | Seconds | AI requests | Tool calls | Sentences marked | Entries judged | Entries left out | Expected left out | Sentences left out | Sentences sent | Entries sent |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...cells.map(
      ({ lang, file, runs }) =>
        `| ${lang} | ${file} | ${median(runs.map((run) => run.wallSec)).toFixed(1)} | ${median(runs.map((run) => run.aiRequests))} | ${median(runs.map((run) => run.toolCalls))} | ${median(runs.map((run) => run.sentencesMarked))} | ${median(runs.map((run) => run.entriesJudged))} | ${median(runs.map((run) => run.entriesLeftOut))} | ${runs[0]?.expectedLeftOut ?? "—"} | ${median(runs.map((run) => run.sentencesLeftOut))} | ${median(runs.map((run) => run.sentencesSent))} | ${median(runs.map((run) => run.entriesSent))} |`,
    ),
    "",
    "## Runs",
    "",
    "| Repeat | Lang | File | Seconds | AI requests | Tool calls | Tokens in | Tokens out | Marked | Judged | Left out | Sentences left out | Sentences sent | Entries sent | Errors |",
    "|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|",
    ...report.runs.map(
      (run) =>
        `| ${run.repeat} | ${run.lang} | ${run.file} | ${run.wallSec} | ${run.aiRequests} | ${run.toolCalls} | ${run.tokensIn ?? "—"} | ${run.tokensOut ?? "—"} | ${run.sentencesMarked} | ${run.entriesJudged} | ${run.entriesLeftOut} | ${run.sentencesLeftOut} | ${run.sentencesSent} | ${run.entriesSent} | ${run.errors.join("; ") || "—"} |`,
    ),
    "",
  ].join("\n");
}
