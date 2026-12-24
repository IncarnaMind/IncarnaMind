/**
 * A file's reference list kept out of its Check (#4244), as the tests drive it: a file checked on
 * the User's own Claude Code, or a Note made from a handed-over file checked in its conversation,
 * the scripted runner standing in for the model and answering each page's question about the list.
 */
import type { JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { expect } from "vitest";
import type * as Y from "yjs";
import type { UsageDataSender, UsageEventMessage } from "../../src/core/adapters";
import { MIND_SETTINGS_FIELD, type NoteTurnEvent, type OwnAiCheckEnd } from "../../src/core/api";
import { listBlocksOf } from "../../src/core/referenceChecks/list";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { sentencesToCheck } from "../../src/renderer/src/editor/healthCounts";
import { referencesLeftOutOf } from "../../src/renderer/src/editor/referencesLeftOut";
import { mindCheckOf } from "../../src/shared/mindCheck";
import {
  readReferenceAnswers,
  referenceCandidatesOf,
  referencesToSend,
} from "../../src/shared/referenceEntries";
import { writeVerification } from "../../src/shared/verification";
import { startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { connectToFileCheck } from "./fileChecks";
import { connectToMind, type MindClient } from "./mindClient";
import { readMind, writeMind } from "./minds";
import { type Agent, type RunRequest, runner } from "./ownRunShared";
import { startReferenceServices } from "./referenceServices";
import { shapeOf } from "./transcript";

export interface Asked {
  b: number;
  text: string;
}
export interface Page {
  task?: string;
  sentences?: { n: number; text: string }[];
  references?: Asked[];
  left?: number;
  /** What a report says to do next, when it hands on no page. */
  next?: string | null;
  /** What a page of rules alone says to do for its next sentence, too long to come with them. */
  more?: string;
}
/** The model's answer to the Blocks a page asks about, given when it settles. */
export type Answer = (asked: readonly Asked[]) => unknown;

/** A careful reader's answer: the Blocks that cite a work, not those that say something. */
export const reader = (asked: readonly Asked[]): number[] =>
  asked.filter(({ text }) => /^\[\d+\]|\(\d{4}\)\.|\[[JM]\]/.test(text)).map(({ b }) => b);
/** A model that names every Block it is asked about, whatever it says. */
export const every = (asked: readonly Asked[]): number[] => asked.map(({ b }) => b);

export const LOG = "# Harbour log\n\nBerth 1 handled 511 vessels in 2025.\n";
export const PROSE = [
  "Berth 1 handled 511 vessels in 2025.",
  "Dredging at Berth 2 finished in May.",
];
export const ALDRIDGE =
  "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.";
export const BHATIA = "[2] Bhatia, B. (2004). Harbour Dredging Survey. Ocean Journal, 8(1), 10-22.";
export const COLE =
  "[3] Cole, M. (2019). Widgets and the tide. Journal of Maritime Studies, 3(2), 5-9.";
export const ZH = [
  "[1] 张三, 李四. 海岸小部件的分布研究[J]. 海洋科学, 2019, 12(3): 1-10.",
  "[2] 王五. 小部件与潮汐[M]. 北京: 海洋出版社, 2020.",
  "[3] 赵六. 青港岸电设备调查[J]. 港口工程, 2021, 5(1): 20-28.",
] as const;
export const ZH_PROSE = ["青港 2025 年接待了 511 艘船舶。", "二号泊位的疏浚已于五月完成。"];

/** One sentence of about `bytes` bytes: the vessels `berth` handled, named one after another. */
export function longSentence(bytes: number, berth = 1): string {
  const names: string[] = [];
  while (names.join(", ").length < bytes) names.push(`the Aster ${names.length + 1}`);
  return `Berth ${berth} handled ${names.length} vessels in 2025, among them ${names.join(", ")}.`;
}

/** What a check's runs were given: every call, the Blocks asked about and the sentences drawn. */
export interface Seen {
  steps: unknown[];
  asked: string[];
  drawn: string[];
  /** Whether the runs from now on ask for every sentence again. */
  again?: boolean;
}

const newSeen = (): Seen => ({ steps: [], asked: [], drawn: [] });

/**
 * Answers a check's pages as a model does: each sentence "not found", each question about the list
 * with `answer`, and a page that gives no sentence, or a report that hands on none, while some are
 * left is followed by a call for the next; `nothingToCheck` says which make no claim. With `leave`, it walks away after its first page, its
 * answer made but reporting nothing.
 */
async function answerPages(
  agent: Agent,
  mindId: string,
  answer: Answer,
  seen: Seen,
  leave = false,
  nothingToCheck: (text: string) => boolean = () => false,
): Promise<void> {
  const take = async (name: string, args: Record<string, unknown>) => {
    const result = (await agent.callTool({ name, arguments: args })) as {
      structuredContent?: unknown;
      content?: { text?: string }[];
    };
    seen.steps.push({ name, ...shapeOf(result), text: result.content?.[0]?.text ?? "" });
    return (result.structuredContent ?? {}) as Page;
  };
  const again = seen.again === true && { again: true };
  let page = await take("check_mind_yourself", { mindId, ...again });
  for (let round = 0; round < 40; round += 1) {
    const sentences = page.sentences ?? [];
    if (sentences.length === 0) {
      if ((page.left ?? 0) === 0 && !page.next && !page.more) return;
      page = await take("check_mind_yourself", {
        mindId,
        ...again,
        ...(page.more && page.task && { task: page.task }),
      });
      continue;
    }
    if (!page.task) return;
    seen.drawn.push(...sentences.map(({ text }) => text));
    seen.asked.push(...(page.references ?? []).map(({ text }) => text));
    const references = page.references && (await answer(page.references));
    if (leave) return;
    page = await take("report_check", {
      mindId,
      task: page.task,
      results: sentences.map(({ n, text }) =>
        nothingToCheck(text)
          ? { n, verdict: "nothing to check" }
          : { n, verdict: "not found", explanation: "The Documents don't say." },
      ),
      ...(references !== undefined && { references }),
    });
  }
}

/**
 * How a check's first run ends after its first page, answering nothing: it walks away, it fails,
 * or it runs on until the User stops it.
 */
export type Unanswered = "leave" | "fail" | "stop";

/** The Note a run's prompt names, whether it checks a file or a Note's conversation asked. */
const mindIdIn = (request: RunRequest) => request.prompt.match(/mindId: ([\w:-]+)/)?.[1] ?? "";

/**
 * The Harbour log in "Coast", Claude Code or `program` connected to it, and a User with no model set up unless
 * `modelSetUp`; with `propose`, Claude Code may write in Notes, as a Note's conversation needs, and
 * each run ends saying `reply`, the first as `unanswered` says when given. With `usage`, the User
 * shares usage data, each event kept there.
 */
async function harbour(
  answer: Answer,
  {
    apart = 0,
    unanswered,
    propose = false,
    reply = "",
    modelSetUp = false,
    usage,
    lookup,
    program = "claude-code",
    rulesOnPages,
    nothingToCheck,
  }: {
    nothingToCheck?: ((text: string) => boolean) | undefined;
    rulesOnPages?: boolean | undefined;
    program?: "claude-code" | "codex" | undefined;
    /** The base URL the reference check's services answer at: the local stand-in. */
    lookup?: string | undefined;
    apart?: number;
    unanswered?: Unanswered | undefined;
    propose?: boolean;
    reply?: string;
    modelSetUp?: boolean;
    usage?: UsageEventMessage[] | undefined;
  } = {},
) {
  const seen = newSeen();
  let started = 0;
  let stopIt: () => Promise<void> = async () => undefined;
  const own = runner(
    async (agent, request) => {
      const first = started++ === 0;
      if (!first && apart > 0) await new Promise((resolve) => setTimeout(resolve, apart));
      const end = first ? unanswered : undefined;
      await answerPages(agent, mindIdIn(request), answer, seen, end !== undefined, nothingToCheck);
      if (end === "fail") return { kind: "failed", reason: "stalled" };
      if (end === "stop") {
        const stopped = new Promise((resolve) => {
          request.signal.addEventListener("abort", resolve, { once: true });
        });
        await stopIt();
        await stopped;
      }
      return { kind: "finished", reply: end === undefined ? reply : "" };
    },
    { rulesOnPages },
  );
  const usageData: UsageDataSender | undefined = usage && {
    service: { id: "https://analytics.example.com", name: "Analytics" },
    testerBuild: false,
    appVersion: "1.2.3",
    setEnabled: () => undefined,
    capture: (message) => {
      usage.push(message);
    },
    captureOnce: () => undefined,
  };
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: own.adapter,
      ...(usageData && { usageData }),
      ...(lookup && { referenceLookup: { crossref: lookup, arxiv: lookup, openalex: lookup } }),
    },
    { modelSetUp },
  );
  if (usage) await core.updatePrivacySettings({ usageData: true });
  const sources = await createSourceFolder();
  const [log] = await addAndProcess(core, [await writeSourceFile(sources, "Harbour log.md", LOG)]);
  if (!log) throw new Error("The log wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(log.id, coast.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: program === "codex" ? "Codex" : "Claude Code",
    client: program,
    folderIds: [coast.id],
    propose,
  });
  /** How the User stops the first run when it waits to be stopped. */
  const stopWith = (stop: () => Promise<void>) => {
    stopIt = stop;
  };
  return { core, coast, sources, seen, own, stopWith };
}

/** What a Note's or file's check left: the card's count, the sentences it counts and the marks. */
export function countsOf(client: Pick<MindClient, "doc" | "blocks">) {
  const root = readMind(client);
  const skipped = mindCheckOf(client.doc)?.skipped ?? [];
  const { references, withheld } = referencesToSend(
    referenceCandidatesOf(listBlocksOf(client.blocks)),
    readReferenceAnswers(client.doc),
  );
  return {
    leftOut: referencesLeftOutOf(root, skipped),
    /** The lines the card says may be references and aren't sent: those the model didn't answer about. */
    withheld,
    /** The entries Check references would send. */
    toSend: references.map(({ text }) => text),
    /** The sentences the card counts, those the check left out aside, with no mark shown. */
    counted: sentencesToCheck(EditorState.create({ doc: root }), new Set(skipped)).map(
      ({ text }) => text,
    ),
    marked: claimSpans(root, null).map(({ sentence }) => sentence.text),
  };
}

/**
 * Checks a file of `paragraphs` on the User's own Claude Code, or `program` (Codex keeps a page at
 * 32,000 bytes, #3948), answering each page's question with `answer`;
 * with `apart`, each run after the first starts that many milliseconds late, and with `leave`, the
 * first run walks away after its first page. With `lookUp`, the User then presses Check references,
 * the services the local stand-in, which knows no work.
 */
export async function checkFile(
  paragraphs: readonly string[],
  answer: Answer = reader,
  {
    apart = 0,
    leave = false,
    lookUp = false,
    program,
    rulesOnPages,
    nothingToCheck,
  }: {
    nothingToCheck?: (text: string) => boolean;
    apart?: number;
    leave?: boolean;
    lookUp?: boolean;
    program?: "codex";
    rulesOnPages?: boolean;
  } = {},
) {
  const services = lookUp ? await startReferenceServices({ works: [] }) : null;
  const { core, coast, sources, seen, own } = await harbour(answer, {
    apart,
    ...(leave && { unanswered: "leave" as const }),
    lookup: services?.url,
    program,
    rulesOnPages,
    nothingToCheck,
  });
  const [report] = await addAndProcess(core, [
    await writeSourceFile(sources, "Report.md", `${paragraphs.join("\n\n")}\n`),
  ]);
  if (!report) throw new Error("The report wasn't added.");
  await core.assignDocumentGroup(report.id, coast.id);
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  try {
    expect(await core.checkItem({ item: { kind: "file", documentId: report.id } })).toMatchObject({
      kind: "own-ai",
    });
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(0);
    const client = await connectToFileCheck(core, report.id);
    await client.settled();
    const { leftOut, counted, marked, withheld, toSend } = countsOf(client);
    const looked = services ? await core.checkReferences(ends[0]?.mindId ?? "") : null;
    /** The paragraphs, headings aside, a sentence of which the model judged or carries a mark. */
    const judged = (texts: readonly string[]) =>
      paragraphs.filter(
        (paragraph) => !paragraph.startsWith("#") && texts.some((text) => paragraph.includes(text)),
      );
    return {
      end: ends[0],
      runs: own.runs.length,
      steps: seen.steps,
      record: mindCheckOf(client.doc),
      asked: seen.asked,
      drawn: seen.drawn,
      checked: judged(seen.drawn),
      marked: judged(marked),
      leftOut,
      counted,
      withheld,
      toSend,
      /** The entries the reference check listed, as the User sees them. */
      lookedUp:
        looked?.kind === "checked" ? looked.references.map(({ reference }) => reference) : [],
      /** Every request the services received, its words decoded. */
      sent: (services?.requests ?? []).map(({ path }) =>
        decodeURIComponent(path.replace(/\+/g, " ")),
      ),
    };
  } finally {
    core.close();
    await services?.close();
  }
}

/**
 * A Note made from a handed-over file, of `blocks`, in "Coast", for its conversation to check on
 * the User's own Claude Code, each question about its list answered with `answer`; with
 * `modelSetUp`, the User has a model of their own set up too, with `unanswered` the first run ends
 * so, and with `usage` the User shares usage data, each event kept there.
 */
export async function handedNote(
  blocks: readonly JSONContent[],
  answer: Answer = every,
  {
    modelSetUp = false,
    unanswered,
    usage,
  }: { modelSetUp?: boolean; unanswered?: Unanswered; usage?: UsageEventMessage[] } = {},
) {
  const { core, coast, seen, own, stopWith } = await harbour(answer, {
    propose: true,
    reply: "Checked.",
    modelSetUp,
    unanswered,
    usage,
  });
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  const { id: mindId } = await core.createMind({ title: "Harbour report", folderId: coast.id });
  const client = await connectToMind(core, mindId);
  writeMind(client, [...blocks]);
  client.doc.transact(() => {
    writeVerification(client.doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "harbour-report",
      documentName: "Harbour report.docx",
      pages: Object.fromEntries(blocks.map((block) => [String(block.attrs?.id), 1])),
      claims: null,
      comments: false,
    });
  });
  await client.settled();
  const turns: NoteTurnEvent[] = [];
  let conversationId = "";
  core.on("agents.noteTurn", (turn) => {
    conversationId = turn.conversationId;
    if (turn.state !== "working") turns.push(turn);
  });
  stopWith(() => core.stopInNote(conversationId));
  return {
    core,
    client,
    mindId,
    seen,
    runs: () => own.runs.length,
    /** Asks the Note's conversation to check it, and waits for the turn to end. */
    async ask(): Promise<NoteTurnEvent | undefined> {
      const before = turns.length;
      expect(await core.askInNote({ mindId, words: "Check this Note." })).toMatchObject({
        kind: "started",
      });
      await expect.poll(() => turns.length, { timeout: 60_000 }).toBeGreaterThan(before);
      await client.settled();
      return turns.at(-1);
    },
    /** Changes the Note's Blocks in place, as the User's edits in the editor do. */
    async change(edit: (blocks: Y.XmlFragment) => void) {
      client.doc.transact(() => edit(client.blocks));
      await client.settled();
    },
    counts: () => countsOf(client),
    close() {
      client.doc.destroy();
      core.close();
    },
  };
}
