/** A Word file checked by a scripted Claude Code, as the app checks one, for the tests of its results. */
import { expect } from "vitest";
import type { Core } from "../../src/core";
import { checkedSentences } from "../../src/core/answers/checks/sentences";
import type { GivenWorking, SumGap } from "../../src/core/answers/checks/tableTotals";
import type { CheckItem, ClaimChange, OwnAiCheckEnd } from "../../src/core/api";
import { readNoteState } from "../../src/renderer/src/noteState";
import { startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import type { TestAdapters } from "./core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { connectToFileCheck, type FileCheckClient } from "./fileChecks";
import type { MindClient } from "./mindClient";
import { type Agent, called, type Given, mindIdOf, type RunRequest, runner } from "./ownRunShared";

/** A verdict on a sentence, given the lines it stands under; for one with corrected words, those. */
export type Verdict = (
  text: string,
  n: number,
  above: string,
) => string | { verdict: string; change: ClaimChange };
interface Asked {
  sentences: string[];
  /** Each sentence as the request gave it, with its table's row. */
  given: {
    text: string;
    row?: string;
    column?: string;
    headers?: string;
    rowLine?: string;
    takesOnly?: string[];
    cell?: string;
    rowText?: string;
    sums?: SumGap[];
    workings?: GivenWorking[];
    links?: { on: string; document: string }[];
  }[];
  passages: string[];
  /** The Documents whose Passages each sentence came with, in their order. */
  documents: Record<string, string[]>;
  /** How each part of a check said its text begins and ends. */
  textEnds: Given["textEnds"][];
  /** What each sentence was given of the clauses it names. */
  clauses: Record<string, string[] | undefined>;
  /** What each number the sentences cite was said to stand for. */
  numbers: Record<number, string>;
  /** The lines of a reference list it was asked about. */
  references: string[];
  /** What each page said of how to judge. */
  how: string[];
}

/**
 * Claude Code as it checks: each sentence it is given by `verdict`, cited to a Passage it came with.
 * It ends without a word on a sentence whose verdict is "unread".
 */
const checkingBy =
  (verdict: Verdict, asked: Asked) => async (agent: Agent, request: RunRequest) => {
    const mindId = mindIdOf(request);
    let { given } = await called(agent, "check_mind_yourself", { mindId });
    const inBoth = (given.how ?? "").includes("The Documents are in");
    while (given.task && (given.sentences ?? []).length > 0) {
      asked.sentences.push(...(given.sentences ?? []).map(({ text }) => text));
      for (const {
        text,
        row,
        column,
        frame,
        takesOnly,
        cell,
        rowText,
        sums,
        workings,
        links,
      } of given.sentences ?? []) {
        const known = given.frames?.find(({ id }) => id === frame);
        const { headers, rowLine } = known ?? { headers: undefined, rowLine: undefined };
        asked.given.push({
          text,
          ...(row && { row }),
          ...(column && { column }),
          ...(headers && { headers }),
          ...(rowLine && { rowLine }),
          ...(takesOnly && { takesOnly }),
          ...(cell && { cell }),
          ...(rowText && { rowText }),
          ...(sums && { sums }),
          ...(workings && { workings }),
          ...(links && { links }),
        });
      }
      asked.textEnds.push(given.textEnds);
      for (const { text, clauses, passages = [] } of given.sentences ?? []) {
        asked.clauses[text] = clauses;
        asked.documents[text] = passages.flatMap((ref) =>
          (given.passages ?? []).filter((each) => each.ref === ref).map(({ document }) => document),
        );
      }
      for (const { number, entry } of given.citedNumbers ?? []) asked.numbers[number] = entry;
      asked.references.push(...(given.references ?? []).map(({ text }) => text));
      asked.how.push(given.how ?? "");
      asked.passages.push(...(given.passages ?? []).map(({ text }) => text));
      const handleFor = (refs: readonly string[] = []) =>
        (given.passages ?? [])
          .filter(({ ref }) => refs.includes(ref))
          .flatMap(({ text }) => text.match(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]\s]+\]/gu) ?? [])
          .slice(0, 1);
      // A "not found" waits for a search in each language of the Documents (#5036).
      for (const query of inBoth ? ["harbour ferry", "港口 渡轮"] : [])
        await called(agent, "search", { query });
      const reported = await called(agent, "report_check", {
        mindId,
        task: given.task,
        results: (given.sentences ?? []).flatMap(({ n, text, frame, passages }) => {
          const { above = "" } = given.frames?.find(({ id }) => id === frame) ?? {};
          const judged = verdict(text, n, above);
          const { verdict: said, change } =
            typeof judged === "string" ? { verdict: judged, change: null } : judged;
          if (said === "unread") return [];
          const cites = ["supported", "contradicted"].includes(said) ? handleFor(passages) : null;
          return {
            n,
            verdict: cites?.length === 0 ? "not found" : said,
            cites: cites ?? [],
            ...(change && { change }),
          };
        }),
      });
      if (reported.refused) throw new Error(reported.text);
      given = reported.given;
      if (given.sentences?.every(({ text, n }) => verdict(text, n, "") === "unread")) break;
    }
    return { kind: "finished", reply: "" } as const;
  };

/** The runs of a check one after another: side by side, which run takes which lines is a race. */
function inTurn(act: ReturnType<typeof checkingBy>): typeof act {
  let last: Promise<unknown> = Promise.resolve();
  return (agent, request) => {
    const run = last.then(() => act(agent, request));
    last = run.catch(() => undefined);
    return run;
  };
}

/** A core whose Claude Code answers each line by `verdict`, on the data an earlier one left. */
export async function checkingCore(
  verdict: Verdict,
  dataDir?: string,
  {
    now,
    oneRunAtATime = false,
    webPages,
  }: { now?: () => Date; oneRunAtATime?: boolean; webPages?: TestAdapters["webPages"] } = {},
) {
  const asked: Asked = {
    sentences: [],
    given: [],
    passages: [],
    documents: {},
    textEnds: [],
    clauses: {},
    numbers: {},
    references: [],
    how: [],
  };
  const check = checkingBy(verdict, asked);
  const own = runner(oneRunAtATime ? inTurn(check) : check);
  const started = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: own.adapter, ...(now && { now }), ...(webPages && { webPages }) },
    { modelSetUp: false, ...(dataDir !== undefined && { dataDir }) },
  );
  const { core } = started;
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const press = async (item: CheckItem, again = false) => {
    const before = ends.length;
    const start = await core.checkItem({ item, ...(again && { again }) });
    if (start.kind !== "own-ai") throw new Error(JSON.stringify(start));
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(before);
  };
  return { core, dataDir: started.dataDir, own, press, asked };
}

/**
 * A core with a Folder that holds `facts` and Claude Code connected, answering each line by `verdict`:
 * `checked` adds a file and checks it, `press` presses Check.
 */
export async function checkedFilesCore(
  facts: string,
  verdict: Verdict,
  options?: { oneRunAtATime?: boolean },
) {
  const { core, dataDir, own, press, asked } = await checkingCore(verdict, undefined, options);
  const files = await createSourceFolder();
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  const [source] = await addAndProcess(core, [
    await writeSourceFile(files, "Harbour facts.md", facts),
  ]);
  if (!source) throw new Error("The source wasn't added.");
  await core.assignDocumentGroup(source.id, coast.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [coast.id],
    propose: false,
  });
  const checked = async (path: string) => {
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The file wasn't added.");
    await core.assignDocumentGroup(document.id, coast.id);
    await press({ kind: "file", documentId: document.id });
    return {
      document,
      check: await connectToFileCheck(core, document.id),
      folderId: coast.id,
    };
  };
  return { core, dataDir, files, coast, own, checked, press, asked };
}

/** Each checked sentence with its result. */
export const resultsIn = ({ blocks }: Pick<MindClient, "blocks">) =>
  checkedSentences(blocks).map(({ sentence, check: { judgedWith: _basis, ...check } }) => ({
    sentence,
    check,
  }));

/** A file's or a Note's check as its card counts it. */
export async function countsOf(
  core: Core,
  client: MindClient | FileCheckClient,
  targetId: string,
  folderId: string,
) {
  await client.settled();
  const { state, health } = readNoteState({
    doc: client.doc,
    cellFigures: [],
    footing: [],
    judged: (await core.judgedWithNow(targetId)).lines,
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId,
  });
  // What the check left out, a heading among them: counted for the log alone, never shown.
  const { skipped: _leftOut, ...counts } = health;
  return { state, health: counts };
}
