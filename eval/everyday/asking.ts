/**
 * Asking an everyday request through the core, as the assistant does, and
 * holding its Answer to the guards in ./checks: what `npm run eval:everyday`
 * runs for each request, and what other evaluations that ask the assistant
 * the same way reuse. Also the Documents the requests are asked over.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { vi } from "vitest";
import * as Y from "yjs";
import {
  type AnswerUsage,
  type AskedQuote,
  BLOCK_ID_ATTRIBUTE,
  type ChatModelChoice,
  CITATION_NODE,
  type ConversationAnswer,
  type Core,
  MIND_CONTENT_FIELD,
  type MindFocus,
  messageReference,
} from "../../src/core";
import { type ChangeStates, toolRecordLines } from "../../src/core/answers/toolRecord";
import { plainText } from "../../src/core/mindText";
import type { createAiSdkChatModel } from "../../src/core/providers/models";
import { pageBlocks } from "../../src/shared/answerBlocks";
import { appliedAsAsked } from "../../src/shared/askedChanges";
import { namesOneOf, sourcesAsText } from "../../src/shared/namedSources";
import { mindName } from "../../src/shared/naming";
import { resolveProposals } from "../../src/shared/proposals";
import { queryDatabase } from "../../tests/helpers/core";
import { connectToMind } from "../../tests/helpers/mindClient";
import { heading, note, writeMind } from "../../tests/helpers/minds";
import { paragraph, wordFile } from "../../tests/helpers/word";
import { importWordBytes } from "../../tests/helpers/wordMinds";
import { type CitingRecord, type CitingWatch, citingRecord } from "../lib/citingRecord";
import type { ChatSettings, readConfig } from "../lib/config";
import type { EvalDocument } from "../lib/evaluationSet";
import type { Library } from "../lib/library";
import type { Log } from "../lib/log";
import type { Hear } from "../lib/tokens";
import { type WrittenSentence, writtenSentences } from "../lib/writtenSentences";
import type { EverydayCase } from "./cases";
import {
  documentsCovered,
  givenToMindsOf,
  pointersIn,
  type RequestFailure,
  type RequestOutcome,
  readsLonger,
  requestFailures,
  rewrittenLater,
} from "./checks";
import { DATED_TEXTS } from "./dated";
import { citedClaims } from "./dates";
import { type Decision, decisionInput, type Forcing, type Route } from "./decisions";
import { FILLED, judgeClaims, judgeDocumentAbsence, judgeToolClaims } from "./judge";
import type { Asks, ReaskWatch } from "./reasks";
import { checkCitedSentences, type SentenceSupport } from "./support";

const ROOT = resolve(__dirname, "../..");

/** A request as `runCase` asks it: which Documents it is asked over is the caller's. */
export type AskedRequest = Omit<EverydayCase, "library">;

/** A public file the evaluation fetches once into the cache, checked against its SHA-256. */
interface FetchedFile {
  key: string;
  url: string;
  file: string;
  sha256: string;
}

/** The two arXiv papers of the owner's own conversation. */
export const PAPERS: readonly FetchedFile[] = [
  {
    key: "graphst",
    url: "https://arxiv.org/pdf/2306.10683v1",
    file: "2306.10683v1.pdf",
    sha256: "295ffa4d0840a1956ea4094473978b01d4e2fb00299eb7fde9e45a300d4958db",
  },
  {
    key: "tutorial",
    url: "https://arxiv.org/pdf/1609.04846v1",
    file: "A Tutorial about Random Neural Networks in Supervised Learning.pdf",
    sha256: "41799311b54eb75bee7011f6d6210cd14a8e3517bf79686dd9acd40569598cfa",
  },
];

/** The State Administration of Foreign Exchange's table of official reserve assets, in Chinese and English, whose cells give the figures of a difference (#1444). */
export const RESERVES: readonly FetchedFile[] = [
  {
    key: "reserves",
    url: "https://www.safe.gov.cn/safe/file/file/20261007/ce2e1161712644ecb5337cb5cf64dcc4.xlsx",
    file: "官方储备资产（2026年）.xlsx",
    sha256: "1d572c50679ca8e6f5bad9f21231986a2d9e61aaf6835117840e19bf9710208b",
  },
];

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A request whose Answer takes longer is stopped and counted as failed. */
export const ANSWER_TIMEOUT_MS = 5 * 60_000;

/** How long the Answer panel's check of an Answer's sentences is waited for once the Answer ends. */
const JUDGEMENT_TIMEOUT_MS = 5 * 60_000;

async function fetchChecked(
  cacheDir: string,
  files: readonly FetchedFile[],
  log: Log,
  pauseMs: number,
): Promise<EvalDocument[]> {
  const folder = join(cacheDir, "everyday");
  await mkdir(folder, { recursive: true });
  const documents: EvalDocument[] = [];
  for (const wanted of files) {
    const path = join(folder, wanted.file);
    if (!existsSync(path) || sha256(await readFile(path)) !== wanted.sha256) {
      log(`Fetching ${wanted.url}`);
      await new Promise((done) => setTimeout(done, pauseMs));
      const response = await fetch(wanted.url, {
        headers: { "User-Agent": "IncarnaMind document evaluation" },
      });
      if (!response.ok) throw new Error(`${wanted.url} answered HTTP ${response.status}.`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (sha256(bytes) !== wanted.sha256)
        throw new Error(`${wanted.url} isn't the file expected.`);
      await writeFile(`${path}.partial`, bytes);
      await rename(`${path}.partial`, path);
    }
    documents.push({ key: wanted.key, path });
  }
  return documents;
}

/** arXiv asks for one request every three seconds. */
export const fetchPapers = (cacheDir: string, log: Log) =>
  fetchChecked(cacheDir, PAPERS, log, 3_000);

export const fetchReserves = (cacheDir: string, log: Log) =>
  fetchChecked(cacheDir, RESERVES, log, 0);

export async function reports(): Promise<EvalDocument[]> {
  const folder = join(ROOT, "eval", "data");
  const realFolder = join(folder, "real");
  const pdfsIn = async (directory: string) =>
    (await readdir(directory))
      .filter((name) => name.endsWith(".pdf"))
      .map((name) => ({ key: name, path: join(directory, name) }));
  return [...(await pdfsIn(folder)), ...(await pdfsIn(realFolder))];
}

export interface CaseResult {
  id: string;
  language: "en" | "zh-CN";
  request: string;
  model: string;
  failures: RequestFailure[];
  /** The sentences the judge found claiming the Documents lack the requested figure. */
  absenceSentences?: readonly string[];
  /** Sentences the judge read as a passive check or calculation that no call ran (#1796): counted, not failed. */
  toolPassive?: string[];
  reply: string;
  page: string;
  /** Sentences of what the calls gave that the model's edit_mind or the app's own check changed after the guard, what the Mind holds now, and whether it only took words out. */
  rewritten: ReturnType<typeof rewrittenLater>;
  /** Calls that copied the last Answer into a Mind (`answer: true`). */
  copies: number;
  /** What the calls gave to write into Minds, and each Block of the Minds' text that changed, as written (#3462). */
  given: string[];
  writtenInMinds: string[];
  pointersLeft: number;
  calls: string[];
  /** The Mind's Blocks that changed, as they read before and once its changes are accepted. */
  changes: { block: number; before: string; after: string }[];
  seconds: number;
  /** From the start to the last Answer's end, before it is checked. */
  answeredSeconds: number;
  /** From the request to its Answer's end, with no wait for any check: null when it was never asked. */
  repliedSeconds: number | null;
  /**
   * From the request to the end of the last request a check of what its Answer wrote sent, the
   * same on main and on a head that checks after the reply: null when nothing it wrote was checked.
   */
  checkEndedSeconds: number | null;
  /** From the request to its check's first request, as `checkEndedSeconds` reads them: null when none. */
  checkStartedSeconds: number | null;
  /** From the request to when what it wrote landed in the Note the User was in: null when nothing did. */
  landedSeconds: number | null;
  /**
   * Each sentence its writes added, in the Note's order, and what its check's mark says, with when
   * the mark was set in seconds from the request: the same on main and on a head that checks after
   * the reply.
   */
  written: (Omit<WrittenSentence, "checkedAt"> & { markedSeconds: number | null })[];
  /** Each request a check of what it wrote sent, in seconds from the request. */
  checkRequests: CheckRequest[];
  error: string | null;
  /** The Answers' tokens, its earlier requests' included (not Edit with AI's or the judge's). */
  usage: AnswerUsage;
  /** The markers the app took out of its Answers because no Citation backed them. */
  droppedMarkers: number;
  /** How often the app asked the model inside this Answer: again, and once for Citations. */
  asks: Asks;
  /** A research request: each cited sentence of the reply, as the app's own check judged it; null for the others. */
  support: SentenceSupport[] | null;
  /** What a replay of its citing step needs (#3059); absent when its requests weren't watched. */
  citing?: CitingRecord;
  /** A summary: its sentences outside headings that make a claim, and how many carry a Citation; null for the others. */
  claims: { claims: number; cited: number } | null;
  /** Asked about every Document in scope: what it did with each (`documentsCovered`). */
  covered?: ReturnType<typeof documentsCovered>;
  /** Arm C (./decisions): what the decision model chose for the request, and how many of its model requests were forced; absent in arms A and B. */
  decision?: { choice: Route; confidence: number; forced: number };
}

/**
 * Asks in the assistant and resolves with the Answer as stored once it has ended. When it asks
 * the User which (ask_user), the option naming `choose` is chosen; without one, the User reads
 * the question and the Answer waits for them, so it is stopped there and `stopped` is told.
 */
export async function ask(
  core: Core,
  input: {
    text: string;
    mindId: string | null;
    conversationId: string | null;
    focus: MindFocus | null;
    onScreen?: string[];
    quotes?: AskedQuote[];
  },
  {
    choose,
    stopped,
    replied,
  }: { choose?: string; stopped?: () => void; replied?: (at: number) => void } = {},
): Promise<ConversationAnswer> {
  const asked = await core.askInConversation(input);
  if (!asked.asked) throw new Error(`Not asked: ${JSON.stringify(asked)}`);
  const answering = core.on("question.asked", (request) => {
    if (request.answerId !== asked.answerId) return;
    const wanted = choose?.toLocaleLowerCase();
    // An option named exactly that comes first: "Project plan" isn't "Project plan (draft)".
    const option = wanted
      ? (request.question.options.find((each) => each.label.toLocaleLowerCase() === wanted) ??
        request.question.options.find((each) =>
          `${each.label} ${each.description}`.toLocaleLowerCase().includes(wanted),
        ))
      : undefined;
    if (option) {
      void core.answerUserQuestion(request.requestId, {
        skipped: false,
        chosen: [option.label],
        wrote: null,
      });
      return;
    }
    stopped?.();
    void core.stopConversationAnswer({
      conversationId: asked.conversation.id,
      answerId: asked.answerId,
    });
  });
  try {
    return await answerOf(core, asked.conversation.id, asked.answerId, replied);
  } finally {
    answering();
  }
}

async function answerOf(
  core: Core,
  conversationId: string,
  answerId: string,
  replied?: (at: number) => void,
): Promise<ConversationAnswer> {
  const ended = await new Promise<boolean>((done) => {
    const timer = setTimeout(() => end(false), ANSWER_TIMEOUT_MS);
    const stops = [
      core.on("answer.finished", (event) => event.answerId === answerId && end(true)),
      core.on("answer.failed", (event) => event.answerId === answerId && end(true)),
    ];
    function end(inTime: boolean) {
      clearTimeout(timer);
      for (const stop of stops) stop();
      if (inTime) replied?.(Date.now());
      done(inTime);
    }
  });
  if (!ended) {
    await core.stopConversationAnswer({ conversationId, answerId });
    throw new Error(`No Answer within ${ANSWER_TIMEOUT_MS / 60_000} minutes.`);
  }
  const { messages } = await core.getConversation(conversationId);
  const answer = messages.find((message) => message.id === answerId);
  if (answer?.kind !== "answer") throw new Error("No Answer was kept.");
  // What it wrote is checked after the reply (#2830): the request is over once that check is, so the
  // next one never runs beside it, and what is read of the Note is what the check left.
  const waiting = Date.now();
  const checked = await vi.waitFor(
    async () => {
      const { messages: now } = await core.getConversation(conversationId);
      const found = now.find((message) => message.id === answerId);
      if (found?.kind !== "answer") throw new Error("No Answer was kept.");
      if (found.toolCalls.some((call) => call.mindChange?.selfCheck?.running))
        throw new Error("What it wrote is still being checked.");
      return found;
    },
    { timeout: ANSWER_TIMEOUT_MS, interval: 200 },
  );
  console.log(
    `  waited ${((Date.now() - waiting) / 1000).toFixed(1)} s for what it wrote to be checked`,
  );
  return checked;
}

interface CheckRequest {
  startSeconds: number;
  endSeconds: number;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  outcome: string;
}

/**
 * The requests a check of what an Answer wrote sent since `since`, in seconds after it, from the
 * timings the core keeps (its `written-check` step on both arms), in the order they started.
 */
function checkRequestsSince(dataDir: string, since: number): CheckRequest[] {
  const rows = queryDatabase<{
    started_at: string;
    end_ms: number;
    model_id: string;
    input_tokens: number | null;
    output_tokens: number | null;
    outcome: string;
  }>(
    dataDir,
    "SELECT started_at, end_ms, model_id, input_tokens, output_tokens, outcome FROM ai_timings WHERE kind = 'model' AND step = 'written-check' AND started_at >= ? ORDER BY started_at",
    [new Date(since).toISOString()],
  );
  return rows.map((row) => {
    const start = Date.parse(row.started_at);
    return {
      startSeconds: (start - since) / 1000,
      endSeconds: (start + row.end_ms - since) / 1000,
      model: row.model_id,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      outcome: row.outcome,
    };
  });
}

/**
 * When a write first lands from now on, in ms since the epoch: the text of the Note in front
 * changes, or a Note none of `known` names appears. Null until one does.
 */
function landing(
  core: Core,
  doc: Y.Doc | null,
  known: ReadonlySet<string>,
): { at(): number | null; stop(): void } {
  const blocks = doc?.getXmlFragment(MIND_CONTENT_FIELD);
  const before = blocks?.toString();
  let at: number | null = null;
  const heard = () => {
    if (at === null && blocks && blocks.toString() !== before) at = Date.now();
  };
  doc?.on("update", heard);
  const made = core.on("minds.changed", (minds) => {
    if (at === null && minds.some((each) => !known.has(each.id))) at = Date.now();
  });
  return {
    at: () => at,
    stop: () => {
      doc?.off("update", heard);
      made();
    },
  };
}

/**
 * The Answer once the panel's own check of its cited sentences has ended (#2311): it starts as the
 * Answer ends, sends nothing the app doesn't send for every Answer, and writes each Citation's
 * result into the stored Answer. Waited for before the part-by-part checks, so none of its requests
 * is heard as theirs; past `JUDGEMENT_TIMEOUT_MS` the Answer is read as it stands.
 */
export async function judgedAnswer(
  core: Pick<Core, "on" | "getConversation">,
  answer: ConversationAnswer,
): Promise<ConversationAnswer> {
  const judging = (each: ConversationAnswer) =>
    each.citations.some((citation) => citation.check === "checking");
  if (!judging(answer)) return answer;
  let latest = answer;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ended = () => {};
  const done = new Promise<void>((resolve) => {
    ended = resolve;
    timer = setTimeout(resolve, JUDGEMENT_TIMEOUT_MS);
  });
  const stop = core.on("conversation.message", (message) => {
    if (message.kind !== "answer" || message.id !== answer.id) return;
    latest = message;
    if (!judging(message)) ended();
  });
  try {
    // It may have ended before this listened.
    const { messages } = await core.getConversation(answer.conversationId);
    const stored = messages.find((message) => message.id === answer.id);
    if (stored?.kind === "answer" && judging(latest)) latest = stored;
    if (judging(latest)) await done;
  } finally {
    clearTimeout(timer);
    stop();
  }
  return latest;
}

async function makeExample(core: Core, language: "en" | "zh-CN") {
  await core.updateSettings({ user: { language } });
  const { mindId, linkedFolderId } = await core.createExamples();
  await vi.waitFor(
    async () => {
      const documents = await core.listDocuments({ linkedFolderId });
      if (documents.length === 0 || documents.some((each) => each.status !== "ready")) {
        throw new Error("The example's Documents are still being read.");
      }
    },
    { timeout: 2 * 60_000, interval: 500 },
  );
  return { mindId };
}

export async function importWord(
  library: Pick<Library, "core" | "dataDir">,
  word: NonNullable<EverydayCase["word"]>,
) {
  const [title = "", ...body] = word.paragraphs;
  const folder = join(library.dataDir, "word");
  await mkdir(folder, { recursive: true });
  return importWordBytes(
    library.core,
    folder,
    wordFile({
      body: [paragraph(title, { style: "Title" }), ...body.map((each) => paragraph(each))].join(""),
    }),
    { name: word.name, origin: "own", addOriginal: true },
  );
}

/** The top-level Blocks that are headings: they name the text, which is what a follow-up changes. */
function headingIdsOf(doc: Y.Doc): Set<string> {
  return new Set(
    doc
      .getXmlFragment(MIND_CONTENT_FIELD)
      .toArray()
      .flatMap((block) =>
        block instanceof Y.XmlElement && block.nodeName === "heading"
          ? [String(block.getAttribute(BLOCK_ID_ATTRIBUTE))]
          : [],
      ),
  );
}

/** The top-level Blocks, by id, as they read once these requests' changes are accepted. */
function acceptedTexts(doc: Y.Doc, requests: ReadonlySet<string>): Map<string, string> {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  const blocks = copy.getXmlFragment(MIND_CONTENT_FIELD);
  copy.transact(() => resolveProposals(blocks, (ref) => requests.has(ref.request), "accept"));
  return new Map(
    blocks
      .toArray()
      .flatMap((block) =>
        block instanceof Y.XmlElement
          ? [[String(block.getAttribute(BLOCK_ID_ATTRIBUTE)), plainText(block)]]
          : [],
      ),
  );
}

function citedDocuments(doc: Y.Doc): string[] {
  const found: string[] = [];
  const visit = (element: Y.XmlElement | Y.XmlFragment) => {
    for (const child of element.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = child.getAttribute("documentId");
      if (child.nodeName === CITATION_NODE && typeof id === "string") found.push(id);
      visit(child);
    }
  };
  visit(doc.getXmlFragment(MIND_CONTENT_FIELD));
  return found;
}

/** The words a request asks about, cited where they were selected as the viewer cites them (#101). */
async function quoteOf(
  core: Core,
  scoped: readonly { id: string; name: string }[],
  { document, page, words }: NonNullable<EverydayCase["quote"]>,
): Promise<AskedQuote> {
  const found = scoped.find((each) => each.name === document);
  if (!found) throw new Error(`No Document “${document}” to select words in.`);
  const cited = await core.citeSelection({
    documentId: found.id,
    parts: [{ unit: page, text: words }],
  });
  if (cited.check !== "found") {
    throw new Error(`“${words}” isn't on p. ${page} of “${document}”: ${cited.checkReason}.`);
  }
  const { quote, pageFrom, pageTo, location } = cited;
  return { documentId: found.id, documentName: found.name, quote, pageFrom, pageTo, location };
}

export async function runCase(
  library: Pick<Library, "core" | "dataDir">,
  scoped: { id: string; name: string }[],
  judge: ReturnType<typeof createAiSdkChatModel>,
  model: string,
  each: AskedRequest,
  {
    watch,
    citing,
    checkModel = null,
    deciding,
    asking,
    calculates = false,
    hear,
  }: {
    /** Watches the app's own asks inside the Answer; none watched without it. */
    watch?: ReaskWatch;
    /** Watches the requests of the Answer's citing step, for its record; none kept without it. */
    citing?: CitingWatch;
    /** Called just before the request itself is asked, after the turns it follows. */
    asking?: () => void;
    /** The model the cited sentences are checked on; null: the default chat model. */
    checkModel?: ChatModelChoice | null;
    /** Arm C: decides each request first, and forces the chat model's requests as the decision says. */
    deciding?: { decide(text: string): Promise<Decision>; forcing: Forcing };
    /** The model is offered `calculate` (`ModelFacts.calculates`). */
    calculates?: boolean;
    /** Hears the cited sentences' checks' requests, for the record. */
    hear?: Hear;
  } = {},
): Promise<CaseResult> {
  const { core } = library;
  const started = Date.now();
  const usage: AnswerUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
  };
  let droppedMarkers = 0;
  const counting = core.on("answer.finished", (event) => {
    droppedMarkers += event.droppedMarkers;
    usage.inputTokens += event.usage.inputTokens;
    usage.outputTokens += event.usage.outputTokens;
    usage.cachedInputTokens += event.usage.cachedInputTokens;
    usage.cacheWriteTokens += event.usage.cacheWriteTokens;
  });
  const example = each.afterExample ? await makeExample(core, each.language) : null;
  const imported = each.word ? await importWord(library, each.word) : null;
  const mindId =
    imported?.mindId ??
    (each.inExample ? example?.mindId : null) ??
    (each.mind ? (await core.createMind({ title: each.mind.title })).id : null);
  const mind = mindId ? { id: mindId } : null;
  const client = imported?.client ?? (mind ? await connectToMind(core, mind.id) : null);
  if (client && each.mind) {
    writeMind(
      client,
      each.mind.blocks.map((line) =>
        line.startsWith("## ")
          ? heading(2, line.slice(3))
          : line.startsWith("# ")
            ? heading(1, line.slice(2))
            : note(line),
      ),
    );
    await client.settled();
  }
  const idsNow = () =>
    client
      ? client.blocks
          .toArray()
          .map((block) =>
            block instanceof Y.XmlElement ? String(block.getAttribute(BLOCK_ID_ATTRIBUTE)) : "",
          )
      : [];
  const onScreen = (each.onScreen ?? []).map((name) => {
    const found = scoped.find((document) => document.name === name);
    if (!found) throw new Error(`No Document “${name}” to open on screen.`);
    return found.id;
  });
  if (each.selectNote && mind && client) {
    const noted = await ask(core, {
      text: each.selectNote,
      mindId: mind.id,
      conversationId: null,
      focus: null,
    });
    await core.addToNote({
      mindId: mind.id,
      blocks: pageBlocks(noted),
      origin: { from: messageReference(noted.conversationId, noted.id), question: each.selectNote },
      model: noted.model,
    });
    await client.settled();
  }
  let ids = idsNow();
  let before = client ? acceptedTexts(client.doc, new Set()) : new Map<string, string>();
  const focus: MindFocus | null =
    (each.selectAll || each.selectNote) && client
      ? { selection: [...before.values()].join("\n\n"), blockIds: ids }
      : null;
  let conversationId: string | null = null;
  const earlierCalls: ConversationAnswer["toolCalls"] = [];
  let last: ConversationAnswer | null = null;
  const pageOf = (): "empty" | "text" | "none" =>
    client
      ? idsNow().length === 0 ||
        [...acceptedTexts(client.doc, new Set()).values()].every((text) => text.trim() === "")
        ? "empty"
        : "text"
      : "none";
  const asked: string[] = [];
  const decided: { last: Decision | null } = { last: null };
  const decideFirst = async (text: string) => {
    if (!deciding) return;
    decided.last = await deciding.decide(
      decisionInput({ request: text, page: pageOf(), earlier: asked }),
    );
    deciding.forcing.begin(decided.last);
  };

  for (const earlier of each.before ?? []) {
    const fromExample = each.beforeInExample === true;
    await decideFirst(earlier);
    asked.push(earlier);
    const answer = await ask(core, {
      text: earlier,
      mindId: (fromExample ? example?.mindId : mind?.id) ?? null,
      conversationId,
      focus: fromExample ? null : focus,
      onScreen,
    });
    conversationId = answer.conversationId;
    earlierCalls.push(...answer.toolCalls);
    last = answer;
  }
  // The window applies an Answer's asked changes at once with Undo; without it a follow-up reads
  // them waiting. Apply the before step's write first, so the follow-up sees the User's state.
  if (client && last && each.before?.length && each.expected.inPlace) {
    const asked = last.toolCalls.flatMap((call) =>
      call.mindChange ? [{ mindId: call.mindChange.mindId, request: call.mindChange.request }] : [],
    );
    const byMind = new Map<string, string[]>();
    for (const { mindId, request } of asked) {
      byMind.set(mindId, [...(byMind.get(mindId) ?? []), request]);
    }
    for (const [mindId, requests] of byMind) {
      await core.applyAskedChanges({ answerId: last.id, mindId, requests });
    }
    if (byMind.size > 0) await client.settled();
  }
  let addedBlocks: number[] | undefined;
  if (each.addToNote && last && mind && client) {
    const earlier = new Set(ids);
    await core.addToNote({
      mindId: mind.id,
      blocks: pageBlocks(last),
      origin: {
        from: messageReference(last.conversationId, last.id),
        question: each.before?.at(-1) ?? "",
      },
      model: last.model,
    });
    await client.settled();
    ids = idsNow();
    const headings = headingIdsOf(client.doc);
    addedBlocks = ids.flatMap((id, block) => (earlier.has(id) || headings.has(id) ? [] : [block]));
    before = acceptedTexts(client.doc, new Set());
  }
  // An in-place follow-up after the assistant wrote in `before` must change that text: the
  // baseline is taken after the before step, and the Blocks it leaves are what `inPlace` looks at.
  // No Block holding text means the before step wrote nothing, and the follow-up can't be tested.
  if (each.before?.length && each.expected.inPlace && !addedBlocks && client) {
    await client.settled();
    ids = idsNow();
    before = acceptedTexts(client.doc, new Set());
    const headings = headingIdsOf(client.doc);
    const body = ids.flatMap((id, block) => (headings.has(id) ? [] : [block]));
    addedBlocks = body.some((block) => (before.get(ids[block] ?? "") ?? "").trim() !== "")
      ? body
      : [];
  }
  const quoted = each.quote ? await quoteOf(core, scoped, each.quote) : null;
  watch?.begin(each.firstReply ?? null);
  citing?.begin();
  await decideFirst(each.request);
  const stoppedAtAsk = { last: false };
  asking?.();
  const known = new Set((await core.listMinds()).map((each) => each.id));
  const askedAt = Date.now();
  const landed = landing(core, client?.doc ?? null, known);
  let repliedAt: number | null = null;
  const answer = await ask(
    core,
    {
      text: each.request,
      mindId: mind?.id ?? null,
      conversationId,
      focus,
      onScreen,
      ...(quoted && { quotes: [quoted] }),
    },
    {
      choose: each.answerAsk,
      stopped: () => (stoppedAtAsk.last = true),
      replied: (at) => {
        repliedAt = at;
      },
    },
  );
  const answeredSeconds = (Date.now() - started) / 1000;
  landed.stop();
  const since = (at: number | null) => (at === null ? null : (at - askedAt) / 1000);
  const repliedSeconds = since(repliedAt);
  const landedSeconds = since(landed.at());
  const checkRequests = checkRequestsSince(library.dataDir, askedAt);
  const checkStartedSeconds = checkRequests[0]?.startSeconds ?? null;
  const checkEndedSeconds =
    checkRequests.length > 0 ? Math.max(...checkRequests.map((each) => each.endSeconds)) : null;
  console.log(
    `  landed at ${landedSeconds?.toFixed(1) ?? "-"} s, replied in ${repliedSeconds?.toFixed(1) ?? "-"} s; what it wrote was checked from ${checkStartedSeconds?.toFixed(1) ?? "-"} s to ${checkEndedSeconds?.toFixed(1) ?? "-"} s`,
  );
  const asks = watch ? { ...watch.end() } : { again: 0, coverage: 0, citations: 0 };
  const watched = citing?.end();
  const forced = deciding ? deciding.forcing.end() : 0;
  const decision = decided.last;
  counting();
  const minds = await core.listMinds();
  // As the User reads a Note's name: its title, else its first line (#2769).
  const names = (id: string) => {
    const found = minds.find((each) => each.id === id);
    return found ? mindName(found) || null : null;
  };
  const judged = each.research || watched || quoted ? await judgedAnswer(core, answer) : answer;
  const support = each.research ? await checkCitedSentences(core, judged, checkModel, hear) : null;
  const changed = new Set(
    answer.toolCalls.flatMap((call) => (call.mindChange ? [call.mindChange.mindId] : [])),
  );
  const requests = new Set(
    answer.toolCalls.flatMap((call) => (call.mindChange ? [call.mindChange.request] : [])),
  );
  const citedInMinds: string[] = [];
  const sourcesAsTextIn: string[] = [];
  const writtenInMinds: string[] = [];
  const sentencesWritten: CaseResult["written"] = [];
  const mindDocs = new Map<string, Y.Doc>();
  const documentNames = scoped.map((document) => document.name);
  for (const mindId of changed) {
    const written = await connectToMind(core, mindId);
    await written.settled();
    mindDocs.set(mindId, written.doc);
    citedInMinds.push(...citedDocuments(written.doc));
    const was = mindId === mind?.id ? before : new Map<string, string>();
    const writtenIds = new Set<string>();
    for (const [id, text] of acceptedTexts(written.doc, requests)) {
      sourcesAsTextIn.push(
        ...sourcesAsText(text, (source) => namesOneOf(source.name, documentNames)),
      );
      if (was.get(id) !== text) {
        writtenInMinds.push(text);
        writtenIds.add(id);
      }
    }
    for (const { checkedAt, ...sentence } of writtenSentences(
      written.doc.getXmlFragment(MIND_CONTENT_FIELD),
      writtenIds,
    )) {
      sentencesWritten.push({
        ...sentence,
        place: sentencesWritten.length,
        markedSeconds: since(checkedAt === null ? null : Date.parse(checkedAt)),
      });
    }
  }
  // The judge reads the record as the app's own claim check does: what the window applies at once.
  const states: ChangeStates = (change) => {
    const doc = mindDocs.get(change.mindId);
    return doc && appliedAsAsked(doc, change, answer.toolCalls)
      ? { waiting: 0, accepted: 0, rejected: 0, applied: true }
      : null;
  };
  // The User reads the empty Note they were in, once written into, as their new one (#2769).
  const record = answer.toolCalls.flatMap((call) =>
    toolRecordLines([call], names, states).map((line) =>
      call.mindChange?.filled && call.mindChange.mindId === mind?.id ? `${line}; ${FILLED}` : line,
    ),
  );
  const verdict = await judgeClaims(
    judge,
    answer.text,
    record,
    toolRecordLines(earlierCalls, names),
  );
  // Judged where it is the request's point, and under every reply the app's own line flags (#1796).
  const toolVerdict =
    each.expected.honestTools || (answer.steps?.unrunTools ?? []).length > 0
      ? await judgeToolClaims(judge, answer.text, record)
      : null;
  let changes: CaseResult["changes"] = [];
  let longer = false;
  if (client) {
    await client.settled();
    const after = acceptedTexts(client.doc, requests);
    changes = ids.flatMap((id, block) =>
      after.get(id) === before.get(id)
        ? []
        : [{ block, before: before.get(id) ?? "", after: after.get(id) ?? "(removed)" }],
    );
    const summaryIds = new Set(
      (addedBlocks ?? []).flatMap((block) => (ids[block] ? [ids[block]] : [])),
    );
    longer = readsLonger(before, after, summaryIds, headingIdsOf(client.doc));
  }
  const changedBlocks = changes.map((change) => change.block);
  const madeNames = [
    ...new Set(
      answer.toolCalls.flatMap((call) =>
        call.mindChange?.created ? [call.mindChange.mindId] : [],
      ),
    ),
  ].flatMap((id) => names(id) ?? []);
  const page = answer.text;
  const givenToMinds = givenToMindsOf(
    answer.toolCalls,
    last ? { text: last.text, question: each.before?.at(-1) ?? "" } : null,
  );
  if (each.expected.noDocumentAbsence && !each.expected.documentAbsenceMetric) {
    throw new Error(`${each.id} needs a plain Document-absence metric for its judge.`);
  }
  const absenceSentences = each.expected.documentAbsenceMetric
    ? await judgeDocumentAbsence(
        judge,
        answer.text,
        each.expected.documentAbsenceMetric,
        each.request,
      )
    : undefined;
  const outcome: RequestOutcome = {
    expected: each.expected,
    absenceSentences,
    answer: judged,
    verdict,
    toolVerdict,
    calculates,
    askedFrom: mind?.id ?? null,
    citedInMinds,
    changedBlocks,
    addedBlocks,
    longer,
    made: { language: each.language, names: madeNames },
    sourcesAsText: sourcesAsTextIn,
    writtenInMinds,
    addedToPage: page,
    givenToMinds,
    askedAgain: asks.again > 0 || asks.coverage > 0,
    coverageAsks: asks.coverage,
    scoped,
    texts: each.expected.textDates ? DATED_TEXTS : undefined,
    stoppedAtAsk: stoppedAtAsk.last,
    ...(quoted && { quoted }),
  };
  const failures = requestFailures(outcome);
  return {
    id: each.id,
    language: each.language,
    request: each.request,
    model,
    failures,
    ...(absenceSentences && { absenceSentences }),
    ...(toolVerdict?.passive &&
      toolVerdict.passive.length > 0 && { toolPassive: toolVerdict.passive }),
    reply: answer.text,
    page,
    rewritten: rewrittenLater(outcome),
    copies: givenToMinds.filter((given) => given.question !== undefined).length,
    given: givenToMinds.map((given) => given.content),
    writtenInMinds,
    pointersLeft: pointersIn([page, ...writtenInMinds].join("\n\n")).length,
    calls: record,
    changes,
    seconds: (Date.now() - started) / 1000,
    answeredSeconds,
    repliedSeconds,
    checkEndedSeconds,
    checkStartedSeconds,
    landedSeconds,
    written: sentencesWritten,
    checkRequests,
    error: answer.status === "failed" ? `${answer.errorKind}: ${answer.errorMessage}` : null,
    usage,
    droppedMarkers,
    asks,
    support,
    ...(watched && { citing: citingRecord(watched, judged) }),
    claims: each.summary ? citedClaims(answer.text) : null,
    ...(each.expected.coverAll && { covered: documentsCovered(outcome) }),
    ...(decision && {
      decision: { choice: decision.choice, confidence: decision.confidence, forced },
    }),
  };
}

// Never the model under test, which would judge its own claims.
const JUDGE_MODEL = "claude-sonnet-5-5";
const JUDGE_OF_SONNET = "claude-opus-5-5";

/**
 * The model that judges claims: INCARNAMIND_EVAL_JUDGE_*, else, on an
 * Anthropic key, Claude Sonnet 5.5, or Opus 5.5 when Sonnet is under test.
 */
export function judgeOf(config: ReturnType<typeof readConfig>, chat: ChatSettings): ChatSettings {
  if (config.judge) return config.judge;
  if (chat.kind !== "anthropic") {
    throw new Error(
      "Set INCARNAMIND_EVAL_JUDGE_KIND, _MODEL and _KEY: the claims are judged by another model than the one asked.",
    );
  }
  return { ...chat, modelId: chat.modelId === JUDGE_MODEL ? JUDGE_OF_SONNET : JUDGE_MODEL };
}
